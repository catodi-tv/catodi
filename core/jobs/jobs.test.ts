import { afterAll, expect, test } from "bun:test";
import { createLogger, type JobDef, type Problem } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createEvents, event } from "@catodi/kernel/events";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { BACKGROUND, backoffMs, createJobs, DEFAULT_LEASE_MS, job, jobState } from "./index.ts";

// Own Postgres schema for this file (core may not import tools/testdb).
const URL = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `core_jobs_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const admin = postgres(URL, { max: 1, onnotice: () => {} });
await admin.unsafe(`CREATE SCHEMA "${name}"`);
const t = await openDb(URL, { event, jobState, job }, { searchPath: name, max: 4 });
const log = createLogger("error", () => {});
let clock = Date.parse("2026-11-24T10:00:00Z");
const now = () => clock;
const events = createEvents({ db: t, log, now });
await events.start({ timers: false });
afterAll(async () => {
  await events.stop();
  await t.close();
  await admin.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await admin.end();
});

const jobsWith = (kinds: Record<string, JobDef>) =>
  createJobs({ db: t, events, log, kinds: new Map(Object.entries(kinds)), now });

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as Problem).def.code;
  }
  return "no error";
};

test("two claimers never get the same job", async () => {
  const jobs = jobsWith({ "test.many": { concurrency: Number.POSITIVE_INFINITY } });
  const queued = await Promise.all(Array.from({ length: 30 }, (_, i) => jobs.enqueue("test.many", { i })));
  const claimer = async () => {
    const got: string[] = [];
    for (
      let c = await jobs.claim({ kinds: ["test.many"], by: "w" });
      c;
      c = await jobs.claim({ kinds: ["test.many"], by: "w" })
    )
      got.push(c.id);
    return got;
  };
  const all = (await Promise.all(Array.from({ length: 6 }, claimer))).flat();
  expect(all).toHaveLength(30);
  expect(new Set(all).size).toBe(30);
  expect(new Set(all)).toEqual(new Set(queued.map((q) => q.id)));
});

test("concurrency per kind holds across parallel claimers", async () => {
  const jobs = jobsWith({ "test.capped": { concurrency: 2 } });
  for (let i = 0; i < 5; i++) await jobs.enqueue("test.capped");
  const claims = await Promise.all(Array.from({ length: 5 }, () => jobs.claim({ kinds: ["test.capped"], by: "w" })));
  const got = claims.filter((c) => c !== null);
  expect(got).toHaveLength(2);
  await jobs.complete(got[0]?.id ?? "", 1);
  expect(await jobs.claim({ kinds: ["test.capped"], by: "w" })).not.toBeNull();
  expect(await jobs.claim({ kinds: ["test.capped"], by: "w" })).toBeNull();
});

test("an expired lease is reclaimed and the stale attempt gets 409", async () => {
  const jobs = jobsWith({ "test.lease": { leaseMs: 10_000 } });
  const { id } = await jobs.enqueue("test.lease", { file: "a" });
  const first = await jobs.claim({ kinds: ["test.lease"], by: "wk_a" });
  expect(first).toMatchObject({ id, attempt: 1, payload: { file: "a" } });
  expect(await jobs.claim({ kinds: ["test.lease"], by: "wk_b" })).toBeNull(); // held, and concurrency 1
  await jobs.heartbeat(id, 1, { done: 1, total: 4 });
  clock += 9_000;
  expect(await jobs.claim({ kinds: ["test.lease"], by: "wk_b" })).toBeNull(); // the heartbeat extended it
  clock += 10_001;
  const second = await jobs.claim({ kinds: ["test.lease"], by: "wk_b" });
  expect(second).toMatchObject({ id, attempt: 2 });
  expect(await code(jobs.heartbeat(id, 1))).toBe("job.attempt-stale");
  expect(await code(jobs.complete(id, 1))).toBe("job.attempt-stale");
  expect(await code(jobs.fail(id, 1, { code: "probe.failed", retryable: true }))).toBe("job.attempt-stale");
  await jobs.complete(id, 2, { ok: true });
  expect(await jobs.get(id)).toMatchObject({ state: "done", attempt: 2 });
  expect(await code(jobs.complete(id, 2))).toBe("job.attempt-stale");
  expect(await code(jobs.heartbeat("jb_nope", 1))).toBe("job.not-found");
});

test("a claimer never gets back what it says it still runs: a stall past the lease keeps the attempt", async () => {
  const jobs = jobsWith({ "test.hold": { leaseMs: 10_000, maxAttempts: 1, concurrency: Number.POSITIVE_INFINITY } });
  const { id } = await jobs.enqueue("test.hold");
  expect(await jobs.claim({ kinds: ["test.hold"], by: "wk_a" })).toMatchObject({ id, attempt: 1 });
  // The worker's loop stalls 20 s; its claim (sent before) names the job it runs: neither claimed nor failed again.
  clock += 20_000;
  expect(await jobs.claim({ kinds: ["test.hold"], by: "wk_a", holding: [id] })).toBeNull();
  expect(await jobs.get(id)).toMatchObject({ state: "running", attempt: 1 });
  // Back, its heartbeat renews the lease of the same attempt.
  await jobs.heartbeat(id, 1);
  clock += 9_000;
  expect(await jobs.claim({ kinds: ["test.hold"], by: "wk_b" })).toBeNull();
  // Another claimer may still take an expired lease over (on its last attempt: it fails), and so may the same
  // worker once it no longer names the job (a restarted process).
  clock += 2_000;
  expect(await jobs.claim({ kinds: ["test.hold"], by: "wk_b", holding: [id] })).toBeNull();
  expect(await jobs.get(id)).toMatchObject({ state: "failed", error: "job.lease-expired" });
  const two = jobsWith({ "test.hold2": { leaseMs: 10_000, concurrency: Number.POSITIVE_INFINITY } });
  const b = await two.enqueue("test.hold2");
  await two.claim({ kinds: ["test.hold2"], by: "wk_a" });
  clock += 11_000;
  expect(await two.claim({ kinds: ["test.hold2"], by: "wk_a", holding: [] })).toMatchObject({ id: b.id, attempt: 2 });
});

test("a claim answer the claimer gave up on is handed back at its next claim, not after the lease", async () => {
  const jobs = jobsWith({ "test.lost": { leaseMs: 10_000, concurrency: Number.POSITIVE_INFINITY } });
  const run = await jobs.enqueue("test.lost");
  const lost = await jobs.enqueue("test.lost");
  expect(await jobs.claim({ kinds: ["test.lost"], by: "wk_a", holding: [] })).toMatchObject({ id: run.id });
  // The worker aborted its long poll the instant the server claimed `lost` for it: it never learnt of it.
  expect(await jobs.claim({ kinds: ["test.lost"], by: "wk_a", holding: [run.id] })).toMatchObject({ id: lost.id });
  clock += 1_000;
  expect(await jobs.claim({ kinds: ["test.lost"], by: "wk_a", holding: [run.id] })).toMatchObject({
    id: lost.id,
    attempt: 2,
  });
  // Nobody else gets a lease that still runs, and a claimer without a list (the server's runner) gets nothing back.
  expect(await jobs.claim({ kinds: ["test.lost"], by: "wk_b", holding: [] })).toBeNull();
  expect(await jobs.claim({ kinds: ["test.lost"], by: "wk_a" })).toBeNull();
  expect(await jobs.claim({ kinds: ["test.lost"], by: "wk_a", holding: [run.id, lost.id] })).toBeNull();
});

test("a released attempt keeps the retry budget, and the old number stays fenced off", async () => {
  const jobs = jobsWith({ "test.release": { maxAttempts: 2, concurrency: Number.POSITIVE_INFINITY } });
  const { id } = await jobs.enqueue("test.release");
  expect(await jobs.claim({ kinds: ["test.release"], by: "wk_a", holding: [] })).toMatchObject({ id, attempt: 1 });
  // The long poll was aborted while it claimed: the answer never reached the worker.
  await jobs.release(id, 1);
  expect(await jobs.get(id)).toMatchObject({ state: "queued", attempt: 1, maxAttempts: 3 });
  expect(await code(jobs.heartbeat(id, 1))).toBe("job.attempt-stale");
  // Two real attempts still: the second fails retryable and is queued again, the third fails for good.
  expect(await jobs.claim({ kinds: ["test.release"], by: "wk_a", holding: [] })).toMatchObject({ id, attempt: 2 });
  await jobs.fail(id, 2, { code: "test.flaky", retryable: true });
  expect(await jobs.get(id)).toMatchObject({ state: "queued" });
  clock += backoffMs(2);
  expect(await jobs.claim({ kinds: ["test.release"], by: "wk_a", holding: [] })).toMatchObject({ id, attempt: 3 });
  await jobs.fail(id, 3, { code: "test.flaky", retryable: true });
  expect(await jobs.get(id)).toMatchObject({ state: "failed", error: "test.flaky" });
});

test("a job given back again and again costs attempts after RELEASES, then fails as job.lost", async () => {
  const jobs = jobsWith({ "test.spin": { maxAttempts: 1, concurrency: Number.POSITIVE_INFINITY } });
  const { id } = await jobs.enqueue("test.spin");
  for (let a = 1; a <= 3; a++) {
    expect(await jobs.claim({ kinds: ["test.spin"], by: "wk_a", holding: [] })).toMatchObject({ id, attempt: a });
    await jobs.release(id, a);
  }
  expect(await jobs.get(id)).toMatchObject({ state: "queued", attempt: 3, maxAttempts: 4 });
  // The fourth release is not free: it costs the last attempt.
  expect(await jobs.claim({ kinds: ["test.spin"], by: "wk_a", holding: [] })).toMatchObject({ id, attempt: 4 });
  await jobs.release(id, 4);
  expect(await jobs.get(id)).toMatchObject({ state: "failed", error: "job.lost", attempt: 4 });
});

test("a job lost on its last attempt (its worker restarted) fails instead of coming back for ever", async () => {
  const jobs = jobsWith({ "test.oom": { maxAttempts: 2, concurrency: Number.POSITIVE_INFINITY } });
  const { id } = await jobs.enqueue("test.oom");
  expect(await jobs.claim({ kinds: ["test.oom"], by: "wk_a", holding: [] })).toMatchObject({ id, attempt: 1 });
  // The worker restarts (it died running the job): handed back once, as attempt 2.
  expect(await jobs.claim({ kinds: ["test.oom"], by: "wk_a", holding: [] })).toMatchObject({ id, attempt: 2 });
  expect(await jobs.claim({ kinds: ["test.oom"], by: "wk_a", holding: [] })).toBeNull();
  expect(await jobs.get(id)).toMatchObject({ state: "failed", error: "job.lost", attempt: 2 });
});

test("a job its restarted claimer lost after the lease expired fails as job.lost, not job.lease-expired", async () => {
  const jobs = jobsWith({ "test.slow": { leaseMs: 1_000, maxAttempts: 1, concurrency: Number.POSITIVE_INFINITY } });
  const { id } = await jobs.enqueue("test.slow");
  expect(await jobs.claim({ kinds: ["test.slow"], by: "wk_a", holding: [] })).toMatchObject({ id, attempt: 1 });
  clock += 1_001; // the worker's restart (probe, registration) outlasts the lease
  expect(await jobs.claim({ kinds: ["test.slow"], by: "wk_a", holding: [] })).toBeNull();
  expect(await jobs.get(id)).toMatchObject({ state: "failed", error: "job.lost" });
});

test("a lease that expires on the last attempt fails the job", async () => {
  const jobs = jobsWith({ "test.dies": { leaseMs: 1_000, maxAttempts: 1 } });
  const { id } = await jobs.enqueue("test.dies");
  await jobs.claim({ kinds: ["test.dies"], by: "w" });
  clock += 1_001;
  expect(await jobs.claim({ kinds: ["test.dies"], by: "w" })).toBeNull();
  expect(await jobs.get(id)).toMatchObject({ state: "failed", error: "job.lease-expired" });
});

test("claimers with a dying last-attempt lease and a capped kind do not deadlock", async () => {
  // One claimer sees an expired last attempt (emits job.finished first); the other, with an earlier clock, does not.
  for (let i = 0; i < 20; i++) {
    const defs = { [`test.die${i}`]: { leaseMs: 1_000, maxAttempts: 1 }, [`test.cap${i}`]: {} };
    const late = jobsWith(defs);
    const start = clock;
    const early = createJobs({ db: t, events, log, kinds: new Map(Object.entries(defs)), now: () => start });
    await late.enqueue(`test.die${i}`);
    await late.claim({ kinds: [`test.die${i}`], by: "w" });
    await late.enqueue(`test.cap${i}`);
    clock += 1_001;
    const [a, b] = await Promise.all([
      late.claim({ kinds: [`test.die${i}`, `test.cap${i}`], by: "c" }),
      early.claim({ kinds: [`test.cap${i}`], by: "d" }),
    ]);
    expect([a, b].filter((c) => c !== null)).toHaveLength(1);
  }
}, 30_000); // 20 rounds of lock waits; 5 s is too tight on a loaded host

test("dedupeKey returns the queued or running job; after it ends a new one is made", async () => {
  const jobs = jobsWith({ "test.scan": {} });
  const a = await jobs.enqueue("test.scan", null, { dedupeKey: "lb_1" });
  const b = await jobs.enqueue("test.scan", null, { dedupeKey: "lb_1" });
  const other = await jobs.enqueue("test.scan", null, { dedupeKey: "lb_2", runAt: new Date(clock + 1) });
  expect(b).toEqual({ id: a.id, created: false });
  expect(other.created).toBe(true);
  const c = await jobs.claim({ kinds: ["test.scan"], by: "w" });
  expect(c?.id).toBe(a.id);
  expect((await jobs.enqueue("test.scan", null, { dedupeKey: "lb_1" })).id).toBe(a.id);
  await jobs.complete(a.id, 1);
  const again = await jobs.enqueue("test.scan", null, { dedupeKey: "lb_1" });
  expect(again.created).toBe(true);
  expect(again.id).not.toBe(a.id);
});

test("runAt holds a job back; runNow makes it due", async () => {
  const jobs = jobsWith({ "test.later": {} });
  const { id } = await jobs.enqueue("test.later", null, { runAt: new Date(clock + 60_000) });
  expect(await jobs.claim({ kinds: ["test.later"], by: "w" })).toBeNull();
  expect(await jobs.runNow(id)).toBe(true);
  expect((await jobs.claim({ kinds: ["test.later"], by: "w" }))?.id).toBe(id);
  expect(await jobs.runNow(id)).toBe(false);
});

test("requeue: a done or cancelled job is due again as a new attempt; anything else stays as it is", async () => {
  const jobs = jobsWith({ "test.again": {} });
  const { id } = await jobs.enqueue("test.again");
  expect(await jobs.requeue(id)).toBe(false); // queued
  await jobs.claim({ kinds: ["test.again"], by: "w" });
  await jobs.complete(id, 1, { ok: true });
  expect(await jobs.requeue(id, { from: 7 })).toBe(true);
  expect(await jobs.get(id)).toMatchObject({ state: "queued" });
  const c = await jobs.claim({ kinds: ["test.again"], by: "w" });
  expect(c).toMatchObject({ id, attempt: 2, payload: { from: 7 } });
  expect(await jobs.requeue(id)).toBe(false); // running
  await jobs.cancel(id);
  expect(await jobs.requeue(id)).toBe(true); // a parked live job resumed
  expect(await jobs.get(id)).toMatchObject({ state: "queued" });
});

test("requeue gives the full retry budget again: after many requeues a retryable failure is still retried", async () => {
  const jobs = jobsWith({ "test.budget": { maxAttempts: 2 } });
  const { id } = await jobs.enqueue("test.budget");
  for (let a = 1; a <= 3; a++) {
    await jobs.claim({ kinds: ["test.budget"], by: "w" });
    await jobs.complete(id, a);
    expect(await jobs.requeue(id)).toBe(true);
  }
  await jobs.claim({ kinds: ["test.budget"], by: "w" });
  await jobs.fail(id, 4, { code: "worker.stopping", retryable: true });
  expect(await jobs.get(id)).toMatchObject({ state: "queued", attempt: 4, maxAttempts: 5 });
});

test("a retryable failure comes back after the backoff; a final one fails", async () => {
  const jobs = jobsWith({ "test.retry": { maxAttempts: 2 } });
  const { id } = await jobs.enqueue("test.retry");
  await jobs.claim({ kinds: ["test.retry"], by: "w" });
  await jobs.fail(id, 1, { code: "probe.timeout", retryable: true });
  expect(await jobs.get(id)).toMatchObject({ state: "queued", error: "probe.timeout" });
  expect(await jobs.claim({ kinds: ["test.retry"], by: "w" })).toBeNull();
  clock += backoffMs(1);
  expect((await jobs.claim({ kinds: ["test.retry"], by: "w" }))?.attempt).toBe(2);
  await jobs.fail(id, 2, { code: "probe.timeout", retryable: true });
  expect(await jobs.get(id)).toMatchObject({ state: "failed", error: "probe.timeout" });

  const { id: bad } = await jobs.enqueue("test.retry");
  await jobs.claim({ kinds: ["test.retry"], by: "w" });
  await jobs.fail(bad, 1, { code: "Not A Code", retryable: false });
  expect(await jobs.get(bad)).toMatchObject({ state: "failed", error: "job.failed" });
});

test("a job its worker handed back while stopping is due at once, not after the backoff", async () => {
  const jobs = jobsWith({ "test.stopping": {} });
  const { id } = await jobs.enqueue("test.stopping");
  await jobs.claim({ kinds: ["test.stopping"], by: "w" });
  await jobs.fail(id, 1, { code: "worker.stopping", retryable: true });
  expect((await jobs.claim({ kinds: ["test.stopping"], by: "w2" }))?.id).toBe(id);
});

test("cancel ends a queued job and tells a running attempt at its heartbeat", async () => {
  const jobs = jobsWith({ "test.cancel": { concurrency: 2 } });
  const queued = await jobs.enqueue("test.cancel");
  const c = await jobs.claim({ kinds: ["test.cancel"], by: "w" });
  const waiting = await jobs.enqueue("test.cancel", null, { runAt: new Date(clock + 1e6) });
  expect(await jobs.cancel(waiting.id)).toBe(true);
  expect(await jobs.cancel(queued.id)).toBe(true);
  expect(await jobs.heartbeat(queued.id, c?.attempt ?? 0)).toMatchObject({ cancel: true });
  expect(await code(jobs.complete(queued.id, 1))).toBe("job.attempt-stale");
  expect(await jobs.cancel(queued.id)).toBe(false);
});

test("enqueue in a rolled-back transaction leaves no job and no event", async () => {
  const jobs = jobsWith({ "test.tx": {} });
  let id = "";
  await expect(
    t.db.transaction(async (tx) => {
      id = (await jobs.enqueue("test.tx", null, { tx })).id;
      throw new Error("rollback");
    }),
  ).rejects.toThrow("rollback");
  expect(await jobs.get(id)).toBeNull();
  expect(await t.db.select().from(event).where(eq(event.subject, id))).toEqual([]);
  const kept = await jobs.enqueue("test.tx");
  expect((await t.db.select().from(event).where(eq(event.subject, kept.id))).map((e) => e.type)).toEqual([
    "job.queued",
  ]);
});

test("a schedule queues its kind once per period", async () => {
  const jobs = jobsWith({ "test.nightly": { everyMs: 3600_000, run: async () => {} } });
  await jobs.tick();
  await jobs.tick();
  const open = (await jobs.list()).filter((j) => j.kind === "test.nightly");
  expect(open).toHaveLength(1);
  await jobs.runDue();
  expect(await jobs.get(open[0]?.id ?? "")).toMatchObject({ state: "done" });
  await jobs.tick();
  const next = (await jobs.list({ state: "queued" })).find((j) => j.kind === "test.nightly");
  expect(next?.runAt.getTime()).toBe((open[0]?.runAt.getTime() ?? 0) + 3600_000);
});

test("the overview: everything running, each kind's next job with how many wait, and the one that ended last", async () => {
  const jobs = jobsWith({ "test.line": {}, "test.ends": { run: async () => {} } });
  const old = await jobs.enqueue("test.ends");
  await jobs.runDue();
  clock += 1000;
  const last = await jobs.enqueue("test.ends");
  await jobs.runDue();
  const later = await jobs.enqueue("test.line", null, { runAt: new Date(clock + 9000) });
  const next = await jobs.enqueue("test.line", null, { runAt: new Date(clock + 5000) });
  const mine = (await jobs.overview()).filter((j) => j.kind === "test.line" || j.kind === "test.ends");
  expect(mine.map((j) => [j.id, j.state, j.waiting])).toEqual([
    [next.id, "queued", 2],
    [last.id, "done", undefined],
  ]);
  expect(mine.map((j) => j.id)).not.toContain(old.id);
  expect(mine.map((j) => j.id)).not.toContain(later.id);
});

test("the runner runs handlers, stores results, and fails a final error", async () => {
  const seen: unknown[] = [];
  const jobs = jobsWith({
    "test.ok": {
      run: async (payload, ctx) => {
        ctx.progress(1, 1);
        seen.push(payload, ctx.attempt);
        return { n: 1 };
      },
    },
    "test.bad": {
      run: async () => {
        throw Object.assign(new Error("no"), { code: "test.broken", retryable: false });
      },
    },
  });
  const ok = await jobs.enqueue("test.ok", { a: 1 });
  const bad = await jobs.enqueue("test.bad");
  await jobs.runDue();
  expect(seen).toEqual([{ a: 1 }, 1]);
  expect(await jobs.get(ok.id)).toMatchObject({ state: "done" });
  expect((await t.db.select({ r: job.result }).from(job).where(eq(job.id, ok.id)))[0]?.r).toEqual({ n: 1 });
  expect(await jobs.get(bad.id)).toMatchObject({ state: "failed", error: "test.broken" });
});

test("stop aborts a running attempt and queues it again", async () => {
  let started!: () => void;
  const running = new Promise<void>((r) => {
    started = r;
  });
  const jobs = jobsWith({
    "test.long": {
      run: (_p, ctx) =>
        new Promise((_, reject) => {
          started();
          // Even an error that would fail the job for good: the stop caused it.
          ctx.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { retryable: false })));
        }),
    },
  });
  const { id } = await jobs.enqueue("test.long");
  const done = jobs.runDue();
  await running;
  await jobs.stop();
  await done;
  expect(await jobs.get(id)).toMatchObject({ state: "queued", error: "job.interrupted", attempt: 1 });
  expect(DEFAULT_LEASE_MS).toBe(60_000);
});

test("an undeclared kind is a programming error", async () => {
  await expect(jobsWith({}).enqueue("test.unknown")).rejects.toThrow('job kind "test.unknown" is not declared');
});

test("after a scan the probes come before keyframes and sprites, a live stream before all; Play hurries a probe", async () => {
  const { KINDS } = await import("./workers/index.ts");
  const jobs = jobsWith(KINDS);
  const all = Object.keys(KINDS);
  const order: string[] = [];
  const q = async (kind: string, key: string) => {
    clock += 1;
    return (await jobs.enqueue(kind, null, { dedupeKey: key })).id;
  };
  // Keyframes and sprites of files probed earlier, then a scan's probes, then someone presses Play.
  await q("transcode.keyframes", "a");
  await q("transcode.trickplay", "a");
  await q("transcode.probe", "b");
  await q("transcode.probe", "c");
  const late = await q("transcode.probe", "d");
  await q("transcode.live", "e");
  // Play on d's title: its probe goes ahead of the other probes.
  expect(await jobs.runNow(late)).toBe(true);
  clock += 1;
  for (let c = await jobs.claim({ kinds: all, by: "w" }); c; c = await jobs.claim({ kinds: all, by: "w" })) {
    const [row] = await t.db.select().from(job).where(eq(job.id, c.id));
    order.push(`${c.kind.slice("transcode.".length)}:${row?.dedupeKey}`);
  }
  expect(order).toEqual(["live:e", "probe:d", "probe:b", "probe:c", "keyframes:a", "trickplay:a"]);
});

test("hurry moves every queued job of a file ahead of other kinds' backlog, still behind a live stream", async () => {
  const { KINDS } = await import("./workers/index.ts");
  const jobs = jobsWith(KINDS);
  const all = Object.keys(KINDS);
  const q = async (kind: string, key: string) => {
    clock += 1;
    return (await jobs.enqueue(kind, null, { dedupeKey: key })).id;
  };
  await q("transcode.probe", "x");
  await q("transcode.probe", "y");
  await q("transcode.keyframes", "played");
  await q("transcode.trickplay", "played");
  await q("transcode.trickplay", "next");
  await q("transcode.keyframes", "other");
  await q("transcode.live", "watching");
  expect(await jobs.hurry(["played", "next", "nobody"])).toBe(3);
  expect(await jobs.hurry([])).toBe(0);
  clock += 1;
  const order: string[] = [];
  for (let c = await jobs.claim({ kinds: all, by: "w" }); c; c = await jobs.claim({ kinds: all, by: "w" })) {
    const [row] = await t.db.select().from(job).where(eq(job.id, c.id));
    order.push(`${c.kind.slice("transcode.".length)}:${row?.dedupeKey}`);
  }
  expect(order.slice(0, 4)).toEqual(["live:watching", "keyframes:played", "trickplay:played", "trickplay:next"]);
  expect(order.slice(4)).toEqual(["probe:x", "probe:y", "keyframes:other"]);
});

test("answerFrom stores a known result as done at enqueue; no claimer sees it; undefined queues as usual", async () => {
  const jobs = jobsWith({ "test.known": {} });
  const seen: string[] = [];
  jobs.answerFrom("test.known", async (payload, id) => {
    seen.push(id);
    return (payload as { n: number }).n > 0 ? { twice: (payload as { n: number }).n * 2 } : undefined;
  });
  const hit = await jobs.enqueue("test.known", { n: 2 }, { dedupeKey: "f" });
  expect(seen).toEqual([hit.id]);
  expect(await jobs.row(hit.id)).toMatchObject({ state: "done", attempt: 0, result: { twice: 4 }, dedupeKey: "f" });
  expect(await jobs.claim({ kinds: ["test.known"], by: "w" })).toBeNull();
  const miss = await jobs.enqueue("test.known", { n: 0 }, { dedupeKey: "f" });
  expect((await jobs.get(miss.id))?.state).toBe("queued");
  jobs.answerFrom("test.known", async () => {
    throw new Error("disk gone");
  });
  expect((await jobs.get((await jobs.enqueue("test.known", { n: 3 })).id))?.state).toBe("queued");
  const emitted = await t.db.select().from(event).where(eq(event.subject, hit.id));
  expect(emitted.map((e) => e.type)).toEqual(["job.finished"]);
});

test("a background job queued while the clock ticks is not hurried: runAt and createdAt are one instant", async () => {
  // Every clock read a millisecond on: runAt read before createdAt made the job look hurried (rank at most 1).
  const ticking = createJobs({
    db: t,
    events,
    log,
    kinds: new Map(Object.entries({ "test.tick": { concurrency: Number.POSITIVE_INFINITY } })),
    now: () => clock++,
  });
  const { id } = await ticking.enqueue("test.tick", null, { priority: BACKGROUND + 5 });
  expect(await ticking.claim({ kinds: ["test.tick"], by: "w", below: BACKGROUND })).toBeNull();
  expect(await ticking.claim({ kinds: ["test.tick"], by: "w" })).toMatchObject({ id });
});

test("a failed job is listed until a later one for the same thing goes well", async () => {
  const jobs = jobsWith({ "test.settle": { maxAttempts: 1 } });
  const run = async (dedupeKey: string, ok: boolean) => {
    clock += 1000;
    const { id } = await jobs.enqueue("test.settle", null, { dedupeKey });
    const c = await jobs.claim({ kinds: ["test.settle"], by: "w" });
    if (ok) await jobs.complete(id, c?.attempt ?? 0);
    else await jobs.fail(id, c?.attempt ?? 0, { code: "test.down", retryable: true });
    return id;
  };
  const failed = async () => (await jobs.list({ state: "failed", kind: "test.settle" })).map((j) => j.id);
  await run("a", true);
  const a = await run("a", false);
  const b = await run("b", false);
  expect(await failed()).toEqual([b, a]);
  await run("a", true);
  expect(await failed()).toEqual([b]);
  expect((await jobs.list({ kind: "test.settle" })).map((j) => j.state)).toEqual(["done", "failed", "done"]);
  expect((await jobs.summary())["test.settle"]).toEqual({ done: 2, failed: 1 });
});

test("a month of a job that runs every minute, some failed: the counts and the list still come at once", async () => {
  await t.sql.unsafe(`insert into job (id, kind, dedupe_key, state, run_at, max_attempts, created_at, finished_at)
    select 'jb_many' || i, 'test.minute', 'schedule', (case when i % 10 = 0 then 'failed' else 'done' end)::job_state,
      t, 1, t, t from generate_series(1, 40000) i, lateral (select now() + i * interval '1 minute' as t) x`);
  const jobs = jobsWith({});
  expect((await jobs.summary())["test.minute"]).toEqual({ done: 36000, failed: 1 }); // only the last one stands
  expect((await jobs.list({ state: "failed", kind: "test.minute" })).map((j) => j.id)).toEqual(["jb_many40000"]);
  await t.db.delete(job).where(eq(job.kind, "test.minute"));
});

test("a job queued while the runner takes its last look starts at once, not at the next tick", async () => {
  const ran: string[] = [];
  const kinds = new Map<string, JobDef>([["test.late", { run: async (_, ctx) => void ran.push(ctx.id) }]]);
  const other = createJobs({ db: t, events, log, kinds, now });
  let late: (() => Promise<void>) | null = async () => {
    await other.enqueue("test.late");
    void jobs.runDue(); // what the event of the queued job does
  };
  // The first claim finds nothing; the job comes in before the runner hears that.
  const transaction = async (f: Parameters<typeof t.db.transaction>[0]) => {
    const r = await t.db.transaction(f);
    const then = late;
    late = null;
    await then?.();
    return r;
  };
  const slow = new Proxy(t.db, { get: (o, k) => (k === "transaction" ? transaction : Reflect.get(o, k)) });
  const jobs = createJobs({ db: { ...t, db: slow }, events, log, kinds, now });
  await jobs.runDue();
  expect(ran).toHaveLength(1);
});
