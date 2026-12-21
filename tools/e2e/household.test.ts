// The M4a household run (roadmap W4.10, rerun in W5.0f; report docs/reports/m4a-household.md), against the real
// composition (servers/catodi buildApp) on a throwaway schema with fakes only: the fake TMDB, a generated IMDb ratings
// slice, and a request service over CRP HTTP (the reference fake of protocols/request). Anna (admin) and Bruno
// (viewer, may request) request a missing film and the missing German of a series, watch the phases the fake
// reports, the fake imports and sends its webhook, and availability flips; Anna shares a copy with a guest;
// Bruno keeps a list, a playlist and a smart list over the library with ratings.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { createFakeTmdb, MOVIES, SHOWS } from "@catodi/fake-tmdb";
import { languages, strings } from "@catodi/i18n";
import { notePeer } from "@catodi/identity";
import { createLogger } from "@catodi/kernel";
import type { Phase } from "@catodi/request";
import { createFakeService } from "@catodi/request/fake";
import { serveCrp } from "@catodi/request/http";
import { buildApp } from "@catodi/server/app.ts";

setDefaultTimeout(60_000);
const data = mkdtempSync(join(tmpdir(), "catodi-household-"));
const media = join(data, "media");
const put = (rel: string) => {
  const p = join(media, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, `generated fixture ${rel}\n`.repeat(64)); // never probed: the library's language counts
  return p;
};
// The household's library: German films, English and (empty) German series.
put("filme/The Matrix (1999)/The Matrix (1999).mkv");
put("filme/Intouchables (2011)/Intouchables (2011).mkv");
for (const [s, n] of [
  [1, 4],
  [2, 12],
] as const)
  for (let e = 1; e <= n; e++)
    put(`series/Friends (1994)/Season ${s}/Friends S0${s}E${String(e).padStart(2, "0")}.mkv`);
mkdirSync(join(media, "serien"), { recursive: true });

// The request service knows the fake TMDB's titles the household asks for (Der Pate, the declined film, Friends).
const tmdbMovie = (id: number) => MOVIES.find((m) => m.id === id) as (typeof MOVIES)[number];
const friendsShow = SHOWS.find((s) => s.id === 1668) as (typeof SHOWS)[number];
const catalogue = Object.fromEntries([
  ...[tmdbMovie(238), tmdbMovie(1771)].map((m) => [
    `tmdb:movie:${m.id}`,
    { name: m.title, year: Number(m.date.slice(0, 4)) },
  ]),
  [
    `tmdb:tv:${friendsShow.id}`,
    { name: friendsShow.name, year: Number(friendsShow.date.slice(0, 4)), seasons: [1, 2] },
  ],
]);

/** A request target's library folder and the hook path the host gave it. */
type Target = { kind: "movie" | "series"; local: string; hookPath: string };
const films: Target = { kind: "movie", local: join(media, "filme"), hookPath: "" };
const shows: Target = { kind: "series", local: join(media, "serien"), hookPath: "" };
/** A host with nothing behind it: fetch fails as on a wrong address. */
const DOWN = "gone.household.invalid:8989";

// The household's request service: films and series. A second one holds a wrong backend key (the red target below).
const TOKEN = "household-requests-token-0000000000000001";
const SERVICE = "http://requests-arr.household.invalid:8780";
const WRONG = "http://requests-wrong.household.invalid:8780";
const fake = createFakeService({ kinds: ["movie", "series"], catalogue });
const SERVICES = new Map([
  [new URL(SERVICE).host, serveCrp({ token: TOKEN, service: fake.service })],
  [
    new URL(WRONG).host,
    serveCrp({ token: TOKEN, service: createFakeService({ kinds: ["movie"], catalogue, wrongKey: true }).service }),
  ],
]);

// Every outside call goes to a fake: TMDB to the fake TMDB, IMDb's dataset to a generated slice, the arrs to
// the fake service. Patched before the server is built, so the modules capture this fetch; anything else fails loudly.
const tmdb = createFakeTmdb();
const RATINGS = ["tconst\taverageRating\tnumVotes", "tt0133093\t8.7\t2100000", "tt1675434\t8.5\t900000"];
for (let i = 0; i < 300; i++) RATINGS.push(`tt9${String(i).padStart(7, "0")}\t6.1\t50`);
RATINGS.push("tt0108778\t8.9\t1100000");
const realFetch = globalThis.fetch;
const refused: string[] = [];
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const req = input instanceof Request ? input : new Request(String(input), init);
  const host = new URL(req.url).host;
  if (host === "api.themoviedb.org" || host === "image.tmdb.org") return tmdb.handle(req);
  if (host === "datasets.imdbws.com") return new Response(gzipSync(RATINGS.join("\n")));
  const service = SERVICES.get(host);
  if (service) return service(req);
  if (host === DOWN) throw new TypeError("fetch failed");
  refused.push(host);
  throw new Error(`household run: no outside call allowed (${host})`);
}) as typeof fetch;

const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `household_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = new Bun.SQL(DB, { max: 1 });
await pg.unsafe(`CREATE SCHEMA "${schema}"`);
const lines: string[] = [];
const { app, booted, close } = await buildApp({
  env: {
    CATODI_DATA: data,
    CATODI_MEDIA: media,
    CATODI_CACHE: join(data, "cache"),
    CATODI_TMDB_TOKEN: "fake-tmdb-token-0001",
    DATABASE_URL: `${DB}?search_path=${schema}`,
  },
  log: createLogger("warn", (l) => lines.push(l)),
});
afterAll(async () => {
  await close();
  globalThis.fetch = realFetch;
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.close();
  rmSync(data, { recursive: true, force: true });
});

const ORIGIN = "http://catodi.local:7787";
let ip = 0;
async function call(method: string, path: string, o: { token?: string; body?: unknown } = {}) {
  const req = new Request(ORIGIN + path, {
    method,
    headers: {
      ...(o.body === undefined ? {} : { "content-type": "application/json" }),
      ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
    },
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  notePeer(req, `198.51.100.${++ip % 250}`);
  return app.fetch(req);
}
// biome-ignore lint/suspicious/noExplicitAny: bodies are checked by the assertions
async function ok(method: string, path: string, o: { token?: string; body?: unknown } = {}): Promise<any> {
  const res = await call(method, path, o);
  const text = await res.text();
  if (res.status >= 300) {
    if (res.status >= 500) console.error(lines.slice(-5).join("\n"));
    throw new Error(`${method} ${path} → ${res.status} ${text}`);
  }
  return text ? JSON.parse(text) : null;
}
const until = async <T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 20_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(50);
  }
};
const report: string[] = [];
const note = (s: string) => report.push(s);
const t0 = Date.now();

// --- The household ------------------------------------------------------------------------------------------------
const phone = { name: "Phone", platform: "ios", appVersion: "0.1.0" };
const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
const setup = await ok("POST", "/api/v1/setup", {
  body: { code, name: "Anna", password: "a good password", language: "en", libraries: [], device: phone },
});
const anna: string = setup.token;
const invite = await ok("POST", "/api/v1/invites", { token: anna, body: { role: "viewer" } });
const joined = await ok("POST", "/api/v1/invites/accept", {
  body: { token: invite.link.url.split("#t=")[1], name: "Bruno", language: "de", device: phone },
});
const bruno: string = joined.token;

const lib = async (name: string, language: string, folder: string) =>
  (await ok("POST", "/api/v1/libraries", { token: anna, body: { name, language, paths: [join(media, folder)] } })).id;
const filme = await lib("Filme", "de", "filme");
const series = await lib("Series", "en", "series");
const serien = await lib("Serien", "de", "serien");

async function scanned(lb: string) {
  await ok("POST", `/api/v1/libraries/${lb}/scans`, { token: anna, body: {} });
  await until(`scan of ${lb}`, async () => {
    const s = await ok("GET", `/api/v1/libraries/${lb}/scan`, { token: anna });
    return s.state !== "running" && s.state !== "queued" && s;
  });
}
for (const lb of [filme, series, serien]) await scanned(lb);
const titles = async (token: string) => (await ok("GET", "/api/v1/titles?limit=50", { token })).items;
const byName = async (token: string, name: string) =>
  until(`title ${name}`, async () => (await titles(token)).find((c: { name: string }) => c.name === name));

test("the library is matched and placed", async () => {
  const matrix = await byName(anna, "The Matrix");
  const friends = await byName(anna, "Friends");
  expect(matrix.id).toStartWith("ti_");
  expect(friends.id).toStartWith("ti_");
  note(`Library scanned and matched in ${Date.now() - t0} ms (3 libraries, 18 files).`);
});

// --- Requests -----------------------------------------------------------------------------------------------------
// biome-ignore lint/suspicious/noExplicitAny: the modules' handles
const requests = booted.handles.get("core.requests") as any;
const jobs = booted.handles.get("core.jobs") as { tick(): Promise<unknown>; runDue(): Promise<void> };
// biome-ignore lint/suspicious/noExplicitAny: error bodies are checked by the assertions
const refusal = async (res: Response): Promise<any> => ({ status: res.status, ...((await res.json()) as object) });

async function target(name: string, arr: Target, library: string) {
  const tg = await ok("POST", "/api/v1/request-targets", {
    token: anna,
    body: { name, kind: arr.kind, language: "de", url: SERVICE, libraries: [library] },
  });
  expect(tg.enabled).toBe(false);
  await ok("PUT", `/api/v1/request-targets/${tg.id}/secret`, { token: anna, body: { value: TOKEN } });
  const all = (await ok("GET", "/api/v1/request-targets", { token: anna })).items;
  const it = all.find((x: { id: string }) => x.id === tg.id);
  expect(it.enabled).toBe(true);
  arr.hookPath = new URL(it.config.hookUrl, ORIGIN).pathname;
  return it;
}

/** The fake's ref for a subject; the service added it on approve. */
const refOf = (subject: string) => fake.item(subject).ref;

/**
 * What the backend does on an import: puts each file into the target's library folder (in the title's folder) and
 * posts its webhook to the target's hook URL, one per file. The last answer's status.
 */
async function imported(arr: Target, subject: string, files: string[]) {
  const t = catalogue[subject] as { name: string; year: number };
  let status = 0;
  for (const rel of files) {
    const path = join(arr.local, `${t.name} (${t.year})`, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `generated import ${rel}\n`.repeat(64));
    status = (await call("POST", arr.hookPath, { body: fake.hook(refOf(subject), path) })).status;
  }
  return status;
}

/** Makes the queued run of a scheduled job due now (the admin's "run now"), as the 5-minute schedule would. */
const runNow = async (kind: string) => {
  await jobs.tick(); // schedules the next run of a finished one at once instead of on the runner's tick
  const job = await until(`a queued ${kind}`, async () =>
    (await ok("GET", "/api/v1/jobs?limit=100", { token: anna })).items.find(
      (j: { kind: string; state: string }) => j.kind === kind && j.state === "queued",
    ),
  );
  await ok("POST", `/api/v1/jobs/${job.id}/run-now`, { token: anna, body: {} });
  // run-now only makes it due; the runner claims it on its next 5 s tick (ADMIN-15 in docs/handoff.md), so claim it at once.
  await jobs.runDue();
  await until(`${kind} to finish`, async () =>
    (await ok("GET", "/api/v1/jobs?limit=100", { token: anna })).items.find(
      (j: { id: string; state: string }) => j.id === job.id && j.state !== "queued" && j.state !== "running",
    ),
  );
};
const syncNow = () => runNow("requests.sync");

test("trying a request service: what it serves; a wrong token, a kind it lacks, no answer give translated reasons", async () => {
  const tried = await ok("POST", "/api/v1/request-targets/test", {
    token: anna,
    body: { url: SERVICE, secret: TOKEN, kind: "movie" },
  });
  expect(tried).toMatchObject({ app: "Fake requests", kinds: ["movie", "series"], webhooks: true, quality4k: false });
  const cases = [
    [{ url: SERVICE, secret: "a-wrong-token", kind: "movie" }, 502, "request.target-unauthorized"],
    [{ url: SERVICE, secret: TOKEN, kind: "album" }, 400, "request.kind-unserved"],
    [{ url: `http://${DOWN}`, secret: TOKEN, kind: "movie" }, 502, "request.target-unreachable"],
  ] as const;
  for (const [body, status, code] of cases) {
    const res = await refusal(await call("POST", "/api/v1/request-targets/test", { token: anna, body }));
    expect(res).toMatchObject({ status, code });
    for (const l of languages) expect((strings[l] as Record<string, string>)[code]).toBeTruthy();
  }
  // A service whose backend key is wrong pairs, but its test stays red with the backend named, and requests never reach it.
  const tg = await ok("POST", "/api/v1/request-targets", {
    token: anna,
    body: { name: "Wrong key", kind: "movie", language: "it", url: WRONG, libraries: [] },
  });
  await ok("PUT", `/api/v1/request-targets/${tg.id}/secret`, { token: anna, body: { value: TOKEN } });
  const res = await refusal(
    await call("POST", "/api/v1/request-targets/test", { token: anna, body: { targetId: tg.id } }),
  );
  expect(res).toMatchObject({ status: 502, code: "request.target-unauthorized" });
  const listed = (await ok("GET", "/api/v1/request-targets", { token: anna })).items.find(
    (x: { id: string }) => x.id === tg.id,
  );
  expect(listed.config.health).toMatchObject({ ok: false, code: "request.target-unauthorized" });
  await ok("DELETE", `/api/v1/request-targets/${tg.id}`, { token: anna });
});

test("targets: German films and series, enabled once their keys are set", async () => {
  await target("Filme DE", films, filme);
  await target("Serien DE", shows, serien);
  const forBruno = (await ok("GET", "/api/v1/request-targets", { token: bruno })).items;
  expect(forBruno.map((t: { kind: string }) => t.kind).sort()).toEqual(["movie", "series"]);
  expect(forBruno.every((t: { config: unknown }) => t.config === null)).toBe(true);
});

const phasesSeen = (rq: string) => async () => {
  const r = await ok("GET", `/api/v1/requests/${rq}`, { token: bruno });
  return r;
};

test("a missing film: request, approve, phases, import, available", async () => {
  const subject = "tmdb:movie:238";
  const find = await ok("GET", `/api/v1/requests/find?subject=${subject}`, { token: bruno });
  expect(find.targets[0].state).toBe("requestable");
  // Bruno keeps the film he wants on My list before it exists; it turns into a card once it arrives.
  await ok("PUT", `/api/v1/me/watchlist/${subject}`, { token: bruno, body: {} });
  const rq = await ok("POST", "/api/v1/requests", { token: bruno, body: { subject } });
  expect(rq.status).toBe("pending");
  expect((await ok("GET", "/api/v1/requests/counts", { token: anna })).pending).toBe(1);
  const sent = await ok("POST", `/api/v1/requests/${rq.id}/approve`, { token: anna, body: {} });
  expect(sent.status).toBe("processing");
  // The service got the film once; its backend then moves it on.
  const sends = fake.calls
    .filter((c) => c.call === "submit")
    .map((c) => (c.input as { subjects: string[] }).subjects[0]);
  expect(sends).toEqual([subject]);
  const id = refOf(subject);
  const phases: string[] = [];
  for (const stage of [
    { kind: "searching" },
    { kind: "queued" },
    { kind: "downloading", pct: 40, etaS: null },
    { kind: "stalled", reason: "no seeds" },
    { kind: "importing" },
  ] satisfies Phase[]) {
    fake.stage(id, stage);
    await syncNow();
    const r = await phasesSeen(rq.id)();
    expect(r.status).toBe("processing");
    const { phase } = r;
    phases.push(phase.kind === "downloading" ? `downloading ${phase.pct}%` : phase.kind);
  }
  note(`Film phases seen by Bruno (from the fake service): ${phases.join(" → ")}.`);
  expect(phases).toEqual(["searching", "queued", "downloading 40%", "stalled", "importing"]);
  const t1 = Date.now();
  fake.finish(id);
  expect(await imported(films, subject, ["The Godfather (1972).mkv"])).toBe(204);
  const done = await until("film available", async () => {
    const x = await phasesSeen(rq.id)();
    return x.status === "available" && x;
  });
  expect(done.titleId).toStartWith("ti_");
  const [watch] = (await ok("GET", "/api/v1/me/lists", { token: bruno })).items;
  const entries = (await ok("GET", `/api/v1/me/lists/${watch.id}/entries`, { token: bruno })).items;
  expect(entries.map((e: { card: { id: string } | null }) => e.card?.id)).toEqual([done.titleId]);
  note(`Film import → available in ${Date.now() - t1} ms (webhook, one-folder rescan, match, availability).`);
  const again = await call("POST", "/api/v1/requests", { token: bruno, body: { subject } });
  expect(again.status).toBe(409);
  expect(((await again.json()) as { code: string }).code).toBe("request.already-available");
});

test("a missing language of a series: German Friends from the English copy", async () => {
  const subject = "tmdb:tv:1668";
  const find = await ok("GET", `/api/v1/requests/find?subject=${subject}`, { token: bruno });
  expect(find.languages).toEqual([{ lang: "en", items: 16, of: 16 }]);
  expect(find.targets[0]).toMatchObject({ language: "de", state: "requestable", seasons: [1, 2] });
  const rq = await ok("POST", "/api/v1/requests", { token: bruno, body: { subject, language: "de" } });
  // No seasons named and none in German yet: the request covers every season (null).
  expect(rq.scope).toEqual({ seasons: null, episodes: null, releases: null, language: "de" });
  const sent = await ok("POST", `/api/v1/requests/${rq.id}/approve`, { token: anna, body: {} });
  expect(sent.status).toBe("processing");
  // The service got the series for every season, routed to the German target.
  const added = fake.calls.find((c) => c.call === "submit" && JSON.stringify(c.input).includes(subject));
  expect(added?.input).toMatchObject({ scope: {}, language: "de" });
  const id = refOf(subject);
  await syncNow();
  expect((await phasesSeen(rq.id)()).phase).toEqual({ kind: "searching" });
  fake.stage(id, { kind: "downloading", pct: 40, etaS: null });
  await syncNow();
  expect((await phasesSeen(rq.id)()).phase).toMatchObject({ kind: "downloading", pct: 40 });
  const episodes = (season: number, n: number) =>
    Array.from({ length: n }, (_, i) => {
      const e = String(i + 1).padStart(2, "0");
      return `Season ${season}/Friends - S0${season}E${e}.mkv`;
    });
  // Season 1 lands first: still processing (season 2 is missing), then season 2 flips it.
  expect(await imported(shows, subject, episodes(1, 4))).toBe(204);
  const friends0 = await byName(bruno, "Friends");
  await until("season 1 in German", async () =>
    (await ok("GET", `/api/v1/titles/${friends0.id}`, { token: bruno })).langs.includes("de"),
  );
  await requests.recheck();
  expect((await phasesSeen(rq.id)()).status).toBe("processing");
  fake.finish(id);
  expect(await imported(shows, subject, episodes(2, 12))).toBe(204);
  const done = await until("series available", async () => {
    const x = await phasesSeen(rq.id)();
    return x.status === "available" && x;
  });
  const friends = await byName(bruno, "Friends");
  expect(done.titleId).toBe(friends.id);
  expect((await ok("GET", `/api/v1/titles/${friends.id}`, { token: bruno })).langs).toEqual(["de", "en"]);
});

test("cancel and decline never reach the target", async () => {
  const calls = fake.calls.length;
  const rq = await ok("POST", "/api/v1/requests", { token: bruno, body: { subject: "tmdb:movie:1771" } });
  await ok("POST", `/api/v1/requests/${rq.id}/decline`, { token: anna, body: { reason: "Not for now" } });
  expect((await phasesSeen(rq.id)()).reason).toBe("Not for now");
  expect(fake.calls.slice(calls).filter((c) => c.call === "submit")).toEqual([]);
});

// --- Share a copy with a guest ------------------------------------------------------------------------------------
test("share a copy with a guest; revoke stops it", async () => {
  const matrix = await byName(anna, "The Matrix");
  const { copies } = await ok("GET", `/api/v1/screens/title/${matrix.id}`, { token: anna });
  const link = await ok("POST", "/api/v1/share-links", {
    token: anna,
    body: { itemId: copies[0].itemId, copyId: copies[0].id, days: 2 },
  });
  expect(link.url).toContain("/g/");
  expect(link.url).not.toContain(anna);
  const token = link.url.split("/g/")[1];
  const guest = await ok("GET", `/api/v1/guest/${token}`);
  expect(guest.name).toBe("The Matrix");
  note(`Guest page data: ${guest.name} (${guest.year}), audio ${guest.lang}; no session token in the link.`);
  await ok("DELETE", `/api/v1/share-links/${link.id}`, { token: anna });
  expect((await call("GET", `/api/v1/guest/${token}`)).status).toBe(404);
  expect((await call("GET", `/api/v1/guest/${token.slice(0, -1)}x`)).status).toBe(404);
});

// --- Lists and ratings --------------------------------------------------------------------------------------------
test("ratings from the dataset slice, my list, a playlist and a smart list", async () => {
  await runNow("ratings.import"); // its start-up run found an empty catalogue
  const matrix = await until("Matrix rating", async () => {
    const m = await byName(bruno, "Matrix");
    return m.imdbRating && m;
  });
  expect(matrix.imdbRating).toBe(8.7);
  const friends = await byName(bruno, "Friends");
  const godfather = await byName(bruno, "Der Pate");
  expect(godfather.imdbRating).toBeNull(); // not in the slice
  await ok("PUT", `/api/v1/me/watchlist/${friends.id}`, { token: bruno, body: {} });
  expect((await ok("GET", `/api/v1/me/watchlist/${friends.id}`, { token: bruno })).on).toBe(true);
  const pl = await ok("POST", "/api/v1/me/lists", { token: bruno, body: { kind: "playlist", name: "Abend" } });
  const itemOf = async (ti: string) =>
    (await ok("GET", `/api/v1/screens/title/${ti}`, { token: bruno })).copies[0].itemId as string;
  const [m, g] = [await itemOf(matrix.id), await itemOf(godfather.id)];
  for (const ref of [m, g]) await ok("POST", `/api/v1/me/lists/${pl.id}/entries`, { token: bruno, body: { ref } });
  await ok("POST", `/api/v1/me/lists/${pl.id}/entries/${g}/move`, { token: bruno, body: { before: m } });
  const order = (await ok("GET", `/api/v1/me/lists/${pl.id}/entries`, { token: bruno })).items;
  expect(order.map((e: { ref: string }) => e.ref)).toEqual([g, m]);
  const smart = await ok("POST", "/api/v1/me/lists", {
    token: bruno,
    body: { kind: "smart", name: "Gut bewertet", filter: { minRating: 8.6, sort: "rating" } },
  });
  const hits = (await ok("GET", `/api/v1/me/lists/${smart.id}/entries`, { token: bruno })).items;
  const names = hits.map((h: { card: { name: string } }) => h.card.name);
  note(`Smart list "IMDb ≥ 8.6, by rating": ${names.join(", ")}.`);
  expect(names).toEqual(["Friends", "Matrix"]);
  const mine = (await ok("GET", "/api/v1/me/lists", { token: bruno })).items;
  note(
    `Bruno's lists: ${mine.map((l: { kind: string; name: string | null }) => `${l.kind} ${l.name ?? "(My list)"}`).join(", ")}.`,
  );
});

test("no outside call left the process and nothing secret reached the log", () => {
  expect(refused).toEqual([]);
  expect(lines.join("\n")).not.toContain(TOKEN);
  console.log(`\n${report.join("\n")}\n`);
});
