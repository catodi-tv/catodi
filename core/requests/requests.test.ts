// core/requests on the test Postgres, with fake request services reached over the CRP HTTP binding (a fetch that
// routes by host to serveCrp in front of fake connectors), a stub catalogue and core/files on a temp media root
// (spec.md §13).
import { afterAll, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Audit } from "@catodi/audit";
import { requests as contract } from "@catodi/contract";
import * as filesSchema from "@catodi/files";
import { createFiles, createScanner } from "@catodi/files";
import { type Me, person } from "@catodi/identity";
import { createJobs, job, jobState } from "@catodi/jobs";
import { createLogger, kernelErrors, Problem, problemResponse } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import { type Connector, CrpError, type Found, type Phase, type SubmitInput } from "@catodi/request";
import { type Service, serveCrp } from "@catodi/request/http";
import { testDb } from "@catodi/testdb";
import { createTokenbox } from "@catodi/tokenbox";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import { callerOf, requestsModule } from "./index.ts";
import {
  type Caller,
  CHANGED,
  createRequests,
  heldIn,
  mountRequestHook,
  phaseMoved,
  type RequestCatalog,
} from "./requests.ts";
import { request, requestKind, requestStatus, requestTarget } from "./schema.ts";

const KEY = "planted-arr-key-7f3c9e1b";
const {
  createFiles: _a,
  createScanner: _b,
  fpQuick: _c,
  matchSidecars: _d,
  guessLanguage: _e,
  ...fileTables
} = filesSchema as Record<string, unknown>;
const db = await testDb({
  person,
  ...fileTables,
  requestKind,
  requestStatus,
  request,
  requestTarget,
  event,
  job,
  jobState,
});
let clock = Date.parse("2026-11-24T10:00:00Z");
const now = () => clock;
const lines: string[] = [];
const log = createLogger("debug", (l) => void lines.push(l));
const events = createEvents({ db, log: createLogger("error", () => {}), now });
const jobs = createJobs({
  db,
  events,
  log,
  kinds: new Map(["files.scan", "transcode.probe", CHANGED].map((k) => [k, {}])),
  now,
});
const emitted: { type: string; audience: string; subject: string }[] = [];
const recorded: { kind: string; actor: string; params?: unknown }[] = [];
const audit = {
  record: async (_tx: unknown, e: { kind: { kind: string }; actor: string; params?: unknown }) =>
    void recorded.push({ kind: e.kind.kind, actor: e.actor, params: e.params }),
} as unknown as Audit;
const tmp = mkdtempSync(join(tmpdir(), "catodi-requests-"));
const media = join(tmp, "media");
mkdirSync(join(media, "movies-de"), { recursive: true });
const lib = createFiles({ db, events, audit, mediaRoot: media, now });
const sc = createScanner({ db, events, audit, jobs, mediaRoot: media, now, log });

// --- The fake connector: records every call with the URL it went to -----------------------------------------------
const calls: { url: string; call: string; secret: string }[] = [];
let submitError: CrpError | null = null;
/** What the fake target was asked to withdraw, and an error to answer it with. */
const withdrawn: { externalRef: string; scope: unknown }[] = [];
let withdrawError: CrpError | null = null;
/** What the fake target was told about changed files. */
const changed: unknown[] = [];
/** What the fake target already has (lookup's externalRef), and the last submit it got. */
let lookupRef: string | null = null;
let submitted: SubmitInput | null = null;
/** The webhook URL the fake target was set up with (connectHook). */
let hooked: string | null = null;
let statusAnswer: () => { phase: Phase; complete: boolean } = () => ({
  phase: { kind: "queued" },
  complete: false,
});
const fake: Connector = {
  describe: () => ({
    id: "fake",
    name: "Fake",
    version: "1",
    crp: 2,
    kinds: ["movie", "series", "album"],
    subjectSchemes: ["tmdb:movie", "tmdb:tv", "mbid:release-group"],
    scopes: ["seasons"],
    capabilities: { phases: ["queued", "downloading"], webhooks: true, withdraw: true, changed: true },
  }),
  async test(conn) {
    calls.push({ url: conn.url, call: "test", secret: conn.secret });
    if (conn.secret !== KEY) throw new CrpError("unauthorized", "wrong key");
    return { app: "Fake", version: "1" };
  },
  async options(conn) {
    calls.push({ url: conn.url, call: "options", secret: conn.secret });
    return { qualityProfiles: [{ id: "1", name: "HD" }], rootFolders: [], tags: [] };
  },
  async lookup(conn, subjects) {
    calls.push({ url: conn.url, call: "lookup", secret: conn.secret });
    if (subjects[0]?.endsWith("404")) throw new CrpError("not-found", "unknown here");
    return { externalRef: lookupRef };
  },
  async submit(conn, input) {
    calls.push({ url: conn.url, call: "submit", secret: conn.secret });
    submitted = input;
    if (input.subjects[0]?.endsWith("404")) throw new CrpError("not-found", "unknown here");
    if (submitError) throw submitError;
    return { externalRef: `ref-${input.subjects[0]}` };
  },
  async status(conn) {
    calls.push({ url: conn.url, call: "status", secret: conn.secret });
    return statusAnswer();
  },
  async withdraw(conn, input) {
    calls.push({ url: conn.url, call: "withdraw", secret: conn.secret });
    withdrawn.push(input);
    if (withdrawError) throw withdrawError;
  },
  async changed(conn, input) {
    changed.push({ at: conn.url, ...input });
    if (withdrawError) throw withdrawError;
  },
  // The fake's webhook body is already a list of signals.
  ingest: async (_conn, hook) => (hook.body as { signals: unknown[] }).signals as never,
  async connectHook(conn, url) {
    calls.push({ url: conn.url, call: "connectHook", secret: conn.secret });
    hooked = url;
  },
  async disconnectHook(conn) {
    calls.push({ url: conn.url, call: "disconnectHook", secret: conn.secret });
    hooked = null;
  },
};

// --- The stub catalogue ---------------------------------------------------------------------------------------------
const MOVIE = "tmdb:movie:900001";
const SERIES = "tmdb:tv:700001";
type Have = Awaited<ReturnType<RequestCatalog["have"]>>;
const haves = new Map<string, Have>();
const fresh = new Set<string>();
/** The stub's `have`; with `since` (a request again) only subjects in `fresh` have a newer file. */
const stubHave: RequestCatalog["have"] = async (subject, _libraries, since) =>
  (!since || fresh.has(subject) ? haves.get(subject) : undefined) ?? { titleId: null, languages: [] };
const catalog: RequestCatalog = {
  search: async () => [],
  describe: async (subject) =>
    subject === SERIES
      ? {
          name: "Harbour Lights",
          year: 2022,
          overview: null,
          posterUrl: null,
          seasons: [
            { number: 0, episodes: 2, aired: 2 },
            { number: 1, episodes: 8, aired: 8 },
            { number: 2, episodes: 8, aired: 8 },
            { number: 3, episodes: 8, aired: 0 },
          ],
          alt: ["tvdb:series:800001"],
        }
      : subject.startsWith("mbid:")
        ? { name: "Northern Lights", year: 2021, overview: null, posterUrl: null, seasons: [], alt: [] }
        : subject.startsWith("tmdb:movie:")
          ? {
              name: "Paper Lanterns",
              year: 2019,
              overview: null,
              posterUrl: null,
              seasons: [],
              alt: ["imdb:tt9900001"],
            }
          : null,
  have: (...a) => stubHave(...a),
};

const tokenbox = createTokenbox(randomBytes(32));
const deps: Parameters<typeof createRequests>[0] = {
  db,
  events: {
    emit: async (tx, e) => {
      emitted.push(e);
      await events.emit(tx, e);
    },
  },
  audit,
  tokenbox,
  files: { rescanFolder: sc.rescanFolder, moved: sc.moved, scan: sc.scan, libraries: lib.libraries },
  jobs,
  log,
  publicUrl: () => "https://catodi.example",
  now,
  fetch: ((input: string, init?: RequestInit) => serviceFetch(input, init)) as typeof fetch,
};
const r = createRequests(deps);
// A connector for tracks, artists, single episodes and new releases only; `fake` above takes whole seasons only.
const sent11: SubmitInput[] = [];
let status11: () => { phase: Phase; complete: boolean } = () => ({
  phase: { kind: "queued" },
  complete: false,
});
const fake11: Connector = {
  ...fake,
  describe: () => ({
    ...fake.describe(),
    id: "fake11",
    kinds: ["series", "album", "track", "artist"],
    subjectSchemes: ["tmdb:tv", "mbid:release-group", "mbid:recording", "mbid:artist"],
    scopes: ["seasons", "episodes", "releases"],
  }),
  async submit(_conn, input) {
    sent11.push(input);
    return { externalRef: `ref-${input.subjects[0]}` };
  },
  status: async () => status11(),
  connectHook: undefined,
  disconnectHook: undefined,
};
/** The fake services by origin; any other host is `fake`. */
const services = new Map<string, Connector>([
  ["http://v11.test", fake11],
  ["http://tidarr.test", fake11],
  [
    "http://t.test",
    {
      ...fake,
      describe: () => ({ ...fake.describe(), capabilities: { ...fake.describe().capabilities, webhooks: false } }),
    },
  ],
]);
/** The kinds the fake services offer 4K for (their describe's quality4k). */
let fourK: ("movie" | "series")[] = [];
const OPTS = { qualityProfile: "1", rootFolder: null, tags: [], extra: {} };
function asService(c: Connector, url: string): Service {
  const conn = { url, secret: KEY };
  return {
    describe: () => ({ ...c.describe(), quality4k: fourK }),
    test: () => c.test(conn),
    lookup: ({ subjects }) => c.lookup(conn, subjects),
    search: async (i) => (await c.search?.(conn, i)) ?? { items: [] },
    submit: (i) => c.submit(conn, { ...i, options: OPTS }),
    status: (i) => c.status(conn, i),
    withdraw: async (i) => c.withdraw?.(conn, i),
    changed: async (i) => c.changed?.(conn, i),
    ingest: async ({ hook }) => (await c.ingest?.(conn, hook)) ?? [],
    connectHook: async ({ url: to }) => c.connectHook?.(conn, to),
    disconnectHook: async () => c.disconnectHook?.(conn),
  };
}
const serviceFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const origin = new URL(String(input)).origin;
  const c = services.get(origin) ?? fake;
  return serveCrp({ token: KEY, service: asService(c, origin) })(new Request(String(input), init));
}) as typeof fetch;
r.useCatalog(catalog);
const app = new OpenAPIHono({
  defaultHook: (x) => {
    if (!x.success) throw new Problem(kernelErrors.invalidInput);
  },
});
app.onError((err) => problemResponse(err));
mountRequestHook(app, () => r.hook);

const A = "us_01kav9ft00a000000000000000";
const B = "us_01kav9ft00b000000000000000";
const M = "us_01kav9ft00m000000000000000";
await db.db.insert(person).values(
  [A, B, M].map((id, i) => ({
    id,
    name: ["Anna", "Ben", "Mara"][i] as string,
    language: "en",
    createdAt: new Date(clock),
  })),
);
const viewer = (id = A, over: Partial<Caller> = {}): Caller => ({
  personId: id,
  actor: id,
  role: "viewer",
  flags: { request: true, autoApprove: false },
  kids: false,
  language: "en",
  audio: ["de", "en"],
  libraries: null,
  ...over,
});
const manager = viewer(M, { role: "manager" });

afterAll(async () => {
  await db.drop();
  rmSync(tmp, { recursive: true, force: true });
});
beforeEach(async () => {
  await db.db.delete(request);
  await db.db.delete(requestTarget);
  haves.clear();
  fresh.clear();
  calls.length = 0;
  emitted.length = 0;
  submitError = null;
  withdrawn.length = 0;
  withdrawError = null;
  lookupRef = null;
  submitted = null;
  fourK = [];
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof Problem) return e.def.code;
    throw e;
  }
};
async function target(
  name: string,
  kind: "movie" | "series" | "album" | "track" | "artist",
  language: string | null,
  url = "http://arr.test",
) {
  const t = await r.targets.create({ name, kind, language, enabled: true, url, libraries: [] }, M);
  await r.targets.setSecret(t.id, KEY, M);
  return t.id;
}

test("the transition table over every status and action, through the one writer", async () => {
  const tg = await target("Radarr DE", "movie", "de");
  const statuses = contract.RequestStatus.options;
  const actions = Object.keys(contract.REQUEST_TRANSITIONS) as contract.RequestAction[];
  for (const s of statuses)
    for (const a of actions) {
      const id = `rq_01kav9ft00${String(statuses.indexOf(s))}${String(actions.indexOf(a))}00000000000000`;
      await db.db.insert(request).values({
        id,
        personId: A,
        subject: MOVIE,
        alt: [],
        kind: "movie",
        name: "x",
        status: s,
        targetId: tg,
        createdAt: new Date(clock),
        updatedAt: new Date(clock),
      });
      const got = await code(db.db.transaction((tx) => r.transition(tx, id, a, null)));
      const want = contract.nextStatus(s, a);
      expect(`${s} ${a} ${got}`).toBe(`${s} ${a} ${want ? "ok" : "request.invalid-state"}`);
      const [row] = await db.db.select().from(request).where(eq(request.id, id));
      expect(row?.status).toBe(want ?? s);
    }
  // Each allowed transition told the requester and the managers.
  expect(emitted.filter((e) => e.audience === A).length).toBe(emitted.filter((e) => e.audience === "managers").length);
});

test("target choice: the asked language, the profile's audio languages, the any-language target", async () => {
  const de = await target("Radarr DE", "movie", "de");
  const it = await target("Radarr IT", "movie", "it");
  const any = await target("Radarr", "movie", null);
  const a = await r.create(viewer(A, { audio: ["it", "de"] }), { subject: MOVIE });
  expect([a.target?.id, a.scope.language]).toEqual([it, "it"]);
  const b = await r.create(viewer(A), { subject: "tmdb:movie:900002", language: "fr" });
  expect([b.target?.id, b.scope.language]).toEqual([any, "fr"]);
  const c = await r.create(viewer(A, { audio: ["es"] }), { subject: "tmdb:movie:900003" });
  expect(c.target?.id).toBe(any);
  expect((await r.create(viewer(A), { subject: "tmdb:movie:900004" })).target?.id).toBe(de);
  // No series target at all.
  expect(await code(r.create(viewer(A), { subject: SERIES }))).toBe("request.no-target");
  // A second enabled target for the same kind and language is refused.
  const dup = await r.targets.create(
    { name: "Other DE", kind: "movie", language: "de", enabled: true, url: "http://x.test", libraries: [] },
    M,
  );
  await r.targets.setSecret(dup.id, KEY, M);
  expect((await r.targets.get(dup.id)).enabled).toBe(false);
  expect(await code(r.targets.update(dup.id, { enabled: true }, M))).toBe("request.target-taken");
});

test("already available and already requested: a movie, series seasons, an all-seasons request", async () => {
  await target("Radarr DE", "movie", "de");
  await target("Sonarr DE", "series", "de");
  haves.set(MOVIE, { titleId: "ti_aaaaaaaaaaaaaaaa", languages: [{ lang: "de", items: 1, of: 1, seasons: [] }] });
  expect(await code(r.create(viewer(), { subject: MOVIE }))).toBe("request.already-available");
  const m = await r.create(viewer(), { subject: "tmdb:movie:900002" });
  expect(await code(r.create(viewer(B), { subject: "tmdb:movie:900002" }))).toBe("request.already-requested");

  // Season 1 is complete in German: a series request asks for season 2 only (3 has not aired, 0 is specials).
  haves.set(SERIES, {
    titleId: "ti_bbbbbbbbbbbbbbbb",
    languages: [{ lang: "de", items: 8, of: 16, seasons: [{ number: 1, items: 8 }] }],
  });
  const s = await r.create(viewer(), { subject: SERIES });
  expect(s.scope.seasons).toEqual([2]);
  expect(await code(r.create(viewer(B), { subject: SERIES }))).toBe("request.already-requested");
  // Asking for 2 and 3: 2 is covered, so the new request keeps 3 (listed, not aired yet).
  const s2 = await r.create(viewer(B), { subject: SERIES, seasons: [2, 3] });
  expect(s2.scope.seasons).toEqual([3]);
  expect(await code(r.create(viewer(), { subject: SERIES, seasons: [9] }))).toBe("request.invalid-scope");
  expect(await code(r.create(viewer(), { subject: MOVIE, seasons: [1] }))).toBe("request.invalid-scope");

  // Nothing in Italian: the whole series, which covers every season for later requests.
  await db.db.delete(request);
  await r.decide(manager, m.id, "cancel").catch(() => {});
  haves.delete(SERIES);
  await target("Sonarr IT", "series", "it");
  const all = await r.create(viewer(A, { audio: ["it"] }), { subject: SERIES });
  expect(all.scope).toEqual({ seasons: null, episodes: null, releases: null, language: "it" });
  expect(await code(r.create(viewer(B), { subject: SERIES, language: "it", seasons: [1] }))).toBe(
    "request.already-requested",
  );
});

test("submit carries the target's route language, not the request's (CRP §3)", async () => {
  const any = await target("Radarr any", "movie", null);
  const auto = viewer(A, { flags: { request: true, autoApprove: true } });
  await r.create(auto, { subject: MOVIE, language: "de", targetId: any });
  expect([submitted?.scope, (submitted as { language?: string } | null)?.language]).toEqual([{}, undefined]);
  await target("Radarr FR", "movie", "fr");
  await r.create(auto, { subject: "tmdb:movie:900002", language: "fr" });
  expect([submitted?.scope, (submitted as { language?: string } | null)?.language]).toEqual([{}, "fr"]);
});

test("a request that found nothing can be sent again: the target searches again", async () => {
  await target("Radarr DE", "movie", "de");
  const boss = viewer(A, { flags: { request: true, autoApprove: true } });
  const { id } = await r.create(boss, { subject: MOVIE });
  // Under way: nothing to send again, not even for a manager.
  expect((await r.get(id, manager)).canRetry).toBe(false);
  expect(await code(r.decide(manager, id, "retry"))).toBe("request.invalid-state");
  expect(await code(r.decide(boss, id, "retry"))).toBe("request.invalid-state");
  statusAnswer = () => ({ phase: { kind: "not-found" }, complete: false });
  await r.sync();
  expect((await r.get(id, boss)).canRetry).toBe(true);
  calls.length = 0;
  const again = await r.decide(boss, id, "retry");
  expect([again.status, again.phase, again.canRetry]).toEqual(["processing", null, false]);
  expect(calls.map((c) => c.call)).toEqual(["submit"]);
  await r.sync();
  expect(await code(r.decide(boss, id, "retry"))).toBe("request.retry-later");
  expect((await r.get(id, manager)).canRetry).toBe(true);
});

test("auto-approve sends at once; a refused submit fails with its code; retry sends again", async () => {
  await target("Radarr DE", "movie", "de");
  const auto = await r.create(viewer(A, { flags: { request: true, autoApprove: true } }), { subject: MOVIE });
  expect(auto.status).toBe("processing");
  expect(calls.map((c) => c.call)).toEqual(["submit"]);

  submitError = new CrpError("invalid", "excluded by a list");
  const p = await r.create(viewer(B), { subject: "tmdb:movie:900002" });
  expect(p.status).toBe("pending");
  const failed = await r.decide(manager, p.id, "approve");
  expect(failed.status).toBe("failed");
  expect(failed.detail).toEqual({ code: "request.target-invalid", message: "excluded by a list" });
  // The requester sees the code, not the connector's message.
  expect((await r.get(p.id, viewer(B))).detail).toEqual({ code: "request.target-invalid", message: null });
  // The requester may send it again once a day: a failed retry blocks the next one until tomorrow.
  expect((await r.get(p.id, viewer(B))).canRetry).toBe(true);
  expect(await code(r.decide(viewer(A), p.id, "retry"))).toBe("request.not-found");
  const second = await r.decide(viewer(B), p.id, "retry");
  expect([second.status, second.canRetry]).toEqual(["failed", false]);
  expect(await code(r.decide(viewer(B), p.id, "retry"))).toBe("request.retry-later");
  expect((await r.get(p.id, manager)).canRetry).toBe(true);
  clock += 25 * 3_600_000;
  expect((await r.get(p.id, viewer(B))).canRetry).toBe(true);
  submitError = null;
  const mine = await r.decide(viewer(B), p.id, "retry");
  expect([mine.status, mine.detail, mine.canRetry]).toEqual(["processing", null, false]);
  clock -= 25 * 3_600_000;
  // Unknown at the target.
  const gone = await r.create(manager, { subject: "tmdb:movie:900404" });
  expect([gone.status, gone.detail?.code]).toEqual(["failed", "request.not-at-target"]);
});

test("the sync job stores phases, tells on a real change and fails a ref the target lost", async () => {
  await target("Radarr DE", "movie", "de");
  const a = await r.create(manager, { subject: MOVIE });
  statusAnswer = () => ({ phase: { kind: "downloading", pct: 42, etaS: 60 }, complete: false });
  await r.sync();
  expect((await r.get(a.id, manager)).phase).toEqual({ kind: "downloading", pct: 42, etaS: 60 });
  expect(emitted.filter((e) => e.type === "request.phase-changed")).toHaveLength(2);
  statusAnswer = () => ({ phase: { kind: "downloading", pct: 47, etaS: 30 }, complete: false });
  await r.sync();
  expect(emitted.filter((e) => e.type === "request.phase-changed")).toHaveLength(2);
  statusAnswer = () => {
    throw new CrpError("gone", "removed at the target");
  };
  await r.sync();
  const g = await r.get(a.id, manager);
  expect([g.status, g.detail?.code]).toEqual(["failed", "request.target-gone"]);
  expect(phaseMoved({ kind: "downloading", pct: 19, etaS: null }, { kind: "downloading", pct: 21, etaS: null })).toBe(
    true,
  );
});

test("a film not out at home waits until the catalogue's day, never the target's cinema date", async () => {
  await target("Radarr DE", "movie", "de");
  const describe = catalog.describe;
  const day = (days: number) => new Date(clock + days * 86_400_000).toISOString().slice(0, 10);
  const at = (d: string) => `${d}T00:00:00.000Z`;
  const says = (waiting: { expected: string | null } | null) => {
    catalog.describe = async (...a) => {
      const d = await describe(...a);
      return d && { ...d, waiting };
    };
  };
  const targetSays = (phase: Phase) => {
    statusAnswer = () => ({ phase, complete: false });
  };
  try {
    says({ expected: day(60) });
    expect((await r.find(manager, MOVIE)).waiting).toEqual({ expected: day(60) });
    // Said at once, before the target is asked.
    const a = await r.create(manager, { subject: MOVIE });
    const phase = async () => {
      await r.sync();
      return (await r.get(a.id, manager)).phase;
    };
    expect(a.phase).toEqual({ kind: "waiting", releaseAt: at(day(60)) });
    targetSays({ kind: "waiting", releaseAt: at(day(-10)) }); // in cinemas since
    expect(await phase()).toEqual({ kind: "waiting", releaseAt: at(day(60)) });
    targetSays({ kind: "not-found" }); // a target that may grab before the release looks in vain
    expect(await phase()).toEqual({ kind: "waiting", releaseAt: at(day(60)) });
    // The catalogue is down: the last wait stands.
    catalog.describe = async () => {
      throw new Error("down");
    };
    expect(await phase()).toEqual({ kind: "waiting", releaseAt: at(day(60)) });
    // No home date known: no date promised, whatever cinema date the target names.
    says({ expected: null });
    targetSays({ kind: "waiting", releaseAt: at(day(20)) });
    expect(await phase()).toEqual({ kind: "waiting", releaseAt: null });
    // Out for the catalogue: the target's own day counts while it is ahead.
    says(null);
    expect(await phase()).toEqual({ kind: "waiting", releaseAt: at(day(20)) });
    targetSays({ kind: "waiting", releaseAt: at(day(-10)) });
    expect(await phase()).toEqual({ kind: "waiting", releaseAt: null });
    targetSays({ kind: "not-found" });
    expect(await phase()).toEqual({ kind: "not-found" });
  } finally {
    catalog.describe = describe;
  }
});

test("a series that has not started can be requested whole; its next episode is the date", async () => {
  const tg = await target("Sonarr DE", "series", "de");
  const describe = catalog.describe;
  catalog.describe = async () => ({
    name: "Harbour Nights",
    year: null,
    overview: null,
    posterUrl: null,
    seasons: [{ number: 1, episodes: 8, aired: 0 }],
    alt: [],
    waiting: { expected: "2099-03-03" },
  });
  try {
    expect((await r.find(manager, SERIES)).targets.find((t) => t.id === tg)).toMatchObject({
      state: "requestable",
      seasons: [1],
    });
    const a = await r.create(manager, { subject: SERIES });
    expect([a.status, a.scope.seasons, a.phase]).toEqual([
      "processing",
      null,
      { kind: "waiting", releaseAt: "2099-03-03T00:00:00.000Z" },
    ]);
    statusAnswer = () => ({ phase: { kind: "waiting", releaseAt: "2099-03-05T20:00:00.000Z" }, complete: false });
    await r.sync();
    expect((await r.get(a.id, manager)).phase).toEqual({ kind: "waiting", releaseAt: "2099-03-05T20:00:00.000Z" });
  } finally {
    catalog.describe = describe;
  }
});

test("cancel and decline of an unsent request never reach the target; someone else's request is 404; kids are refused", async () => {
  await target("Radarr DE", "movie", "de");
  const a = await r.create(viewer(), { subject: MOVIE });
  const b = await r.create(viewer(), { subject: "tmdb:movie:900002" });
  calls.length = 0;
  expect((await r.decide(viewer(), a.id, "cancel")).status).toBe("cancelled");
  const d = await r.decide(manager, b.id, "decline", { reason: "Not this one" });
  expect([d.status, d.reason]).toEqual(["declined", "Not this one"]);
  expect(calls).toEqual([]);
  expect(await code(r.get(b.id, viewer(B)))).toBe("request.not-found");
  expect(await code(r.decide(viewer(B), b.id, "cancel"))).toBe("request.not-found");
  expect(await code(r.decide(viewer(), b.id, "approve"))).toBe("request.not-found");
  expect(await code(r.create(viewer(A, { kids: true }), { subject: "tmdb:movie:900003" }))).toBe("request.not-allowed");
  expect(await code(r.create(viewer(A, { flags: { request: false, autoApprove: false } }), { subject: MOVIE }))).toBe(
    "request.not-allowed",
  );
  expect(await r.targets.list(viewer(A, { kids: true }))).toEqual([]);
  // Wish lists: the kinds an enabled target takes, the same for everyone.
  expect(await r.targets.wishKinds()).toEqual(new Set(["movie"]));
  const seen = await r.targets.list(viewer());
  expect(seen.map((t) => [t.name, t.config])).toEqual([["Radarr DE", null]]);
  // Own list for viewers; everyone's for managers; badge counts.
  expect((await r.list(viewer(B), { limit: 50 })).items).toEqual([]);
  const next = (await r.list(manager, { limit: 1 })).nextCursor;
  expect(next).not.toBeNull();
  expect((await r.list(manager, { limit: 1, cursor: next ?? "" })).items).toHaveLength(1);
  for (const bad of ["nope", Buffer.from("x|y").toString("base64url")])
    expect(await code(r.list(manager, { limit: 1, cursor: bad }))).toBe("server.invalid-input");
  expect(await r.counts(manager)).toEqual({ pending: 0, failed: 0 });
});

test("a webhook import rescans one folder and flips the request to available; a wrong secret is 404", async () => {
  const l = await lib.add({ name: "Filme", language: "de", paths: ["movies-de"] }, "system");
  const tg = await r.targets.create(
    { name: "Radarr DE", kind: "movie", language: "de", enabled: true, url: "http://arr.test", libraries: [l.id] },
    M,
  );
  await r.targets.setSecret(tg.id, KEY, M);
  const a = await r.create(manager, { subject: MOVIE });
  expect(a.status).toBe("processing");
  // The stub catalogue: the movie is there once a file under its folder is in the library.
  catalog.have = async (subject, libraries) => {
    const rows = await db.db.select().from(filesSchema.mediaFile);
    const there = rows.some(
      (f) => f.path.includes("Paper Lanterns") && (!libraries || libraries.includes(f.libraryId)),
    );
    return subject === MOVIE && there
      ? { titleId: "ti_cccccccccccccccc", languages: [{ lang: "de", items: 1, of: 1, seasons: [] }] }
      : { titleId: null, languages: [] };
  };
  const file = join(media, "movies-de/Paper Lanterns (2019)/Paper Lanterns (2019).mkv");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "made up video bytes");
  await db.db.delete(job);
  const hookUrl = (await r.targets.get(tg.id)).config?.hookUrl ?? "";
  const secret = hookUrl.split("/").pop() ?? "";
  expect(hookUrl).toBe(`https://catodi.example/api/v1/request-targets/${tg.id}/hooks/${secret}`);
  // Through the real route: the JSON validator reads the body, the hook must not read it again.
  const post = (t: string, s: string, body: string) =>
    app.request(`/api/v1/request-targets/${t}/hooks/${s}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
  const body = JSON.stringify({
    signals: [
      {
        type: "file.imported",
        // The service mapped its backend's path to this server's already (its path map).
        path: file,
        replaces: null,
      },
    ],
  });
  expect((await post(tg.id, "A".repeat(43), body)).status).toBe(404);
  expect((await post("tg_01kav9ft00zzzzzzzzzzzzzzzz", secret, "{}")).status).toBe(404);
  expect((await post(tg.id, secret, `"${"x".repeat(1024 * 1024)}"`)).status).toBe(400);
  expect(await (await post(tg.id, secret, body)).text()).toBe("");
  // One folder: the movie's.
  const queued = await db.db.select().from(job).where(eq(job.kind, "files.scan"));
  expect(queued.map((j) => (j.payload as { folders: string[] }).folders)).toEqual([[dirname(file)]]);
  const p = queued[0]?.payload as { libraryId: string; folders: string[] };
  await sc.run(p.libraryId, {}, { folders: p.folders });
  // A scan of another library does not look at this target's requests; one of its own does.
  expect(await r.recheck(undefined, "lb_01kav9ft00zzzzzzzzzzzzzzzz")).toBe(0);
  expect(await r.recheck(undefined, p.libraryId)).toBe(1);
  const done = await r.get(a.id, manager);
  expect([done.status, done.titleId]).toEqual(["available", "ti_cccccccccccccccc"]);
  expect(emitted.filter((e) => e.type === "request.available").map((e) => e.audience)).toEqual([M, "managers"]);
  // Home's arrivals: the requester's titles since a moment, nobody else's.
  expect(await r.arrived(M, new Date(clock - 1000))).toEqual(["ti_cccccccccccccccc"]);
  expect(await r.arrived(M, new Date(clock + 1000))).toEqual([]);
  expect(await r.arrived("us_01kav9ft00zzzzzzzzzzzzzzzz", new Date(0))).toEqual([]);
  // A delivery the service could not read still says something changed: the target's libraries are scanned.
  await db.db.delete(job);
  const broken = JSON.stringify({ signals: [{ type: "file.imported" }] });
  expect((await post(tg.id, secret, broken)).status).toBe(204);
  const wide = await db.db.select().from(job).where(eq(job.kind, "files.scan"));
  expect([wide.length > 0, wide.some((j) => (j.payload as { folders?: string[] }).folders)]).toEqual([true, false]);
  catalog.have = stubHave;
});

test("one refused request leaves the target healthy", async () => {
  const tg = await target("Radarr IT", "movie", "it");
  submitError = new CrpError("invalid", "the backend refuses this title");
  await r.create(manager, { subject: MOVIE, language: "it" });
  submitError = null;
  expect((await r.targets.get(tg)).config?.health.code).not.toBe("request.target-invalid");
});

test("health is written when it changes, and says since when", async () => {
  const tg = await target("Radarr DE", "movie", "de");
  const since = async () => (await r.targets.get(tg)).config?.health;
  await r.targets.test({ targetId: tg });
  const first = await since();
  clock += 60_000;
  await r.targets.test({ targetId: tg });
  expect(await since()).toEqual(first);
  submitError = new CrpError("unreachable", "down");
  await r.create(manager, { subject: MOVIE });
  expect(await since()).toEqual({
    ok: false,
    code: "request.target-unreachable",
    message: "down",
    checkedAt: new Date(clock).toISOString(),
  });
  clock -= 60_000;
});

test("a refused test carries the service's own words to the admin (detail and health), never the token", async () => {
  services.set("http://named.test", {
    ...fake,
    async test() {
      throw new CrpError("invalid", `Radarr: no quality profile "UHD" (it has: HD, SD); echoed ${KEY}`);
    },
  });
  const tg = await target("Radarr FR", "movie", "fr", "http://named.test");
  const said = 'Radarr: no quality profile "UHD" (it has: HD, SD); echoed [token]';
  const p = await r.targets.test({ targetId: tg }).catch((e: unknown) => e);
  expect(p instanceof Problem && p.toJSON()).toMatchObject({ code: "request.target-invalid", detail: said });
  expect((await r.targets.get(tg)).config?.health).toMatchObject({
    ok: false,
    code: "request.target-invalid",
    message: said,
  });
  services.delete("http://named.test");
});

test("a failed test marks the target's health whatever the service's code", async () => {
  services.set("http://gone.test", fake);
  const tg = await target("Radarr IT", "movie", "it", "http://gone.test");
  services.set("http://gone.test", {
    ...fake,
    async test() {
      throw new CrpError("not-found", "no such route");
    },
  });
  expect(await code(r.targets.test({ targetId: tg }))).toBe("request.not-at-target");
  expect((await r.targets.get(tg)).config?.health).toMatchObject({ ok: false, code: "request.not-at-target" });
  services.delete("http://gone.test");
});

test("the target secret never shows in a log line, an error or an answer", async () => {
  const tg = await target("Radarr DE", "movie", "de");
  lines.length = 0;
  submitError = new CrpError("unauthorized", "wrong key");
  const a = await r.create(manager, { subject: MOVIE });
  submitError = new CrpError("unreachable", "timeout");
  await r.decide(manager, (await r.create(viewer(), { subject: "tmdb:movie:900002" })).id, "approve");
  expect((await r.targets.get(tg)).config?.health).toMatchObject({ ok: false, code: "request.target-unreachable" });
  const answers = [
    a,
    await r.targets.list(manager),
    await r.targets.get(tg),
    await r.targets.test({ targetId: tg }),
    await r.list(manager, { limit: 50 }),
    await code(r.targets.test({ url: "http://arr.test", secret: "wrong", kind: "movie" })),
  ];
  const [row] = await db.db.select().from(requestTarget).where(eq(requestTarget.id, tg));
  const everything = JSON.stringify(answers) + lines.join("\n") + JSON.stringify(emitted) + JSON.stringify(recorded);
  expect(everything).not.toContain(KEY);
  expect(row?.secret).not.toContain(KEY);
  expect(lines.some((l) => l.includes("request target call failed"))).toBe(true);
});

test("a new URL clears the key and disables the target; the new host gets no call until the key is typed again", async () => {
  const tg = await target("Radarr DE", "movie", "de", "http://arr.test");
  const moved = await r.targets.update(tg, { url: "http://evil.test" }, M);
  expect([moved.enabled, moved.config?.hasSecret]).toEqual([false, false]);
  expect(recorded.at(-1)).toMatchObject({ kind: "request-target.updated", params: { keyCleared: true } });
  calls.length = 0;
  expect(await code(r.targets.test({ targetId: tg }))).toBe("request.target-no-secret");
  expect(await code(r.targets.update(tg, { enabled: true }, M))).toBe("request.target-no-secret");
  expect(calls.filter((c) => c.url === "http://evil.test")).toEqual([]);
  await r.targets.setSecret(tg, KEY, M);
  expect((await r.targets.test({ targetId: tg })).app).toBe("Fake");
  expect(calls.map((c) => c.url)).toEqual(["http://evil.test"]);
  // The same URL again keeps the key.
  expect((await r.targets.update(tg, { url: "http://evil.test", name: "Radarr" }, M)).config?.hasSecret).toBe(true);
});

test("pairing: the token is stored only when the service answers describe with it and serves the kind", async () => {
  const t = await r.targets.create(
    { name: "S", kind: "movie", language: null, enabled: true, url: "http://arr.test", libraries: [] },
    M,
  );
  expect(await code(r.targets.setSecret(t.id, "wrong", M))).toBe("request.target-unauthorized");
  expect((await r.targets.get(t.id)).config?.hasSecret).toBe(false);
  const music = await r.targets.create(
    { name: "A", kind: "artist", language: null, enabled: true, url: "http://arr.test", libraries: [] },
    M,
  );
  expect(await code(r.targets.setSecret(music.id, KEY, M))).toBe("request.kind-unserved");
  await r.targets.setSecret(t.id, KEY, M);
  const got = await r.targets.get(t.id);
  expect([got.enabled, got.config?.service, got.config?.webhooks]).toEqual([
    true,
    { name: "Fake", version: "1" },
    true,
  ]);
  expect(await r.targets.test({ targetId: t.id })).toMatchObject({
    app: "Fake",
    kinds: ["movie", "series", "album"],
    webhooks: true,
    quality4k: false,
  });
});

test("an update with one field keeps libraries and on/off (route and MCP bodies have no defaults)", async () => {
  mkdirSync(join(media, "movies-keep"), { recursive: true });
  const l = await lib.add({ name: "Filme keep", language: "de", paths: ["movies-keep"] }, "system");
  const tg = await target("Radarr keep", "movie", "de");
  await r.targets.update(tg, { libraries: [l.id], enabled: false }, M);
  const input = requestsModule.mcpTools?.find((x) => x.name === "request_targets_manage")?.input as z.ZodType;
  const viaTool = input.parse({ action: "update", target: tg, name: "Filme" }) as Record<string, unknown>;
  const viaRoute = contract.TargetPatch.parse({ name: "Filme" });
  expect([Object.keys(viaRoute), Object.keys(viaTool).sort()]).toEqual([["name"], ["action", "name", "target"]]);
  const after = await r.targets.update(tg, viaRoute, M);
  expect([after.config?.libraries, after.enabled, after.name]).toEqual([[l.id], false, "Filme"]);
});

test("4K: offered only for a new entry on a target with a 4K profile, sent with the request, else refused", async () => {
  const fit = async (subject: string) => (await r.find(manager, subject)).targets[0];
  const de = await target("Radarr DE", "movie", "de");
  // No 4K profile: never offered, and asking for it is refused.
  expect((await fit(MOVIE))?.quality).toBeNull();
  expect(await code(r.create(manager, { subject: MOVIE, quality: "4k" }))).toBe("request.quality-unavailable");
  // The service gets a 4K profile for films: the sync job (or a test) refreshes what Catodi knows of it.
  fourK = ["movie", "series"];
  await r.sync();
  expect((await r.targets.get(de)).quality4k).toBe(true);
  // A missing language: the Italian copy is there, the German target's arr has no entry yet, so HD or 4K.
  haves.set(MOVIE, { titleId: "ti_aaaaaaaaaaaaaaaa", languages: [{ lang: "it", items: 1, of: 1, seasons: [] }] });
  expect((await fit(MOVIE))?.quality).toBe("choose");
  const four = await r.create(manager, { subject: MOVIE, quality: "4k" });
  expect([four.quality, submitted?.quality]).toEqual(["4k", "4k"]);
  // An HD request on the same target sends no quality field.
  const hd = await r.create(manager, { subject: "tmdb:movie:900002" });
  expect([hd.quality, submitted && "quality" in submitted]).toEqual(["hd", false]);
  // The arr has the series already (more seasons): its profile stays, so no choice and 4K is refused.
  await target("Sonarr DE", "series", "de");
  lookupRef = "41";
  expect((await fit(SERIES))?.quality).toBe("existing");
  expect(await code(r.create(manager, { subject: SERIES, quality: "4k" }))).toBe("request.quality-unavailable");
  // A pending 4K request is never approved to a target without 4K (it would come in HD).
  lookupRef = null;
  const p = await r.create(viewer(), { subject: "tmdb:movie:900003", quality: "4k" });
  const it = await target("Radarr IT", "movie", "it", "http://it.test");
  fourK = [];
  await r.targets.test({ targetId: it });
  expect(await code(r.decide(manager, p.id, "approve", { targetId: it }))).toBe("request.quality-unavailable");
});

test("again: what the library has can be asked for again (broken, better quality); available only on a newer file", async () => {
  await target("Radarr DE", "movie", "de");
  await target("Sonarr DE", "series", "de");
  haves.set(MOVIE, { titleId: "ti_aaaaaaaaaaaaaaaa", languages: [{ lang: "de", items: 1, of: 1, seasons: [] }] });
  lookupRef = "41";
  // A plain request still says it is there (the apps ask why); find still offers it, with 4K unknown here.
  expect(await code(r.create(viewer(), { subject: MOVIE }))).toBe("request.already-available");
  expect((await r.find(manager, MOVIE)).targets[0]).toMatchObject({ state: "available", quality: null });
  // Broken: accepted though the library has it, and sent as asked (no quality), so the target searches afresh.
  const broken = await r.create(viewer(), { subject: MOVIE, again: { problem: "broken", note: "no sound" } });
  expect(broken.again).toEqual({ problem: "broken", note: "no sound" });
  // A plain active request does not hold a request again back; another request again does.
  expect(await code(r.create(viewer(B), { subject: MOVIE, again: { problem: "broken" } }))).toBe(
    "request.already-requested",
  );
  await r.decide(manager, broken.id, "approve");
  expect([submitted?.subjects[0], submitted && "quality" in submitted]).toEqual([MOVIE, false]);
  // The old file is still there: the availability check leaves it processing until a newer one arrives.
  await r.recheck();
  expect((await r.get(broken.id, manager)).status).toBe("processing");
  fresh.add(MOVIE);
  await r.recheck();
  expect((await r.get(broken.id, manager)).status).toBe("available");
  // Better quality is 4K: refused without a 4K profile, sent as 4K for the entry the target has (no new-entry rule).
  expect(await code(r.create(viewer(), { subject: MOVIE, again: { problem: "better-quality" } }))).toBe(
    "request.quality-unavailable",
  );
  fourK = ["movie", "series"];
  await r.sync();
  expect((await r.find(manager, MOVIE)).targets[0]?.quality).toBe("existing");
  const better = await r.create(manager, { subject: MOVIE, again: { problem: "better-quality" } });
  expect([better.quality, better.status, submitted?.quality]).toEqual(["4k", "processing", "4k"]);
  // A series asked again: the seasons as asked, though the library has them all; without seasons every season
  // another request again does not cover yet.
  haves.set(SERIES, {
    titleId: "ti_bbbbbbbbbbbbbbbb",
    languages: [
      {
        lang: "de",
        items: 16,
        of: 16,
        seasons: [
          { number: 1, items: 8 },
          { number: 2, items: 8 },
        ],
      },
    ],
  });
  const s1 = await r.create(viewer(), { subject: SERIES, seasons: [1], again: { problem: "broken" } });
  expect(s1.scope.seasons).toEqual([1]);
  const whole = await r.create(viewer(B), { subject: SERIES, again: { problem: "broken" } });
  expect(whole.scope.seasons).toEqual([2, 3]);
  // An artist is never had, so never asked for again.
  await target("Tidarr", "artist", null, "http://tidarr.test");
  expect(
    await code(
      r.create(viewer(), { subject: "mbid:artist:a1a1a1a1-0000-4000-8000-000000000001", again: { problem: "broken" } }),
    ),
  ).toBe("request.invalid-scope");
});

test("connect hook: sets the arr's webhook to the hook URL (hookBase when set), a new address undoes it", async () => {
  const tg = await target("Radarr hook", "movie", "de");
  const on = await r.targets.hook(tg, true, M);
  expect([hooked, on.config?.hookConnectedAt !== null]).toEqual([on.config?.hookUrl ?? "", true]);
  expect(on.config?.hookUrl.startsWith(`https://catodi.example/api/v1/request-targets/${tg}/hooks/`)).toBe(true);
  // The arr cannot reach the public URL: an inside address; the webhook must be set up again.
  const moved = await r.targets.update(tg, { hookBase: "http://catodi:7787" }, M);
  expect([moved.config?.hookUrl.startsWith("http://catodi:7787/api/v1/"), moved.config?.hookConnectedAt]).toEqual([
    true,
    null,
  ]);
  await r.targets.hook(tg, true, M);
  expect(hooked).toBe(moved.config?.hookUrl ?? "");
  expect((await r.targets.hook(tg, false, M)).config?.hookConnectedAt).toBeNull();
  expect(hooked).toBeNull();
  expect(await code(r.targets.update(tg, { hookBase: "ftp://x" }, M))).toBe("server.invalid-input");
  // Another language routes to another backend at the service: its webhook must be set up again.
  await r.targets.hook(tg, true, M);
  expect((await r.targets.update(tg, { language: "fr" }, M)).config?.hookConnectedAt).toBeNull();
  // A service whose backend sends no webhooks (Tidarr) says so.
  const music = await target("No hooks", "album", null, "http://t.test");
  expect(await code(r.targets.hook(music, true, M))).toBe("request.hook-unsupported");
});

test("removing a target fails its active requests and keeps them", async () => {
  const tg = await target("Radarr DE", "movie", "de");
  const a = await r.create(manager, { subject: MOVIE });
  const p = await r.create(viewer(), { subject: "tmdb:movie:900002" });
  const own = await r.create(viewer(B, { flags: { request: true, autoApprove: true } }), {
    subject: "tmdb:movie:900003",
  });
  // The admin page's confirm names how many would fail: the approved ones, not the pending one.
  expect((await r.targets.get(tg)).config?.active).toBe(2);
  expect((await r.targets.list(viewer(M, { role: "admin" }))).find((t) => t.id === tg)?.config?.active).toBe(2);
  await r.targets.remove(tg, M);
  const [fa, fp] = [await r.get(a.id, manager), await r.get(p.id, manager)];
  expect([fa.status, fa.detail?.code, fa.target]).toEqual(["failed", "request.target-removed", null]);
  expect([fp.status, fp.target]).toEqual(["pending", null]);
  // Without a target, approve (the app sends `{}`) and retry pick the enabled one for the kind and language; with
  // none, the requester's daily retry is not used up.
  expect(await code(r.decide(viewer(B), own.id, "retry"))).toBe("request.no-target");
  expect(await code(r.decide(manager, p.id, "approve"))).toBe("request.no-target");
  expect((await r.get(own.id, viewer(B))).canRetry).toBe(true);
  const next = await target("Radarr DE 2", "movie", "de");
  const [ra, rp] = [await r.decide(manager, a.id, "retry"), await r.decide(manager, p.id, "approve")];
  expect([ra.status, ra.target?.id, rp.status, rp.target?.id]).toEqual(["processing", next, "processing", next]);
});

test("changed files: every target that fills the library is told once, the one a title left stops looking for it", async () => {
  mkdirSync(join(media, "films-de"), { recursive: true });
  mkdirSync(join(media, "films-en"), { recursive: true });
  const de = await lib.add({ name: "Filme changed", language: "de", paths: ["films-de"] }, "system");
  const en = await lib.add({ name: "Films changed", language: "en", paths: ["films-en"] }, "system");
  const tg = await target("Radarr DE", "movie", "de", "http://de.test");
  const other = await target("Radarr EN", "movie", "en", "http://en.test");
  const told = async (c: Omit<Parameters<typeof r.filesChanged>[0], "kind" | "subjects">) => {
    await db.db.delete(job);
    changed.length = 0;
    await r.filesChanged({ kind: "movie", subjects: [MOVIE, "imdb:tt9900001"], ...c });
    const rows = await db.db.select().from(job).where(eq(job.kind, CHANGED));
    for (const j of rows) await r.tellChanged(j.payload as Parameters<typeof r.tellChanged>[0]);
    return (changed as { at: string }[]).sort((a, b) => a.at.localeCompare(b.at));
  };
  const subjects = [MOVIE, "imdb:tt9900001"];
  const [at, from, to] = ["http://de.test", "/m/films-de/Old", "/m/films-de/New"];
  expect(await r.toldOf("movie", de.id)).toBe("told");
  expect(await r.toldOf("series", de.id)).toBeNull();
  // Deleted, renamed, moved to the other language's library.
  expect(await told({ library: de.id, folder: from, gone: {} })).toEqual([
    { at, subjects, language: "de", folder: { from, to: from }, unwanted: {} },
  ] as never);
  expect(await told({ library: de.id, folder: from, to: { library: de.id, folder: to } })).toEqual([
    { at, subjects, language: "de", folder: { from, to } },
  ] as never);
  const there = "/m/films-en/Old";
  expect(await told({ library: de.id, folder: from, to: { library: en.id, folder: there } })).toEqual([
    { at, subjects, language: "de", folder: { from, to: from }, unwanted: {} },
    { at: "http://en.test", subjects, language: "en", folder: { from: there, to: there } },
  ] as never);
  // A title without a folder of its own cannot be followed: no longer looked for.
  expect(await told({ library: de.id, folder: null, to: { library: de.id, folder: to } })).toEqual([
    { at, subjects, language: "de", unwanted: {} },
  ] as never);
  // The service is down: tried again. It refuses: not again.
  const again = () =>
    r.tellChanged({ target: tg, body: { subjects: [MOVIE], unwanted: {} } }).then(
      () => null,
      (e) => [e.code, e.retryable],
    );
  withdrawError = new CrpError("unreachable", "down");
  expect(await again()).toEqual(["request.target-unreachable", true]);
  withdrawError = new CrpError("invalid", "no");
  expect(await again()).toEqual(["request.target-invalid", false]);
  // A service from before `changed`, a library no language tells the target of, and no target at all.
  await db.db
    .update(requestTarget)
    .set({ described: { ...fake.describe(), capabilities: { phases: [], webhooks: true, withdraw: true } } })
    .where(eq(requestTarget.id, other));
  expect(await r.toldOf("movie", en.id)).toBe("cannot");
  expect(await told({ library: en.id, folder: from, gone: {} })).toEqual([]);
  await lib.update(de.id, { language: null }, M);
  expect(await r.toldOf("movie", de.id)).toBe("cannot");
  await r.targets.remove(tg, M);
  await r.targets.remove(other, M);
  expect(await r.toldOf("movie", de.id)).toBeNull();
});

test("a disabled target gets nothing: approve re-picks, a stuck send fails", async () => {
  const off = await target("Radarr DE", "movie", "de");
  const p = await r.create(viewer(), { subject: MOVIE });
  const q = await r.create(viewer(), { subject: "tmdb:movie:900002" });
  await r.targets.update(off, { enabled: false }, M);
  expect(await code(r.decide(manager, p.id, "approve"))).toBe("request.no-target");
  const on = await target("Radarr DE 2", "movie", "de");
  const a = await r.decide(manager, p.id, "approve");
  expect([a.status, a.target?.id]).toEqual(["processing", on]);
  // An approved request whose target was turned off before the send.
  await db.db.update(request).set({ status: "approved" }).where(eq(request.id, q.id));
  calls.length = 0;
  expect((await r.send(q.id)).detailCode).toBe("request.no-target");
  expect(calls).toEqual([]);
});

test("withdraw: a cancelled sent request is unmonitored at the target, unless another still wants it", async () => {
  const tg = await target("Radarr DE", "movie", "de");
  const sonarr = await target("Sonarr DE", "series", "de");
  const a = await r.create(manager, { subject: MOVIE });
  await r.decide(manager, a.id, "cancel");
  expect(withdrawn).toEqual([{ externalRef: `ref-${MOVIE}`, scope: {} }]);
  // Another open request for the same title at the target: nothing is withdrawn.
  const b = await r.create(manager, { subject: "tmdb:movie:900002" });
  const row = (await db.db.select().from(request).where(eq(request.id, b.id)))[0];
  if (!row) throw new Error("no row");
  await db.db.insert(request).values({ ...row, id: "rq_01kav9ft00twin0000000000000", status: "pending", targetId: tg });
  withdrawn.length = 0;
  await r.decide(manager, b.id, "cancel");
  expect(withdrawn).toEqual([]);
  // A series: only the seasons no other open request still wants.
  const s = await r.create(manager, { subject: SERIES, seasons: [1, 2] });
  const srow = (await db.db.select().from(request).where(eq(request.id, s.id)))[0];
  if (!srow) throw new Error("no row");
  await db.db
    .insert(request)
    .values({ ...srow, id: "rq_01kav9ft00twin1000000000000", status: "pending", seasons: [2], targetId: sonarr });
  await r.decide(manager, s.id, "cancel");
  expect(withdrawn).toEqual([{ externalRef: `ref-${SERIES}`, scope: { seasons: [1] } }]);
  // A failing withdraw never blocks the cancel; the target's health shows it.
  withdrawError = new CrpError("unreachable", "down");
  const c = await r.create(manager, { subject: "tmdb:movie:900003" });
  expect((await r.decide(manager, c.id, "cancel")).status).toBe("cancelled");
  expect((await r.targets.get(tg)).config?.health.code).toBe("request.target-unreachable");
});

test("cancelled while the target takes it: it is withdrawn there, and the asker gets the cancelled request", async () => {
  const tg = await target("Radarr DE", "movie", "de");
  const submit = fake.submit;
  /** Cancels the request while `run`'s submit is at the target. */
  const cancelDuring = async <T>(run: () => Promise<T>) => {
    fake.submit = async (...a) => {
      const [row] = await db.db.select().from(request).where(eq(request.status, "approved"));
      expect((await r.decide(manager, row?.id ?? "", "cancel")).status).toBe("cancelled");
      expect(withdrawn).toEqual([]);
      return submit(...a);
    };
    try {
      return await run();
    } finally {
      fake.submit = submit;
    }
  };
  expect((await cancelDuring(() => r.create(manager, { subject: MOVIE }))).status).toBe("cancelled");
  expect(withdrawn).toMatchObject([{ externalRef: `ref-${MOVIE}` }]);

  // A target that refuses it: nothing to withdraw, still cancelled.
  withdrawn.length = 0;
  submitError = new CrpError("invalid", "excluded by a list");
  expect((await cancelDuring(() => r.create(manager, { subject: MOVIE }))).status).toBe("cancelled");
  expect(withdrawn).toEqual([]);
  submitError = null;

  // The sync job's resend of an approved request that never went out.
  const stuck = await r.create(viewer(A), { subject: MOVIE });
  await db.db
    .update(request)
    .set({ status: "approved", targetId: tg, decidedAt: new Date(clock) })
    .where(eq(request.id, stuck.id));
  clock += 10 * 60_000;
  await cancelDuring(() => r.sync());
  expect((await r.get(stuck.id, manager)).status).toBe("cancelled");
  expect(withdrawn).toMatchObject([{ externalRef: `ref-${MOVIE}` }]);
});

test("search's have: a film counts any copy's language, a series only a language every episode has", () => {
  const lang = (l: string, items: number, of: number) => ({ lang: l, items, of, seasons: [] });
  const h = { titleId: "ti_1", languages: [lang("en", 1, 1), lang("it", 1, 1)] };
  expect(heldIn(h, "movie")).toEqual(["en", "it"]);
  expect(heldIn({ titleId: null, languages: [] }, "movie")).toEqual([]);
  const show = { titleId: "ti_2", languages: [lang("en", 24, 24), lang("de", 8, 24), lang("fr", 0, 0)] };
  expect(heldIn(show, "series")).toEqual(["en"]);
});

test("search and find tell what the library has only from the caller's libraries", async () => {
  const asked: (string[] | null)[] = [];
  const { have, search } = catalog;
  catalog.have = async (subject, libraries) => {
    asked.push(libraries);
    return libraries?.includes("lb_kids") === false ? { titleId: null, languages: [] } : have(subject, libraries);
  };
  catalog.search = async () => [
    {
      subject: MOVIE,
      kind: "movie",
      name: "Paper Lanterns",
      year: 2019,
      posterUrl: null,
      titleId: "ti_aaaaaaaaaaaaaaaa",
    },
  ];
  try {
    haves.set(MOVIE, { titleId: "ti_aaaaaaaaaaaaaaaa", languages: [{ lang: "de", items: 1, of: 1, seasons: [] }] });
    const restricted = viewer(A, { libraries: ["lb_own"] });
    expect((await r.search(restricted, "paper")).items.map((x) => x.have)).toEqual([[]]);
    expect((await r.find(restricted, MOVIE)).languages).toEqual([]);
    expect((await r.search(viewer(), "paper")).items.map((x) => x.have)).toEqual([["de"]]);
    expect(asked.slice(0, 2)).toEqual([["lb_own"], ["lb_own"]]);
  } finally {
    Object.assign(catalog, { have, search });
  }
});

test("search: the best twenty, or as many as the caller takes (Discover hides what the library has)", async () => {
  const { search } = catalog;
  catalog.search = async () =>
    Array.from({ length: 40 }, (_, i) => ({
      subject: `tmdb:movie:${i + 1}`,
      kind: "movie" as const,
      name: `Lamp ${i + 1}`,
      year: 2019,
      posterUrl: null,
      titleId: null,
    }));
  try {
    expect((await r.search(viewer(), "lamp")).items).toHaveLength(20);
    expect((await r.search(viewer(), "lamp", undefined, 40)).items).toHaveLength(40);
  } finally {
    Object.assign(catalog, { search });
  }
});

test("a series request whose seasons have not aired yet stays put while the title is in the library", async () => {
  await target("Sonarr DE", "series", "de");
  haves.set(SERIES, {
    titleId: "ti_bbbbbbbbbbbbbbbb",
    languages: [{ lang: "de", items: 16, of: 16, seasons: [1, 2].map((number) => ({ number, items: 8 })) }],
  });
  const s = await r.create(manager, { subject: SERIES, seasons: [3] });
  expect([s.status, s.scope.seasons]).toEqual(["processing", [3]]);
  expect(await r.recheck()).toBe(0);
  expect((await r.get(s.id, manager)).status).toBe("processing");
});

test("find: a kids profile and a person without the request flag see no targets, no requests, cause no lookups", async () => {
  await target("Radarr DE", "movie", "de");
  await r.create(viewer(B), { subject: MOVIE });
  calls.length = 0;
  for (const c of [viewer(A, { kids: true }), viewer(A, { flags: { request: false, autoApprove: false } })]) {
    const f = await r.find(c, MOVIE);
    expect([f.targets, f.requests]).toEqual([[], []]);
  }
  expect(calls).toEqual([]);
  const f = await r.find(viewer(), MOVIE);
  expect([f.targets.map((t) => t.state), f.requests.length]).toEqual([["requested"], 1]);
});

test("an album (Catodi Music) works like a movie: no seasons, one copy in any language is enough", async () => {
  const ALBUM = "mbid:release-group:a1a1a1a1-0000-4000-8000-000000000001";
  await target("Tidarr", "album", null);
  expect(await code(r.create(viewer(), { subject: ALBUM, seasons: [1] }))).toBe("request.invalid-scope");
  const a = await r.create(viewer(), { subject: ALBUM });
  expect([a.kind, a.status, a.scope.seasons]).toEqual(["album", "pending", null]);
  expect(await code(r.create(viewer(B), { subject: ALBUM }))).toBe("request.already-requested");
  haves.set(ALBUM, { titleId: "al_x", languages: [{ lang: "und", items: 1, of: 1, seasons: [] }] });
  expect(await r.recheck([ALBUM])).toBe(1);
  expect((await r.get(a.id, viewer())).status).toBe("available");
  expect(await code(r.create(viewer(), { subject: ALBUM }))).toBe("request.already-available");
});

test("a target's own album keeps its name on the request: a restarted server still finds it in the library", async () => {
  const subject = "tidal:album:100001";
  const found = { subject, name: "Northern Lights", artist: "Ada Vale", year: 2021 };
  services.set("http://own.test", {
    ...fake,
    describe: () => ({ ...fake.describe(), subjectSchemes: ["tidal:album"], search: ["album"] }),
    search: async () => ({ items: [found] }),
  });
  try {
    await target("Tidarr", "album", null, "http://own.test");
    const asked: unknown[] = [];
    const cat: RequestCatalog = {
      search: async () => null,
      describe: async (_s, _l, f) =>
        f ? { name: f.name, year: f.year, overview: null, posterUrl: null, seasons: [], alt: [] } : null,
      have: async (_s, _l, _since, f) => {
        asked.push(f);
        return { titleId: null, languages: [] };
      },
    };
    r.useCatalog(cat);
    expect(await r.search(viewer(), "north", "album")).toMatchObject({ catalogue: "target", items: [{ subject }] });
    await r.create(viewer(), { subject });
    // Another instance: nothing in memory, only the row.
    const again = createRequests(deps);
    again.useCatalog(cat);
    asked.length = 0;
    await again.recheck([subject]);
    // Twice: by its full name, then as what came since it was asked for.
    expect(asked).toMatchObject([found, found]);
  } finally {
    r.useCatalog(catalog);
  }
});

// --- Music: the targets' own search and IDs (spec §4) ---------------------------------------------------------------

const MB_ALBUM = "mbid:release-group:a1a1a1a1-0000-4000-8000-000000000001";
const OWN_ALBUM = "tidal:album:100001";
const OWN_ARTIST = "tidal:artist:300001";
const auto = viewer(A, { flags: { request: true, autoApprove: true } });
/** What the music target finds by kind (an error: its search fails), and how often the catalogue was asked. */
let own: Record<string, Found[] | CrpError> = {};
let asksCatalog = 0;
const musicHit = { subject: MB_ALBUM, kind: "album" as const, name: "Northern Lights · Ada Vale", year: 2021 };
const music: RequestCatalog = {
  same: (a, b) => a.name.toLowerCase() === b.name.toLowerCase() && a.artist === b.artist,
  search: async () => {
    asksCatalog++;
    return [{ ...musicHit, posterUrl: null, titleId: null, called: { name: "Northern Lights", artist: "Ada Vale" } }];
  },
  describe: async (s, _l, f) => {
    const named = f ?? (s === ARTIST ? { name: "Ada Vale" } : { name: "Northern Lights", artist: "Ada Vale" });
    return {
      name: named.name,
      artist: named.artist,
      year: null,
      overview: null,
      posterUrl: f?.posterUrl ?? null,
      seasons: [],
      alt: [],
    };
  },
  have: (...a) => stubHave(...a),
};
const musicTarget = (kind: "album" | "artist", over: Partial<Connector> = {}) => {
  services.set("http://music.test", {
    ...fake11,
    describe: () => ({
      ...fake11.describe(),
      subjectSchemes: ["mbid:release-group", "mbid:artist", "tidal:album", "tidal:artist"],
      search: ["album", "artist"],
    }),
    search: async (_conn, input) => {
      const found = own[input.kind] ?? [];
      if (found instanceof CrpError) throw found;
      return { items: found };
    },
    ...over,
  });
  return target("Tidarr", kind, null, "http://music.test");
};
const withMusic = async (run: () => Promise<void>) => {
  r.useCatalog(music);
  own = {
    album: [
      {
        subject: OWN_ALBUM,
        name: "Northern Lights",
        artist: "Ada Vale",
        year: 2021,
        posterUrl: "https://covers.example/1.jpg",
        release: "ep",
        tracks: 5,
      },
    ],
    artist: [{ subject: OWN_ARTIST, name: "Ada Vale", artist: null, year: null }],
  };
  asksCatalog = 0;
  try {
    await run();
  } finally {
    r.useCatalog(catalog);
  }
};

test("music search: the target's own first; the catalogue only when that finds nothing, fails or is not there", () =>
  withMusic(async () => {
    expect(await r.search(viewer(), "north", "album")).toMatchObject({ catalogue: "ok", items: [musicHit] });
    await musicTarget("album");
    asksCatalog = 0;
    // No kind: albums, as the catalogue answers it.
    for (const kind of ["album", undefined] as const)
      expect(await r.search(viewer(), "north", kind)).toMatchObject({
        catalogue: "target",
        items: [
          {
            subject: OWN_ALBUM,
            name: "Northern Lights · Ada Vale",
            posterUrl: "https://covers.example/1.jpg",
            release: "ep",
            tracks: 5,
            requested: false,
          },
        ],
      });
    expect(asksCatalog).toBe(0);
    for (const answer of [[], new CrpError("unreachable", "down")]) {
      own.album = answer;
      expect(await r.search(viewer(), "north", "album")).toMatchObject({ catalogue: "ok", items: [musicHit] });
    }
    expect(asksCatalog).toBe(2);
    // The catalogue is down too: nothing found is the target's word, unreachable when it failed as well.
    const { search } = music;
    music.search = async () => null;
    try {
      expect((await r.search(viewer(), "north", "album")).catalogue).toBe("unreachable");
      own.album = [];
      expect(await r.search(viewer(), "north", "album")).toEqual({ catalogue: "target", items: [] });
    } finally {
      music.search = search;
    }
  }));

test("music: one album under the target's ID and the catalogue's is requested once, and its hit says so", () =>
  withMusic(async () => {
    await musicTarget("album");
    await r.search(viewer(), "north", "album");
    const a = await r.create(auto, { subject: OWN_ALBUM });
    expect(a).toMatchObject({ status: "processing", posterUrl: "https://covers.example/1.jpg" });
    expect(await code(r.create(viewer(B), { subject: MB_ALBUM }))).toBe("request.already-requested");
    expect((await r.find(viewer(B), MB_ALBUM)).targets.map((t) => t.state)).toEqual(["requested"]);
    expect((await r.search(viewer(B), "north", "album")).items[0]?.requested).toBe(true);
    own.album = [];
    expect((await r.search(viewer(B), "north", "album")).items[0]).toMatchObject({
      subject: MB_ALBUM,
      requested: true,
    });
    // The other way round.
    await r.decide(manager, a.id, "cancel");
    await r.create(viewer(B), { subject: MB_ALBUM });
    expect(await code(r.create(auto, { subject: OWN_ALBUM }))).toBe("request.already-requested");
  }));

test("an artist's new albums: on once, seen on the hit, switched off at the target by who asked or a manager", () =>
  withMusic(async () => {
    await musicTarget("artist");
    const hit = async (c: Caller) => (await r.search(c, "ada", "artist")).items[0];
    expect(await hit(auto)).toMatchObject({ requested: false, newAlbums: null });
    const w = await r.create(auto, { subject: OWN_ARTIST, releases: "new" });
    expect(w.status).toBe("available");
    expect(await hit(auto)).toMatchObject({
      requested: false,
      newAlbums: { request: w.id, pending: false, canStop: true },
    });
    expect((await hit(viewer(B)))?.newAlbums?.canStop).toBe(false);
    // On is on, under either ID; every album there is stays its own wish.
    for (const subject of [OWN_ARTIST, ARTIST])
      expect(await code(r.create(viewer(B), { subject, releases: "new" }))).toBe("request.already-requested");
    const all = await r.create(auto, { subject: OWN_ARTIST });
    expect(all.status).toBe("processing");
    expect(await hit(auto)).toMatchObject({ requested: true, newAlbums: { request: w.id } });

    expect(await code(r.decide(viewer(B), w.id, "cancel"))).toBe("request.not-found");
    // The target does not let go: it stays on, and says so.
    withdrawn.length = 0;
    withdrawError = new CrpError("unreachable", "down");
    expect(await code(r.decide(auto, w.id, "cancel"))).toBe("request.target-unreachable");
    withdrawError = null;
    expect((await hit(auto))?.newAlbums?.request).toBe(w.id);
    withdrawn.length = 0;
    // A second one for the same artist (one that failed, sent again) goes off with it.
    const [row] = await db.db.select().from(request).where(eq(request.id, w.id));
    if (!row) throw new Error("no row");
    const twin = "rq_01kav9ft00twin2000000000000";
    await db.db.insert(request).values({ ...row, id: twin });
    expect((await r.decide(auto, w.id, "cancel")).status).toBe("cancelled");
    expect((await r.get(twin, manager)).status).toBe("cancelled");
    expect(withdrawn).toEqual([{ externalRef: `ref-${OWN_ARTIST}`, scope: { releases: "new" } }]);
    expect((await hit(auto))?.newAlbums).toBeNull();
    // Off is off: it can be switched on again.
    expect((await r.create(auto, { subject: OWN_ARTIST, releases: "new" })).status).toBe("available");
  }));

test("an artist's new albums at a target that cannot withdraw: refused instead of shown as off", () =>
  withMusic(async () => {
    const describe = () => ({
      ...fake11.describe(),
      subjectSchemes: ["tidal:artist"],
      search: ["artist"],
      capabilities: { phases: [], webhooks: false, withdraw: false },
    });
    await musicTarget("artist", { describe: describe as Connector["describe"] });
    await r.search(auto, "ada", "artist");
    const w = await r.create(auto, { subject: OWN_ARTIST, releases: "new" });
    expect((await r.search(manager, "ada", "artist")).items[0]?.newAlbums?.canStop).toBe(false);
    expect(await code(r.decide(manager, w.id, "cancel"))).toBe("request.cannot-stop");
    expect((await r.get(w.id, manager)).status).toBe("available");
    // Still waiting for a manager, nothing is at the target: the asker takes it back as any request.
    await r.decide(
      manager,
      (await r.create(viewer(B), { subject: "tidal:artist:300002", releases: "new" })).id,
      "cancel",
    );
  }));

test("a target that reports complete gets its libraries scanned once, also when its webhook is set up", async () => {
  mkdirSync(join(media, "music"), { recursive: true });
  const l = await lib.add({ name: "Musik", language: "de", paths: ["music"] }, "system");
  const t = await r.targets.create(
    { name: "Tidarr", kind: "album", language: null, enabled: true, url: "http://t.test", libraries: [l.id] },
    M,
  );
  await r.targets.setSecret(t.id, KEY, M);
  // Set up once, but what it sends no longer arrives (an old address).
  await db.db.update(requestTarget).set({ hookConnectedAt: new Date() }).where(eq(requestTarget.id, t.id));
  const a = await r.create(manager, { subject: "mbid:release-group:a1a1a1a1-0000-4000-8000-000000000004" });
  expect(a.status).toBe("processing");
  await db.db.delete(job);
  const scans = async () => (await db.db.select().from(job).where(eq(job.kind, "files.scan"))).length;
  statusAnswer = () => ({ phase: { kind: "downloading", pct: 10, etaS: null }, complete: false });
  await r.sync();
  expect(await scans()).toBe(0);
  statusAnswer = () => ({ phase: { kind: "importing" }, complete: true });
  await r.sync();
  expect(await scans()).toBe(1);
  expect((await r.get(a.id, manager)).phase).toEqual({ kind: "importing" });
  // Only the first complete: an album the library never matches is not rescanned every run.
  await db.db.delete(job);
  await r.sync();
  expect(await scans()).toBe(0);
});

// --- Single episodes, tracks and artists -----------------------------------------------------------------------

const TRACK = "mbid:recording:b2b2b2b2-0000-4000-8000-000000000001";
const ARTIST = "mbid:artist:c3c3c3c3-0000-4000-8000-000000000001";
const ep = (season: number, episode: number) => ({ season, episode });
const seasonHave = (number: number, episodes: number[]) => ({ number, items: episodes.length, episodes });

test("a service without episodes: whole seasons go out, single episodes are refused before any call", async () => {
  await target("Sonarr DE", "series", "de");
  expect((await r.targets.list(manager)).map((t) => t.scopes)).toEqual([["seasons"]]);
  expect(await code(r.create(viewer(), { subject: SERIES, episodes: [ep(1, 2)] }))).toBe("request.invalid-scope");
  expect(calls).toEqual([]);
  const s = await r.create(viewer(A, { flags: { request: true, autoApprove: true } }), {
    subject: SERIES,
    seasons: [1],
  });
  expect(s).toMatchObject({ status: "processing", scope: { seasons: [1], episodes: null, releases: null } });
  expect(calls.map((c) => c.call)).toEqual(["submit"]);
});

test("single episodes: checked against the catalogue, the library's left out, duplicates trimmed, sent", async () => {
  sent11.length = 0;
  await target("Sonarr DE", "series", "de", "http://v11.test");
  const auto = viewer(A, { flags: { request: true, autoApprove: true } });
  expect(await code(r.create(auto, { subject: SERIES, episodes: [ep(1, 9)] }))).toBe("request.invalid-scope");
  expect(await code(r.create(auto, { subject: SERIES, episodes: [ep(7, 1)] }))).toBe("request.invalid-scope");
  expect(await code(r.create(auto, { subject: SERIES, seasons: [1], episodes: [ep(2, 1)] }))).toBe(
    "request.invalid-scope",
  );
  haves.set(SERIES, {
    titleId: "ti_series",
    languages: [{ lang: "de", items: 2, of: 16, seasons: [seasonHave(1, [1, 2])] }],
  });
  expect(await code(r.create(auto, { subject: SERIES, episodes: [ep(1, 2), ep(1, 1)] }))).toBe(
    "request.already-available",
  );
  const a = await r.create(auto, { subject: SERIES, episodes: [ep(2, 1), ep(1, 3), ep(1, 2), ep(1, 3)] });
  expect(a).toMatchObject({ status: "processing", scope: { seasons: null, episodes: [ep(1, 3), ep(2, 1)] } });
  expect(sent11.at(-1)?.scope).toEqual({ episodes: [ep(1, 3), ep(2, 1)] });
  // Someone else: 1×3 is covered, 1×4 is new; a single-episode request does not cover whole seasons.
  const b = await r.create(viewer(B), { subject: SERIES, episodes: [ep(1, 3), ep(1, 4)] });
  expect(b.scope.episodes).toEqual([ep(1, 4)]);
  expect(await code(r.create(viewer(B), { subject: SERIES, episodes: [ep(1, 3)] }))).toBe("request.already-requested");
  expect((await r.create(viewer(B), { subject: SERIES, seasons: [2] })).scope.seasons).toEqual([2]);
  // Availability: every asked episode in the language.
  expect(await r.recheck([SERIES])).toBe(0);
  haves.set(SERIES, {
    titleId: "ti_series",
    languages: [{ lang: "de", items: 4, of: 16, seasons: [seasonHave(1, [1, 2, 3]), seasonHave(2, [1])] }],
  });
  expect(await r.recheck([SERIES])).toBe(1);
  expect((await r.get(a.id, manager)).status).toBe("available");
  // The find answer lists what the target can take.
  const found = await r.find(viewer(), SERIES);
  expect(found.targets[0]?.scopes).toEqual(["seasons", "episodes", "releases"]);
  expect(found.requests.find((x) => x.id === b.id)?.episodes).toEqual([ep(1, 4)]);
});

test("tracks and artists: a track like an album; an artist's new releases done once sent, all albums after the target", async () => {
  sent11.length = 0;
  await target("Tidarr", "track", null, "http://tidarr.test");
  await target("Tidarr artists", "artist", null, "http://tidarr.test");
  const auto = viewer(A, { flags: { request: true, autoApprove: true } });
  expect(await code(r.create(auto, { subject: TRACK, releases: "new" }))).toBe("request.invalid-scope");
  const t = await r.create(auto, { subject: TRACK });
  expect(t).toMatchObject({ kind: "track", status: "processing", scope: { language: null, releases: null } });
  haves.set(TRACK, { titleId: "tr_1", languages: [{ lang: "und", items: 1, of: 1, seasons: [] }] });
  expect(await r.recheck([TRACK])).toBe(1);
  expect(await code(r.create(viewer(B), { subject: TRACK }))).toBe("request.already-available");

  // New releases only: the watch is the whole request.
  const w = await r.create(auto, { subject: ARTIST, releases: "new" });
  expect(w).toMatchObject({ kind: "artist", status: "available", scope: { releases: "new" } });
  expect(sent11.at(-1)?.scope).toEqual({ releases: "new" });
  // Every album: the library having some does not make it available; the target being done with it does.
  haves.set(ARTIST, { titleId: "ar_1", languages: [{ lang: "und", items: 1, of: 1, seasons: [] }] });
  const all = await r.create(auto, { subject: ARTIST });
  expect(all).toMatchObject({ status: "processing", scope: { releases: "all" } });
  expect(sent11.at(-1)?.scope).toEqual({});
  expect(await r.recheck([ARTIST])).toBe(0);
  await r.sync();
  expect((await r.get(all.id, manager)).status).toBe("processing");
  status11 = () => ({ phase: { kind: "importing" }, complete: true });
  await r.sync();
  expect(await r.get(all.id, manager)).toMatchObject({ status: "available", titleId: "ar_1" });
  status11 = () => ({ phase: { kind: "queued" }, complete: false });
});

test("new releases only need a target that lists releases; every album works with any artist connector", async () => {
  expect(await code(target("Old", "artist", null, "http://arr.test"))).toBe("request.kind-unserved");
  const scopes: unknown[] = [];
  services.set("http://artist.test", {
    ...fake,
    describe: () => ({ ...fake.describe(), id: "fake-artist", kinds: ["artist"], subjectSchemes: ["mbid:artist"] }),
    submit: async (conn, input) => {
      scopes.push(input.scope);
      return fake.submit(conn, input);
    },
    status: async (conn, input) => {
      scopes.push(input.scope);
      return fake.status(conn, input);
    },
  });
  // A pending all-albums request on a target that lists releases; that target is swapped for one that does not.
  const tidarr = await target("Tidarr artists", "artist", null, "http://tidarr.test");
  const all = await r.create(viewer(), { subject: ARTIST });
  expect(all).toMatchObject({ status: "pending", scope: { releases: "all" } });
  await r.targets.update(tidarr, { enabled: false }, M);
  const plain = await target("Artists", "artist", null, "http://artist.test");
  expect(await code(r.create(manager, { subject: ARTIST, releases: "new", targetId: plain }))).toBe(
    "request.invalid-scope",
  );
  const sent = await r.decide(manager, all.id, "approve", { targetId: plain });
  expect(sent).toMatchObject({ status: "processing", target: { id: plain } });
  await r.sync();
  // Neither submit nor status carries a scope key the connector does not list.
  expect(scopes).toEqual([{}, {}]);
});

test("MCP requests and request_decide: the agent's rights come from its owner's role; viewers see only their own", async () => {
  const tg = await target("Radarr DE", "movie", "de");
  const roles: Record<string, string> = { [A]: "viewer", [M]: "manager" };
  const fakes: Record<string, unknown> = {
    "core.db": db,
    "core.events": events,
    "core.audit": audit,
    "core.tokenbox": tokenbox,
    "core.files": { rescanFolder: sc.rescanFolder, moved: sc.moved, scan: sc.scan, libraries: lib.libraries },
    "core.settings": { get: () => "https://catodi.example" },
    "core.identity": { person: async (id: string) => ([A, B, M].includes(id) ? { language: "en" } : undefined) },
    "core.access": {
      get: async (id: string) => ({
        role: roles[id] ?? "viewer",
        flags: { request: true, autoApprove: false },
        libraries: null,
        disabled: false,
      }),
    },
    "core.profiles": { list: async () => [] },
  };
  await requestsModule.start?.({ log, need: (m: { id: string }) => fakes[m.id] } as never);
  const tool = (name: string) =>
    requestsModule.mcpTools?.find((x) => x.name === name) as unknown as {
      run: (input: unknown, ctx: unknown) => Promise<{ status?: string; items?: { id: string }[] }>;
    };
  const run = (name: string, person: string, input: Record<string, unknown>) =>
    tool(name).run({ limit: 50, ...input }, { log, person, agent: "ag_01kav9ft00z000000000000000" });
  const row = async (personId: string, status: "pending" | "failed") => {
    const id = `rq_01kav9ft00${({ [A]: "a", [B]: "b", [M]: "m" } as Record<string, string>)[personId]}${status === "failed" ? "f" : "p"}00000000000000`;
    await db.db.insert(request).values({
      id,
      personId,
      subject: MOVIE,
      alt: [],
      kind: "movie",
      name: "x",
      status,
      targetId: tg,
      createdAt: new Date(clock),
      updatedAt: new Date(clock),
    });
    return id;
  };
  const annas = await row(A, "pending");
  const bens = await row(B, "pending");
  const mines = await row(M, "pending");

  // list: always the caller's own, a manager's too.
  expect((await run("requests", A, { action: "list" })).items?.map((x) => x.id)).toEqual([annas]);
  expect((await run("requests", M, { action: "list" })).items?.map((x) => x.id)).toEqual([mines]);
  // get: someone else's request is not found, even for a manager.
  expect(await code(run("requests", A, { action: "get", request: bens }))).toBe("request.not-found");
  expect(await code(run("requests", M, { action: "get", request: bens }))).toBe("request.not-found");
  expect((await run("requests", A, { action: "get", request: annas })).status).toBe("pending");
  // cancel and retry act as a viewer: a manager can't touch someone else's request through this tool.
  expect(await code(run("requests", M, { action: "cancel", request: bens }))).toBe("request.not-found");
  expect(await code(run("requests", A, { action: "cancel", request: bens }))).toBe("request.not-found");
  expect(await code(run("requests", M, { action: "retry", request: bens }))).toBe("request.not-found");
  expect(await code(run("requests", A, { action: "retry", request: annas }))).toBe("request.invalid-state");
  expect((await run("requests", A, { action: "cancel", request: annas })).status).toBe("cancelled");
  // request_decide: a viewer's agent sees only its own and decides nothing; a manager's acts on anyone's.
  expect((await run("request_decide", A, { action: "list" })).items?.map((x) => x.id)).toEqual([annas]);
  expect(await code(run("request_decide", A, { action: "counts" }))).toBe("request.not-found");
  expect(await code(run("request_decide", A, { action: "decline", request: bens }))).toBe("request.not-found");
  expect((await run("request_decide", M, { action: "list" })).items).toHaveLength(3);
  expect((await run("request_decide", M, { action: "decline", request: bens, reason: "no" })).status).toBe("declined");
  // An agent whose owner is gone has no caller.
  expect(await code(run("requests", "us_01kav9ft00x000000000000000", { action: "list" }))).toBe("server.not-found");
});

test("VAPP-21: a session without a picked profile asks in the first profile's audio languages", async () => {
  const first = { id: "pr_first", audioLanguages: ["en", "it"], chips: [] as string[] };
  const active = async (me: Me) => (me.profile?.id === "pr_kids" ? { ...first, audioLanguages: ["de"] } : first);
  const profiles = { active } as unknown as Parameters<typeof callerOf>[1];
  const me = {
    person: { id: "us_01kavaaaaaaaaaaaaaaaaaaaaa", name: "Test", language: "en", email: null },
    role: "member",
    flags: { request: true, autoApprove: false, download: false, manageCollections: false },
    libraries: null,
    profile: null,
  } as unknown as Me;
  expect((await callerOf(me, profiles)).audio).toEqual(["en", "it"]);
  const kids = { ...me, profile: { id: "pr_kids", kidsMaxAge: 10 } } as unknown as Me;
  expect(await callerOf(kids, profiles)).toMatchObject({ audio: ["de"], kids: true });
  // The languages the profile shows come first; an audio language among them stays the first choice.
  const shows = async (chips: string[]) =>
    (await callerOf(me, { active: async () => ({ ...first, chips }) } as unknown as typeof profiles)).audio;
  expect(await shows(["de"])).toEqual(["de", "en", "it"]);
  expect(await shows(["de", "it"])).toEqual(["it", "de", "en"]);
});
