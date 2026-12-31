import { afterAll, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, problemResponse } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createEvents, event } from "@catodi/kernel/events";
import { outputDir, PROTOCOL } from "@catodi/transcode";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import postgres from "postgres";
import { BACKGROUND, createJobs, job, jobState } from "../index.ts";
import {
  createWorkers,
  JOIN_TOKEN_FILE,
  jobCapture,
  KINDS,
  mountWorkerRoutes,
  worker,
  workerEnrolment,
  workerSelftest,
  workerToken,
} from "./index.ts";

const URL = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `core_workers_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const admin = postgres(URL, { max: 1, onnotice: () => {} });
await admin.unsafe(`CREATE SCHEMA "${name}"`);
const t = await openDb(
  URL,
  { event, jobState, job, workerToken, worker, workerEnrolment, jobCapture, workerSelftest },
  { searchPath: name, max: 6 },
);
const dir = mkdtempSync(join(tmpdir(), "catodi-workers-"));
const data = join(dir, "data");
const cache = join(dir, "cache");
const log = createLogger("error", () => {});
let clock = Date.parse("2026-11-24T10:00:00Z");
const now = () => clock;
const events = createEvents({ db: t, log, now });
await events.start({ timers: false });
const jobs = createJobs({ db: t, events, log, kinds: new Map(Object.entries(KINDS)), now });
const recorded: { kind: string; actor: string; subject?: string }[] = [];
const audit = {
  record: async (_tx: unknown, e: { kind: { kind: string }; actor: string; subject?: string }) => {
    recorded.push({ kind: e.kind.kind, actor: e.actor, ...(e.subject ? { subject: e.subject } : {}) });
  },
};
const workers = createWorkers({ db: t, jobs, events, log, data, cache, now, longPollMs: 300, pollMs: 50, audit });
const app = new Hono();
app.onError((err) => problemResponse(err, log));
mountWorkerRoutes(app, workers);
afterAll(async () => {
  await events.stop();
  await t.close();
  await admin.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await admin.end();
  rmSync(dir, { recursive: true, force: true });
});

const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await app.request(path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

const caps = { backend: "cpu", host: "box", ffmpeg: "ffmpeg version 7.0.2", kinds: ["probe"], units: 1 };
const register = async (token: string, workerName: string, sameHost = false, device?: string) =>
  (
    await call(
      "POST",
      "/api/v1/workers",
      {
        version: "0.1.0",
        protocol: PROTOCOL,
        name: workerName,
        capabilities: device ? { ...caps, device } : caps,
        sameHost,
      },
      token,
    )
  ).body.workerId as string;

/** A device-code enrolment approved by an admin: the worker's own token. */
async function enrolled(workerName: string) {
  const start = await call("POST", "/api/v1/workers/enrolments", { name: workerName });
  expect(start.status).toBe(201);
  expect(start.body.userCode).toMatch(/^\d{4} \d{4}$/);
  expect(await call("POST", "/api/v1/workers/enrolments/token", { deviceCode: start.body.deviceCode })).toEqual({
    status: 202,
    body: { pending: true },
  });
  await workers.approve(start.body.userCode.replace(" ", ""), "us_admin");
  const done = await call("POST", "/api/v1/workers/enrolments/token", { deviceCode: start.body.deviceCode });
  expect(done.status).toBe(200);
  expect(done.body.token).toMatch(/^ctk_w_/);
  // Shown once: the enrolment is gone.
  expect((await call("POST", "/api/v1/workers/enrolments/token", { deviceCode: start.body.deviceCode })).status).toBe(
    404,
  );
  return done.body.token as string;
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as { def: { code: string } }).def.code;
  }
  return "no error";
};

const probe = (path = "/media/a.mkv") => jobs.enqueue("transcode.probe", { kind: "probe", source: { path } });
const at = (wk: string, jb: string, a: number) => `/api/v1/workers/${wk}/jobs/${jb}/attempts/${a}`;

test("device-code enrolment issues a ctk_w_ token that registers; the wrong protocol is refused", async () => {
  const token = await enrolled("mac-mini");
  expect(await register(token, "mac-mini")).toMatch(/^wk_/);
  const bad = await call(
    "POST",
    "/api/v1/workers",
    { version: "9", protocol: 99, name: "x", capabilities: caps },
    token,
  );
  expect(bad).toMatchObject({
    status: 409,
    body: { code: "worker.protocol-mismatch", params: { server: PROTOCOL, worker: 99 } },
  });
  expect(
    (await call("POST", "/api/v1/workers", { version: "1", protocol: 1, name: "x", capabilities: caps })).status,
  ).toBe(401);
  expect(await code(workers.approve("0000 0000", "us_admin"))).toBe("worker.enrolment-not-found");
  expect(recorded).toContainEqual({ kind: "worker.approved", actor: "us_admin" });
});

test("revoking a worker drops its token; the same-host worker cannot be revoked", async () => {
  const token = await enrolled("old-box");
  const wk = await register(token, "old-box");
  expect((await workers.list()).workers.map((w) => w.id)).toContain(wk);
  await workers.revoke(wk, "ag_claude");
  expect(recorded).toContainEqual({ kind: "worker.revoked", actor: "ag_claude", subject: wk });
  expect((await workers.list()).workers.map((w) => w.id)).not.toContain(wk);
  expect((await call("POST", `/api/v1/workers/${wk}/claims`, { kinds: ["probe"], freeUnits: 1 }, token)).status).toBe(
    401,
  );
  expect(await code(workers.revoke(wk, "us_admin"))).toBe("worker.not-found");
  const join1 = readFileSync(await workers.ensureJoinToken(), "utf8").trim();
  expect(await code(workers.revoke(await register(join1, "next-door", true), "us_admin"))).toBe("worker.same-host");
});

test("the join token reaches the shared cache folder at every start, and a planted link there is not followed", async () => {
  const token = readFileSync(await workers.ensureJoinToken(), "utf8");
  const shared = join(cache, JOIN_TOKEN_FILE);
  expect(readFileSync(shared, "utf8")).toBe(token);
  expect(statSync(shared).mode & 0o777).toBe(0o600);
  // The worker can write the cache folder: what it leaves there is replaced, never read and never written through.
  const key = join(dir, "tokenbox.key");
  writeFileSync(key, "secret");
  rmSync(shared);
  symlinkSync(key, shared);
  await workers.ensureJoinToken();
  expect(readFileSync(shared, "utf8")).toBe(token);
  expect(readFileSync(key, "utf8")).toBe("secret");
  // A server without a usable cache folder still starts.
  const none = createWorkers({ db: t, jobs, events, log, data, cache: join(key, "cache"), now, audit });
  expect(readFileSync(await none.ensureJoinToken(), "utf8")).toBe(token);
});

test("the join token in the data volume makes a same-host worker; a device token cannot claim same host", async () => {
  const path = await workers.ensureJoinToken();
  expect(path).toBe(join(data, JOIN_TOKEN_FILE));
  const join1 = readFileSync(path, "utf8").trim();
  await workers.ensureJoinToken(); // a restart keeps the file
  expect(readFileSync(path, "utf8").trim()).toBe(join1);
  const a = await register(join1, "c1-renderD128", true, "/dev/dri/renderD128");
  const b = await register(join1, "c1-renderD129", true, "/dev/dri/renderD129");
  expect(a).not.toBe(b);
  expect(await register(join1, "c1-renderD128", true, "/dev/dri/renderD128")).toBe(a); // re-registering keeps the ID
  // A recreated container has a new hostname, so a new name: same token and render node keep the row, once the old
  // one went quiet (two long polls).
  clock += 100;
  expect(await register(join1, "c2-renderD128", true, "/dev/dri/renderD128")).not.toBe(a); // a's row is live
  clock += 2 * 300 + 1;
  expect(await register(join1, "c3-renderD128", true, "/dev/dri/renderD128")).not.toBe(a); // c2 is live now
  await t.db.delete(worker).where(sql`${worker.name} IN ('c2-renderD128', 'c3-renderD128')`);
  clock += 2 * 300 + 1;
  expect(await register(join1, "c2-renderD128", true, "/dev/dri/renderD128")).toBe(a);
  expect(await register(join1, "c2-renderD129", true, "/dev/dri/renderD129")).toBe(b);
  const names = (await t.db.select({ name: worker.name }).from(worker)).map((r) => r.name);
  expect(names.filter((n) => n.includes("-renderD"))).toEqual(
    expect.arrayContaining(["c2-renderD128", "c2-renderD129"]),
  );
  expect(names.filter((n) => n.includes("-renderD"))).toHaveLength(2);
  const remote = await register(await enrolled("rtx"), "rtx", true);
  const rows = await t.db.select({ id: worker.id, sameHost: worker.sameHost }).from(worker);
  expect(rows.find((r) => r.id === a)?.sameHost).toBe(true);
  expect(rows.find((r) => r.id === remote)?.sameHost).toBe(false);
});

test("a recreated built-in worker's old row goes once it was quiet for two long polls; an enrolled worker's stays", async () => {
  const join1 = readFileSync(await workers.ensureJoinToken(), "utf8").trim();
  const byHand = await enrolled("by-hand");
  const poll = (wk: string, token: string) =>
    call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 0, kinds: ["probe"] }, token);
  const has = async (wk: string) => (await workers.list()).workers.some((w) => w.id === wk);
  const old = await register(join1, "old-container", true, "/dev/dri/renderD140");
  const beside = await register(join1, "beside", true, "/dev/dri/renderD141");
  const manual = await register(byHand, "manual-old");
  await t.db.insert(job).values({
    ...{ id: "jb_pinned", kind: "transcode.selftest", dedupeKey: old, payload: {}, state: "queued" },
    ...{ maxAttempts: 3, runAt: new Date(clock), createdAt: new Date(clock) },
  });
  clock += 100;
  const fresh = await register(join1, "new-container", true, "/dev/dri/renderD140"); // back within seconds: a new row
  const manual2 = await register(byHand, "manual-new");
  expect(fresh).not.toBe(old);
  await poll(fresh, join1);
  expect(await has(old)).toBe(true); // may still be alive
  clock += 500;
  await poll(beside, join1);
  clock += 101;
  await poll(fresh, join1);
  await poll(manual2, byHand);
  expect(await has(old)).toBe(false);
  expect(await jobs.get("jb_pinned")).toMatchObject({ state: "cancelled" });
  expect(await has(beside)).toBe(true); // another live worker on the same token
  expect(await has(manual)).toBe(true);
});

test("two live CPU workers on one token keep two rows; a recreated one takes over the quiet row", async () => {
  const token = await enrolled("cpu-pair");
  const a = await register(token, "cpu-a");
  const b = await register(token, "cpu-b"); // no device on either: before, b took over a's row
  expect(b).not.toBe(a);
  // A long poll open for a: even a row that looks quiet is a live worker.
  clock += 2 * 300 + 1;
  const poll = call("POST", `/api/v1/workers/${a}/claims`, { freeUnits: 1, kinds: ["probe"] }, token);
  await Bun.sleep(20);
  clock += 2 * 300 + 1;
  const c = await register(token, "cpu-c"); // a is newer but polls, b is quiet: c is b recreated
  expect(c).toBe(b);
  await poll;
});

test("a claim long-polls, wakes on a new job, and answers 204 when nothing comes", async () => {
  const token = await enrolled("poller");
  const wk = await register(token, "poller");
  expect((await call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds: ["probe"] }, token)).status).toBe(
    204,
  );
  expect((await call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 0, kinds: ["probe"] }, token)).status).toBe(
    204,
  );
  const waiting = call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds: ["probe", "live"] }, token);
  await Bun.sleep(30);
  const { id } = await probe();
  await events.wake();
  const got = await waiting;
  expect(got).toMatchObject({ status: 200, body: { jobId: id, attempt: 1, kind: "probe", leaseMs: 60_000 } });
  expect(got.body.spec).toMatchObject({ kind: "probe", source: { path: "/media/a.mkv" } });
  // Another token cannot use this worker ID.
  const other = await enrolled("other");
  expect((await call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds: ["probe"] }, other)).status).toBe(
    404,
  );
  await call(
    "POST",
    `${at(wk, id, 1)}/complete`,
    { result: { container: "x", durationMs: null, sizeBytes: null, bitrate: null, streams: [] } },
    token,
  );
});

test("a killed worker's job is claimed again and the old attempt's upload and heartbeat get 409", async () => {
  const tokenA = await enrolled("a");
  const tokenB = await enrolled("b");
  const a = await register(tokenA, "a");
  const b = await register(tokenB, "b");
  const { id } = await probe("/media/killed.mkv");
  const first = await call("POST", `/api/v1/workers/${a}/claims`, { freeUnits: 1, kinds: ["probe"] }, tokenA);
  expect(first.body).toMatchObject({ jobId: id, attempt: 1 });
  const seg = (wk: string, a2: number, token: string, name = "seg_00001.m4s") =>
    app.request(`${at(wk, id, a2)}/outputs/${name}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}` },
      body: `from ${wk}`,
    });
  expect((await seg(a, 1, tokenA)).status).toBe(204);
  expect((await seg(a, 1, tokenA, "../escape")).status).toBe(404); // not a route segment
  expect((await seg(a, 1, tokenA, "Bad Name")).status).toBe(400);

  // Worker a is killed: no more heartbeats. After the 60 s lease, b claims attempt 2.
  clock += 60_001;
  const second = await call("POST", `/api/v1/workers/${b}/claims`, { freeUnits: 1, kinds: ["probe"] }, tokenB);
  expect(second.body).toMatchObject({ jobId: id, attempt: 2 });

  const stale = await seg(a, 1, tokenA);
  expect(stale.status).toBe(409);
  expect(((await stale.json()) as { code: string }).code).toBe("job.attempt-stale");
  expect((await call("POST", `${at(a, id, 1)}/heartbeat`, {}, tokenA)).status).toBe(409);
  // b may not use a's attempt number on its own worker either.
  expect((await call("POST", `${at(b, id, 1)}/heartbeat`, {}, tokenB)).status).toBe(409);
  expect(
    (await call("POST", `${at(b, id, 2)}/heartbeat`, { progress: { done: 1, total: 2 } }, tokenB)).body.cancel,
  ).toBe(false);
  expect((await seg(b, 2, tokenB)).status).toBe(204);
  expect(readFileSync(join(outputDir(cache, id, 2), "seg_00001.m4s"), "utf8")).toBe(`from ${b}`);
  expect(readFileSync(join(outputDir(cache, id, 1), "seg_00001.m4s"), "utf8")).toBe(`from ${a}`); // never mixed in
  expect(existsSync(join(cache, "escape"))).toBe(false);
});

test("a failing probe stores argv and stderr tail with planted tokens masked", async () => {
  const token = await enrolled("failing");
  const wk = await register(token, "failing");
  const { id } = await probe("/media/broken.mkv");
  await call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds: ["probe"] }, token);
  const planted = `ctk_s_${"A".repeat(43)}`;
  const capture = {
    argv: [
      "ffprobe",
      "-i",
      `http://catodi:7787/s/sig${"x".repeat(30)}/source.mkv`,
      "-headers",
      `Authorization: Bearer ${token}`,
    ],
    exitCode: 1,
    signal: null,
    stderrTail: `opening /s/abcdef123/source.mkv\nsession ${planted}\nInvalid data found when processing input\n`,
    durationMs: 42,
  };
  const r = await call(
    "POST",
    `${at(wk, id, 1)}/fail`,
    { code: "probe.unreadable", message: "Invalid data", retryable: false, capture },
    token,
  );
  expect(r.status).toBe(204);
  const [row] = await t.db.select().from(jobCapture).where(eq(jobCapture.jobId, id));
  const stored = JSON.stringify(row?.capture);
  expect(stored).not.toContain(planted);
  expect(stored).not.toContain(token);
  expect(stored).not.toContain("abcdef123");
  expect(stored).toContain("ctk_s_[redacted]");
  expect(stored).toContain("/s/…/source.mkv");
  expect(stored).toContain("Invalid data found");
  expect(row).toMatchObject({ attempt: 1, workerId: wk });
  expect((await jobs.get(id))?.state).toBe("failed");
  expect((await jobs.get(id))?.error).toBe("probe.unreadable");
});

test("a probe result is checked against the protocol before it is stored", async () => {
  const token = await enrolled("prober");
  const wk = await register(token, "prober");
  const { id } = await probe("/media/ok.mkv");
  await call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds: ["probe"] }, token);
  expect((await call("POST", `${at(wk, id, 1)}/complete`, { result: { nonsense: true } }, token)).status).toBe(400);
  const result = {
    container: "matroska,webm",
    durationMs: 2000,
    sizeBytes: 1000,
    bitrate: 4000,
    streams: [],
    chapters: [],
  };
  expect((await call("POST", `${at(wk, id, 1)}/complete`, { result }, token)).status).toBe(204);
  const [row] = await t.db.select({ state: job.state, result: job.result }).from(job).where(eq(job.id, id));
  expect(row).toEqual({ state: "done", result });
  expect((await call("POST", `${at(wk, id, 1)}/complete`, { result }, token)).status).toBe(409);
});

test("a cancelled job tells its worker at the next heartbeat", async () => {
  const token = await enrolled("cancel");
  const wk = await register(token, "cancel");
  const { id } = await probe("/media/c.mkv");
  await call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds: ["probe"] }, token);
  await jobs.cancel(id);
  expect((await call("POST", `${at(wk, id, 1)}/heartbeat`, {}, token)).body.cancel).toBe(true);
});

test("a live attempt's heartbeat goes through steer (lastSegment in, restartAt and throttle out); uploads land whole", async () => {
  const token = await enrolled("live");
  const wk = await register(token, "live");
  await call(
    "POST",
    "/api/v1/workers",
    { version: "0.1.0", protocol: PROTOCOL, name: "live", capabilities: { ...caps, kinds: ["live", "probe"] } },
    token,
  );
  const seen: unknown[] = [];
  workers.steer((s) => {
    seen.push(s);
    return { restartAt: 42, throttle: false };
  });
  const spec = {
    kind: "live",
    source: { path: "/media/l.mkv" },
    video: { copy: true },
    audio: { track: 0, copy: true },
  };
  const { id } = await jobs.enqueue("transcode.live", spec);
  await call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds: ["live"] }, token);
  const hb = (await call("POST", `${at(wk, id, 1)}/heartbeat`, { lastSegment: 7 }, token)).body;
  expect(hb).toMatchObject({ cancel: false, restartAt: 42, throttle: false });
  expect(seen).toEqual([{ jobId: id, attempt: 1, lastSegment: 7, progress: undefined }]);
  // Other kinds are not steered.
  const p = await probe("/media/s.mkv");
  await call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds: ["probe"] }, token);
  expect((await call("POST", `${at(wk, p.id, 1)}/heartbeat`, {}, token)).body.restartAt).toBeUndefined();
  const up = await app.request(`${at(wk, id, 1)}/outputs/seg_00007.m4s`, {
    method: "PUT",
    headers: { authorization: `Bearer ${token}` },
    body: "data",
  });
  expect(up.status).toBe(204);
  expect(readdirSync(outputDir(cache, id, 1))).toEqual(["seg_00007.m4s"]);
  await jobs.cancel(id);
});

test("the MCP view lists workers and waiting codes; too many waiting enrolments get 429", async () => {
  const start = await call("POST", "/api/v1/workers/enrolments", { name: "waiting" });
  const view = await workers.list();
  expect(view.enrolments.map((e) => e.userCode)).toContain(start.body.userCode);
  expect(view.workers.length).toBeGreaterThan(3);
  for (let i = 0; i < 25; i++) await call("POST", "/api/v1/workers/enrolments", { name: `spam${i}` });
  expect((await call("POST", "/api/v1/workers/enrolments", { name: "late" })).status).toBe(429);
  clock += 10 * 60_000 + 1; // they expire and are cleared
  expect((await call("POST", "/api/v1/workers/enrolments", { name: "late" })).status).toBe(201);
});

const gpu = (more: object = {}) => ({
  backend: "nvenc",
  host: "rtx",
  ffmpeg: "ffmpeg version n8.1.3",
  driver: "nvidia 615.78",
  kinds: ["live", "prepare", "trickplay", "subtitles", "probe", "selftest"],
  units: 4,
  encode: ["h264", "hevc", "av1"],
  ...more,
});
const registerWith = async (token: string, name: string, capabilities: object, version = "0.1.0") =>
  (await call("POST", "/api/v1/workers", { version, protocol: PROTOCOL, name, capabilities }, token)).body
    .workerId as string;
/** Claims like a worker: it lists every job it got so far as still running (`holding`). */
const holding = new Map<string, string[]>();
const claim = async (wk: string, token: string, kinds: string[]) => {
  const mine = holding.get(wk) ?? [];
  const res = await call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds, holding: mine }, token);
  if (res.status === 200) holding.set(wk, [...mine, res.body.jobId]);
  return res;
};

test("a new worker gets its own self-test; the result is kept and decides tonemap, never what the worker sent", async () => {
  const token = await enrolled("rtx");
  const other = await enrolled("rtx-other");
  const wk = await registerWith(token, "rtx", gpu({ tonemap: ["hdr10", "hlg", "dv"] }));
  const wk2 = await registerWith(other, "rtx-other", gpu());
  // Each worker's self-test is pinned to it: the other worker takes its own, never this one.
  const mine = await claim(wk, token, ["selftest"]);
  expect(mine.body).toMatchObject({ kind: "selftest", spec: { kind: "selftest" } });
  expect(mine.body.spec.cases).toHaveLength(14);
  const theirs = await claim(wk2, other, ["selftest"]);
  expect(theirs.body.jobId).not.toBe(mine.body.jobId);
  expect((await claim(wk2, other, ["selftest"])).status).toBe(204);
  expect((await workers.list()).workers.find((w) => w.id === wk)?.capabilities).not.toHaveProperty("tonemap");

  const result = {
    backend: "nvenc",
    ffmpeg: "ffmpeg version n8.1.3",
    cases: [
      { id: "hdr10-4k", outcome: "pass", ssim: 0.91, speed: 1.4, durationMs: 5600 },
      { id: "hlg", outcome: "fail", code: "selftest.ssim", durationMs: 3000 },
      { id: "dv-5", outcome: "skipped", code: "selftest.needs-source", durationMs: 0 },
    ],
  };
  expect((await call("POST", `${at(wk, mine.body.jobId, 1)}/complete`, { result: { cases: 3 } }, token)).status).toBe(
    400,
  );
  expect((await call("POST", `${at(wk, mine.body.jobId, 1)}/complete`, { result }, token)).status).toBe(204);
  expect((await workers.list()).workers.find((w) => w.id === wk)?.capabilities).toMatchObject({ tonemap: ["hdr10"] });
  expect((await workers.selftests()).find((r) => r.workerId === wk)).toMatchObject({ name: "rtx", result });

  // Same version, ffmpeg and driver: no new self-test, tonemap kept. A new driver or worker version: a new one.
  await registerWith(token, "rtx", gpu({ tonemap: ["dv"] }));
  expect((await claim(wk, token, ["selftest"])).status).toBe(204);
  expect((await workers.list()).workers.find((w) => w.id === wk)?.capabilities).toMatchObject({ tonemap: ["hdr10"] });
  await registerWith(token, "rtx", gpu({ driver: "nvidia 620.1" }));
  const again = await claim(wk, token, ["selftest"]);
  expect(again.body).toMatchObject({ kind: "selftest" });
  expect((await call("POST", `${at(wk, again.body.jobId, 1)}/complete`, { result }, token)).status).toBe(204);
  await registerWith(token, "rtx", gpu({ driver: "nvidia 620.1" }), "0.2.0");
  expect((await claim(wk, token, ["selftest"])).body).toMatchObject({ kind: "selftest" });
});

test("NVENC's session cap: no more live or prepare jobs than the probe opened, other kinds still come", async () => {
  const token = await enrolled("capped");
  const wk = await registerWith(token, "capped", gpu({ kinds: ["live", "probe"], sessionCap: 1 }));
  const spec = {
    kind: "live",
    source: { path: "/media/a.mkv" },
    video: { codec: "h264", width: 1280, height: 720, bitrateKbps: 3000 },
    audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 },
  };
  await jobs.enqueue("transcode.live", spec);
  await jobs.enqueue("transcode.live", spec);
  const first = await claim(wk, token, ["live"]);
  expect(first.body).toMatchObject({ kind: "live", leaseMs: 10_000 });
  const one = { id: first.body.jobId as string };
  expect((await claim(wk, token, ["live"])).status).toBe(204);
  await probe("/media/capped.mkv");
  expect((await claim(wk, token, ["live", "probe"])).body).toMatchObject({ kind: "probe" });
  await call("POST", `${at(wk, one.id, 1)}/complete`, {}, token);
  const second = await claim(wk, token, ["live"]);
  expect(second.body).toMatchObject({ kind: "live" });
  await jobs.cancel(second.body.jobId);
});

test("PLAY-15: a CPU worker claims no 4K live job nor a codec it cannot encode; the GPU worker takes them", async () => {
  const cpuToken = await enrolled("cpu-box");
  const gpuToken = await enrolled("gpu-box");
  const cpuWk = await registerWith(cpuToken, "cpu-box", { ...caps, kinds: ["live", "prepare"], encode: ["h264"] });
  const gpuWk = await registerWith(gpuToken, "gpu-box", gpu({ kinds: ["live", "prepare"], encode: ["h264", "hevc"] }));
  const enc = (codec: string, width: number, height: number) => ({ codec, width, height, bitrateKbps: 20000 });
  const live = (video: object) => ({
    kind: "live",
    source: { path: "/media/uhd.mkv" },
    video,
    audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 },
  });
  const uhd = await jobs.enqueue("transcode.live", live(enc("h264", 3840, 2160)));
  const hevc = await jobs.enqueue("transcode.live", live(enc("hevc", 1920, 1080)));
  expect((await claim(cpuWk, cpuToken, ["live"])).status).toBe(204);
  // A prepare has no deadline: the CPU worker may encode it at 4K, in a codec it has.
  const slow = await jobs.enqueue("transcode.prepare", {
    ...live(enc("h264", 3840, 2160)),
    kind: "prepare",
    audio: [{ track: 0, codec: "aac", channels: 2, bitrateKbps: 128 }],
    container: "mp4",
  });
  expect((await claim(cpuWk, cpuToken, ["live", "prepare"])).body).toMatchObject({ jobId: slow.id });
  const hd = await jobs.enqueue("transcode.live", live(enc("h264", 1920, 1080)));
  const copy = await jobs.enqueue("transcode.live", live({ copy: true }));
  expect((await claim(cpuWk, cpuToken, ["live"])).body).toMatchObject({ jobId: hd.id });
  expect((await claim(cpuWk, cpuToken, ["live"])).body).toMatchObject({ jobId: copy.id });
  expect((await claim(cpuWk, cpuToken, ["live"])).status).toBe(204);
  expect((await claim(gpuWk, gpuToken, ["live"])).body).toMatchObject({ jobId: uhd.id });
  expect((await claim(gpuWk, gpuToken, ["live"])).body).toMatchObject({ jobId: hevc.id });
  for (const j of [uhd, hevc, slow, hd, copy]) await jobs.cancel(j.id);
});

test("PLAY-9: a live job that keeps HDR goes only to a worker whose probe encoded HEVC Main 10", async () => {
  const oldToken = await enrolled("sdr-box");
  const hdrToken = await enrolled("hdr-box");
  const sdrWk = await registerWith(oldToken, "sdr-box", gpu({ kinds: ["live"], encode: ["h264", "hevc"] }));
  const hdrWk = await registerWith(
    hdrToken,
    "hdr-box",
    gpu({ kinds: ["live"], encode: ["h264", "hevc"], encodeHdr: ["hevc"] }),
  );
  const live = (video: object) => ({
    kind: "live",
    source: { path: "/media/hdr.mkv" },
    video: { width: 1920, height: 1080, bitrateKbps: 6000, ...video },
    audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 },
  });
  const kept = await jobs.enqueue("transcode.live", live({ codec: "hevc", hdr: "hdr10" }));
  const sdr = await jobs.enqueue("transcode.live", live({ codec: "hevc", tonemap: true }));
  expect((await claim(sdrWk, oldToken, ["live"])).body).toMatchObject({ jobId: sdr.id });
  expect((await claim(sdrWk, oldToken, ["live"])).status).toBe(204);
  expect((await claim(hdrWk, hdrToken, ["live"])).body).toMatchObject({ jobId: kept.id });
  for (const j of [kept, sdr]) await jobs.cancel(j.id);
});

test("a live tone map goes only to a worker that proved that HDR kind; one without a proven list still gets it", async () => {
  // The self-test decides `tonemap`, so it is written as its result leaves it.
  const box = async (name: string, tonemap?: string[]) => {
    const token = await enrolled(name);
    const wk = await registerWith(token, name, gpu({ kinds: ["live", "prepare"] }));
    if (tonemap)
      await t.db
        .update(worker)
        .set({ capabilities: { ...gpu({ kinds: ["live", "prepare"] }), tonemap } })
        .where(eq(worker.id, wk));
    return { wk, token };
  };
  const intel = await box("tone-pq", ["hdr10"]);
  const all = await box("tone-all", ["hdr10", "hlg", "dv"]);
  const fresh = await box("tone-unproven");
  const job = (sourceVideo: object, kind = "live") => ({
    kind,
    source: { path: "/media/tone.mkv" },
    sourceVideo: { codec: "hevc", bitDepth: 10, ...sourceVideo },
    video: { codec: "h264", width: 1920, height: 1080, bitrateKbps: 6000, tonemap: true },
    audio: kind === "live" ? { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 } : [],
    ...(kind === "live" ? {} : { container: "mp4" }),
  });
  const ask = (w: { wk: string; token: string }) => claim(w.wk, w.token, ["live"]);
  for (const sv of [{ hdr: "hlg" }, { hdr: "dv", dvProfile: 5 }, { hdr: "dv", dvProfile: 8, dvCompat: 4 }]) {
    for (const w of [all, fresh]) {
      const { id } = await jobs.enqueue("transcode.live", job(sv));
      expect((await ask(intel)).status).toBe(204);
      expect((await ask(w)).body).toMatchObject({ jobId: id });
      await jobs.cancel(id);
    }
  }
  for (const sv of [{ hdr: "hdr10" }, { hdr: "dv", dvProfile: 8, dvCompat: 1 }, { hdr: "dv", dvCompat: 2 }, {}]) {
    const { id } = await jobs.enqueue("transcode.live", job(sv));
    expect((await ask(intel)).body).toMatchObject({ jobId: id });
    await jobs.cancel(id);
  }
});

test("PLAY-15 after a restart: a worker back with a fast probe (h264) gets its lost HEVC live job back at once", async () => {
  const token = await enrolled("restarted");
  const wk = await registerWith(token, "restarted", gpu({ kinds: ["live"], encode: ["h264", "hevc"] }));
  const { id } = await jobs.enqueue("transcode.live", {
    kind: "live",
    source: { path: "/media/uhd-hevc.mkv" },
    video: { codec: "hevc", width: 3840, height: 2160, bitrateKbps: 20000 },
    audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 },
  });
  const ask = () => call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds: ["live"], holding: [] }, token);
  expect((await ask()).body).toMatchObject({ jobId: id, attempt: 1 });
  // Restarted: the fast probe proved h264 only, one unit (workers/transcode detectFast); the same worker id.
  expect(await registerWith(token, "restarted", gpu({ kinds: ["live"], encode: ["h264"], units: 1 }))).toBe(wk);
  expect((await ask()).body).toMatchObject({ jobId: id, attempt: 2 });
  await jobs.cancel(id);
});

test("a live job whose claim answer the worker gave up on comes back at its next claim, cap or not", async () => {
  const token = await enrolled("dropped");
  const wk = await registerWith(token, "dropped", gpu({ kinds: ["live"], sessionCap: 1 }));
  const { id } = await jobs.enqueue("transcode.live", {
    kind: "live",
    source: { path: "/media/d.mkv" },
    video: { copy: true },
    audio: { track: 0, copy: true },
  });
  const ask = () => call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds: ["live"], holding: [] }, token);
  // The worker aborted this long poll (a slot freed up) the instant the server claimed: the answer is lost.
  expect((await ask()).body).toMatchObject({ jobId: id, attempt: 1 });
  // Its next claim, sent at once, gets the job back instead of a playback stalled for the 10 s lease.
  expect((await ask()).body).toMatchObject({ jobId: id, attempt: 2 });
  await jobs.cancel(id);
});

test("while someone plays, no background job is claimed; a hurried one and other work still are", async () => {
  const token = await enrolled("quiet");
  const wk = await registerWith(token, "quiet", gpu({ kinds: ["trickplay", "probe"] }));
  const tp = (path: string, priority?: number) =>
    jobs.enqueue("transcode.trickplay", { kind: "trickplay", source: { path } }, { dedupeKey: path, priority });
  let playing = true;
  workers.busy(async () => playing);
  const back = await tp("/media/backfill.mkv", BACKGROUND + 5);
  const hurried = await tp("/media/played.mkv", BACKGROUND + 5);
  expect((await claim(wk, token, ["trickplay"])).status).toBe(204);
  // A new file's sprites (its tier, not background) and a probe come as usual.
  const fresh = await tp("/media/new.mkv", 3);
  expect((await claim(wk, token, ["trickplay"])).body).toMatchObject({ jobId: fresh.id });
  // Play hurries a background job: it ranks at most 1, so it comes too.
  expect(await jobs.hurry(["/media/played.mkv"])).toBe(1);
  expect((await claim(wk, token, ["trickplay"])).body).toMatchObject({ jobId: hurried.id });
  expect((await claim(wk, token, ["trickplay"])).status).toBe(204);
  // Nobody plays any more: the backfill goes on.
  playing = false;
  expect((await claim(wk, token, ["trickplay"])).body).toMatchObject({ jobId: back.id });
  workers.busy(async () => false);
  for (const id of [back.id, hurried.id, fresh.id]) await jobs.cancel(id);
});

test("a live heartbeat stores its capture and asks the steer function; a trickplay result is checked", async () => {
  const token = await enrolled("steered");
  const wk = await registerWith(token, "steered", gpu({ kinds: ["live", "trickplay"] }));
  const seen: unknown[] = [];
  workers.steer(async (b) => {
    seen.push(b);
    return { throttle: true, restartAt: 42, capture: true };
  });
  const { id } = await jobs.enqueue("transcode.live", {
    kind: "live",
    source: { path: "/media/s.mkv" },
    video: { copy: true },
    audio: { track: 0, copy: true },
  });
  await claim(wk, token, ["live"]);
  const capture = {
    argv: ["ffmpeg", "-i", "/s/tok123/x"],
    exitCode: null,
    signal: null,
    stderrTail: "frame=1",
    durationMs: 9,
  };
  const beat = await call("POST", `${at(wk, id, 1)}/heartbeat`, { lastSegment: 7, capture }, token);
  expect(beat.body).toMatchObject({ cancel: false, throttle: true, restartAt: 42, capture: true });
  expect(seen).toEqual([{ jobId: id, attempt: 1, lastSegment: 7, captured: true }]);
  const [row] = await t.db.select().from(jobCapture).where(eq(jobCapture.jobId, id));
  expect(JSON.stringify(row?.capture)).toContain("/s/…/x");
  // PLAY-5: a cancelled attempt still stores its capture and asks steer, which may ask for one; cancel wins.
  await jobs.cancel(id);
  const late = await call("POST", `${at(wk, id, 1)}/heartbeat`, { capture: { ...capture, stderrTail: "late" } }, token);
  expect(late.body).toMatchObject({ cancel: true, capture: true });
  expect(seen.at(-1)).toEqual({ jobId: id, attempt: 1, captured: true });
  const [after] = await t.db.select().from(jobCapture).where(eq(jobCapture.jobId, id));
  expect(JSON.stringify(after?.capture)).toContain("late");

  const tp = await jobs.enqueue("transcode.trickplay", { kind: "trickplay", source: { path: "/media/s.mkv" } });
  await claim(wk, token, ["trickplay"]);
  expect((await call("POST", `${at(wk, tp.id, 1)}/complete`, { result: { sprites: 1 } }, token)).status).toBe(400);
  const result = { intervalMs: 10_000, width: 320, height: 180, cols: 10, rows: 10, frames: 12, sprites: 1 };
  expect((await call("POST", `${at(wk, tp.id, 1)}/complete`, { result }, token)).status).toBe(204);
  workers.steer(async () => ({}));
});

test("a worker not seen for 5 minutes is stale, and hidden after a day", async () => {
  const wk = await register(await enrolled("gone-box"), "gone-box");
  const seen = async () => (await workers.list()).workers.find((w) => w.id === wk);
  expect(await seen()).toMatchObject({ stale: false });
  clock += 6 * 60_000;
  expect(await seen()).toMatchObject({ stale: true });
  clock += 24 * 3600_000;
  expect(await seen()).toBeUndefined();
});

test("a long poll the worker gave up on claims nothing more: the job stays queued, its retry budget whole", async () => {
  const token = await enrolled("gave-up");
  const wk = await registerWith(token, "gave-up", gpu({ kinds: ["keyframes"] }));
  const { id } = await jobs.enqueue(
    "transcode.keyframes",
    { kind: "keyframes", source: { path: "/media/g.mkv" } },
    { runAt: new Date(clock + 60_000) },
  );
  const ctrl = new AbortController();
  const waiting = app.request(`/api/v1/workers/${wk}/claims`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ freeUnits: 1, kinds: ["keyframes"], holding: [] }),
    signal: ctrl.signal,
  });
  await Bun.sleep(30);
  // The job comes due in the instant the worker aborts (a slot freed up: it asks again with other kinds).
  clock += 120_000;
  ctrl.abort();
  await Promise.resolve(waiting).catch(() => {});
  await Bun.sleep(100);
  expect(await jobs.get(id)).toMatchObject({ state: "queued", attempt: 0 });
  await jobs.cancel(id);
});

/**
 * Waits until poll `n` (sent with `parallel: { keyframes: n }`) reached the server: the claim route records a poll's
 * parallelism the moment it takes over from the poll before. A fixed sleep here failed under load (28 Nov): a poll
 * still on its way was not there yet when the claim it should end returned.
 */
const reached = async (
  ws: { list: () => Promise<{ workers: { id: string; parallel?: Record<string, number> }[] }> },
  wk: string,
  n: number,
) => {
  for (let i = 0; (await ws.list()).workers.find((w) => w.id === wk)?.parallel?.keyframes !== n; i++) {
    if (i > 2000) throw new Error(`poll ${n} never reached the server`);
    await Bun.sleep(2);
  }
};
/** Waits until the gated claim took the job (no silent give-up after a fixed number of tries). */
const claimed = async (id: string) => {
  for (let i = 0; (await jobs.get(id))?.state !== "running"; i++) {
    if (i > 2000) throw new Error(`job ${id} never claimed`);
    await Bun.sleep(5);
  }
};
/** What a slow network or a busy machine does to a poll: it reaches the server late. */
const LATE_MS = 60;

test.skipIf(!process.env.CATODI_LOCAL_CHECK)(
  "a new poll ends the one before it, which hands it what it claimed meanwhile: the same attempt, no job.lost [local]",
  async () => {
    let gate: Promise<void> | undefined;
    let open = () => {};
    const slow = {
      ...jobs,
      claim: async (o: Parameters<typeof jobs.claim>[0]) => {
        const c = await jobs.claim(o);
        if (c && gate) await gate;
        return c;
      },
    };
    const ws = createWorkers({ db: t, jobs: slow, events, log, data, cache, now, longPollMs: 300, pollMs: 50, audit });
    const a2 = new Hono();
    a2.onError((err) => problemResponse(err, log));
    mountWorkerRoutes(a2, ws);
    const token = await enrolled("one-poll");
    const wk = await registerWith(token, "one-poll", gpu({ kinds: ["keyframes"] }));
    const poll = async (n: number, lateMs = 0) => {
      await Bun.sleep(lateMs);
      return a2.request(`/api/v1/workers/${wk}/claims`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ freeUnits: 1, kinds: ["keyframes"], holding: [], parallel: { keyframes: n } }),
      });
    };
    const { id } = await jobs.enqueue("transcode.keyframes", { kind: "keyframes", source: { path: "/media/o.mkv" } });
    await t.db.update(job).set({ maxAttempts: 1 }).where(eq(job.id, id));
    gate = new Promise((r) => (open = r));
    // The first poll claims the job (its last attempt), and its answer is still on the way when the worker asks again
    // (it gave up on that poll; the server has not seen the abort).
    const first = poll(1);
    await claimed(id);
    gate = undefined;
    const second = poll(2, LATE_MS);
    await reached(ws, wk, 2);
    open();
    expect((await first).status).toBe(204);
    const got = await second;
    expect(got.status).toBe(200);
    // Staging (27 Nov) logged every such job as attempt 2: now the next poll gets the same attempt, budget untouched.
    expect(await got.json()).toMatchObject({ jobId: id, attempt: 1 });
    expect(await jobs.get(id)).toMatchObject({ state: "running", attempt: 1, maxAttempts: 1 });
    await jobs.cancel(id);
  },
);

test.skipIf(!process.env.CATODI_LOCAL_CHECK)(
  "a claim made after the worker gave up on the poll: handed to its next poll, or released without one [local]",
  async () => {
    let gate: Promise<void> | undefined;
    const slow = {
      ...jobs,
      claim: async (o: Parameters<typeof jobs.claim>[0]) => {
        const c = await jobs.claim(o);
        if (c && gate) await gate;
        return c;
      },
    };
    const lines: { msg: string; reason?: string }[] = [];
    const seen = Object.assign(
      (_level: string, msg: string, f?: Record<string, unknown>) =>
        void lines.push({ msg, reason: f?.reason as string | undefined }),
      { level: "info" as const },
    );
    const ws = createWorkers({
      db: t,
      jobs: slow,
      events,
      log: seen,
      data,
      cache,
      now,
      longPollMs: 300,
      pollMs: 50,
      audit,
    });
    const a2 = new Hono();
    a2.onError((err) => problemResponse(err, log));
    mountWorkerRoutes(a2, ws);
    const token = await enrolled("gave-up-claim");
    const wk = await registerWith(token, "gave-up-claim", gpu({ kinds: ["keyframes", "trickplay"] }));
    let polls = 0;
    const poll = async (kinds: string[], signal?: AbortSignal, lateMs = 0) => {
      await Bun.sleep(lateMs);
      return a2.request(`/api/v1/workers/${wk}/claims`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ freeUnits: 1, kinds, holding: [], parallel: { keyframes: ++polls } }),
        signal,
      });
    };
    const aborted = async (kinds: string[]) => {
      const { id } = await jobs.enqueue("transcode.keyframes", {
        kind: "keyframes",
        source: { path: `/media/${kinds}.mkv` },
      });
      let open = () => {};
      gate = new Promise((r) => (open = r));
      const ctrl = new AbortController();
      const first = Promise.resolve(poll(["keyframes"], ctrl.signal)).catch(() => null);
      await claimed(id);
      gate = undefined;
      // The worker gives up on the poll (a slot freed up) just as the server claimed: the answer goes nowhere.
      ctrl.abort();
      open();
      return { id, first };
    };
    // It asks again at once, for that kind among others: the same attempt.
    const { id: a, first: fa } = await aborted(["keyframes"]);
    const next = await poll(["trickplay", "keyframes"], undefined, LATE_MS);
    await fa;
    expect(await next.json()).toMatchObject({ jobId: a, attempt: 1 });
    expect(lines.map((l) => l.msg)).toContain("worker claim handed to the next poll");
    await jobs.cancel(a);
    // It asks again for other kinds only: back to the queue, free.
    const { id: b, first: fb } = await aborted(["trickplay"]);
    expect((await poll(["trickplay"], undefined, LATE_MS)).status).toBe(204);
    await fb;
    expect(await jobs.get(b)).toMatchObject({ state: "queued", attempt: 1, maxAttempts: 4 });
    expect(lines.some((l) => l.reason === "the next poll asks for other kinds")).toBe(true);
    await jobs.cancel(b);
    // No next poll within the hand-over time: back to the queue.
    const { id: c, first: fc } = await aborted(["none"]);
    await fc;
    expect(await jobs.get(c)).toMatchObject({ state: "queued", attempt: 1, maxAttempts: 4 });
    expect(lines.some((l) => l.reason === "no next poll")).toBe(true);
    await jobs.cancel(c);
  },
);

test.skipIf(!process.env.CATODI_LOCAL_CHECK)(
  "a hand-off to a poll given up on too goes on to the poll after it: still the same attempt [local]",
  async () => {
    let gate: Promise<void> | undefined;
    const slow = {
      ...jobs,
      claim: async (o: Parameters<typeof jobs.claim>[0]) => {
        const c = await jobs.claim(o);
        if (c && gate) await gate;
        return c;
      },
    };
    const ws = createWorkers({ db: t, jobs: slow, events, log, data, cache, now, longPollMs: 300, pollMs: 50, audit });
    const a2 = new Hono();
    a2.onError((err) => problemResponse(err, log));
    mountWorkerRoutes(a2, ws);
    const token = await enrolled("chained-hand-off");
    const wk = await registerWith(token, "chained-hand-off", gpu({ kinds: ["keyframes"] }));
    const poll = async (n: number, signal?: AbortSignal, lateMs = 0) => {
      await Bun.sleep(lateMs);
      return a2.request(`/api/v1/workers/${wk}/claims`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ freeUnits: 1, kinds: ["keyframes"], holding: [], parallel: { keyframes: n } }),
        signal,
      });
    };
    const { id } = await jobs.enqueue("transcode.keyframes", {
      kind: "keyframes",
      source: { path: "/media/chain.mkv" },
    });
    let open = () => {};
    gate = new Promise((r) => (open = r));
    const ctrl = new AbortController();
    const first = Promise.resolve(poll(1, ctrl.signal)).catch(() => null);
    await claimed(id);
    gate = undefined;
    ctrl.abort();
    // Two more polls before the first one's claim returns: the second is ended by the third while it waits.
    const second = poll(2, undefined, LATE_MS);
    await reached(ws, wk, 2);
    const third = poll(3, undefined, LATE_MS);
    await reached(ws, wk, 3);
    open();
    await first;
    expect((await second).status).toBe(204);
    const got = await third;
    expect(got.status).toBe(200);
    expect(await got.json()).toMatchObject({ jobId: id, attempt: 1 });
    expect(await jobs.get(id)).toMatchObject({ state: "running", attempt: 1 });
    await jobs.cancel(id);
  },
);

test("a claim's parallelism shows on the worker list; a claim without it keeps the last one", async () => {
  const token = await enrolled("tuned");
  const wk = await register(token, "tuned");
  const seen = async () => (await workers.list()).workers.find((w) => w.id === wk);
  expect(await seen()).not.toHaveProperty("parallel");
  const claim = (body: Record<string, unknown>) =>
    call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 0, kinds: ["trickplay"], ...body }, token);
  expect((await claim({ parallel: { trickplay: 5, fingerprint: 3 } })).status).toBe(204);
  expect((await seen())?.parallel).toEqual({ trickplay: 5, fingerprint: 3 });
  await claim({});
  expect((await seen())?.parallel).toEqual({ trickplay: 5, fingerprint: 3 });
  // Not a kind, or out of bounds: refused like any bad claim.
  expect((await claim({ parallel: { nope: 1 } })).status).toBe(400);
  expect((await claim({ parallel: { trickplay: 9999 } })).status).toBe(400);
});

test("a claim's memory share shows on the worker list, the newest one kept", async () => {
  const token = await enrolled("memory");
  const wk = await register(token, "memory");
  const seen = async () => (await workers.list()).workers.find((w) => w.id === wk);
  const claim = (body: Record<string, unknown>) =>
    call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 0, kinds: ["trickplay"], ...body }, token);
  expect(await seen()).not.toHaveProperty("memoryPct");
  expect((await claim({ memoryPct: 95 })).status).toBe(204);
  expect((await seen())?.memoryPct).toBe(95);
  await claim({ memoryPct: 41 });
  await claim({});
  expect((await seen())?.memoryPct).toBe(41);
  expect((await claim({ memoryPct: -1 })).status).toBe(400);
});

test("a disc image is repackaged next to the server only, and not while someone plays", async () => {
  await t.db.delete(job);
  const { id } = await jobs.enqueue("transcode.repack", {
    ...{ kind: "repack", source: { path: "/media/disc.iso" }, playlist: 800, durationS: 60 },
    tracks: [{ pid: 0x1011, kind: "video", lang: null, pcm: false }],
  });
  const claims = async (token: string, sameHost: boolean) => {
    const body = { version: "0.1.0", protocol: PROTOCOL, name: "discs", sameHost };
    const capabilities = { ...caps, kinds: ["repack"] };
    const wk = (await call("POST", "/api/v1/workers", { ...body, capabilities }, token)).body.workerId as string;
    return call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds: ["repack"] }, token);
  };
  const near = readFileSync(await workers.ensureJoinToken(), "utf8").trim();
  expect((await claims(await enrolled("discs"), false)).status).toBe(204);
  workers.busy(async () => true);
  expect((await claims(near, true)).status).toBe(204);
  workers.busy(async () => false);
  expect((await claims(near, true)).body).toMatchObject({ jobId: id, spec: { playlist: 800 } });
  await jobs.cancel(id);
});

test("a worker on another machine gets a URL per file of its job, open only while it holds the attempt", async () => {
  await t.db.delete(job);
  const film = join(dir, "Film.mkv");
  writeFileSync(film, "0123456789");
  writeFileSync(join(dir, "Film.de.idx"), "index");
  writeFileSync(join(dir, "Film.de.sub"), "pictures");
  const spec = {
    ...{ kind: "live", source: { path: film }, sourceVideo: { codec: "h264" }, segmentS: 6, startSegment: 0 },
    video: { codec: "h264", width: 1280, height: 720, bitrateKbps: 3000 },
    audio: { track: 0, copy: true },
    burnIn: { track: 0, image: true, source: { path: join(dir, "Film.de.idx") } },
  };
  const worker1 = async (token: string, sameHost: boolean) => {
    const capabilities = { ...caps, kinds: ["live"] };
    const body = { version: "0.1.0", protocol: PROTOCOL, name: "far", capabilities, sameHost };
    const wk = (await call("POST", "/api/v1/workers", body, token)).body.workerId as string;
    const { id } = await jobs.enqueue("transcode.live", spec);
    const got = (await call("POST", `/api/v1/workers/${wk}/claims`, { freeUnits: 1, kinds: ["live"] }, token)).body;
    expect(got.jobId).toBe(id);
    return { wk, id, spec: got.spec };
  };

  const near = await worker1(readFileSync(await workers.ensureJoinToken(), "utf8").trim(), true);
  expect([near.spec.source.url, near.spec.burnIn.source.url]).toEqual([undefined, undefined]);
  await jobs.cancel(near.id);

  const far = await worker1(await enrolled("far"), false);
  const get = async (url: string, range?: string) => {
    const r = await app.request(url, range ? { headers: { range } } : {});
    return [r.status, await r.text()];
  };
  const url = far.spec.source.url as string;
  const idx = far.spec.burnIn.source.url as string;
  expect(url).toMatch(/^\/s\/[\w-]{43}\/job\/jb_\w+\/1\/0\.mkv$/);
  expect(await get(url)).toEqual([200, "0123456789"]);
  expect(await get(url, "bytes=2-4")).toEqual([206, "234"]);
  expect(await get(idx)).toEqual([200, "index"]);
  expect(await get(idx.replace(/idx$/, "sub"))).toEqual([200, "pictures"]);
  // The signature opens its own file and attempt, nothing else.
  expect((await get(url.replace("/0.mkv", "/1.idx")))[0]).toBe(404);
  expect((await get(url.replace("/1/0.mkv", "/2/0.mkv")))[0]).toBe(404);
  expect((await get(url.replace(/^\/s\/./, "/s/")))[0]).toBe(404);
  rmSync(film);
  expect((await get(url))[0]).toBe(404);
  await workers.revoke(far.wk, "us_admin");
  expect((await get(idx))[0]).toBe(404);
});
