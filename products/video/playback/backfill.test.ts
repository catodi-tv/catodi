// The sprite backfill on a real schema (spec.md "Sprite backfill"): every file gets sprites, in progress and next up
// first, then recently added, then the rest (newest first); at most BACKFILL_DEPTH jobs at a time, at background
// priority; a restart goes on where it was; a failed file is not queued again; a new file's probe queues its sprites.
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { mediaFile } from "@catodi/files";
import { person } from "@catodi/identity";
import { catalogueId, keys } from "@catodi/ids";
import { BACKGROUND, createJobs, job } from "@catodi/jobs";
import { KINDS } from "@catodi/jobs/workers";
import { createLogger } from "@catodi/kernel";
import { createEvents } from "@catodi/kernel/events";
import { profile, subtitleMode } from "@catodi/profiles";
import { createShare, shareKey } from "@catodi/share";
import { and, eq, inArray } from "drizzle-orm";
import { videoKit } from "../catalog/testkit.ts";
import { playState } from "../state/schema.ts";
import { analysisPriority, BACKFILL_RETRY_MS, RECENT_MS, TIER } from "./order.ts";
import {
  BACKFILL_DEPTH,
  BACKFILL_MARGIN,
  BACKFILL_MAX,
  backfillDepth,
  createPlayback,
  PAUSED_IDLE_MS,
  type WorkerFacts,
} from "./playback.ts";
import { derivedFile, playbackExtract, playbackKeyframes, playbackSession } from "./schema.ts";

const k = await videoKit({
  schema: {
    playbackSession,
    playbackExtract,
    playbackKeyframes,
    derivedFile,
    person,
    profile,
    subtitleMode,
    playState,
  },
});
afterAll(() => k.close());
const cache = join(k.media, "..", "cache");
const log = createLogger("error", () => {});
const events = createEvents({ db: k.db, log });
const jobs = createJobs({ db: k.db, events, log, kinds: new Map(Object.entries(KINDS)) });
const now = Date.parse("2026-11-27T10:00:00Z");
/** The server's clock; tests that move it put it back. */
let clock = now;

/** One server process: a restart is a new one on the same database. */
const server = (workers: WorkerFacts[] = []) =>
  createPlayback({
    db: k.db,
    events,
    jobs,
    audit: { record: async () => {} },
    catalog: { copies: async () => [] },
    library: (id) => k.files.library(id),
    version: (id) => k.files.version(id),
    probeOf: async () => undefined,
    priority: async (id) => (await analysisPriority(k.db, [id], now)).get(id),
    workers: async () => workers,
    state: {
      defaults: async (_p, _i, c) => ({ copyId: c[0]?.id ?? "", subtitle: null }),
      progress: async () => {},
      remember: async () => {},
      markers: async () => [],
    },
    reports: { open: async () => {}, events: async () => ({ kept: false }), close: async () => {} },
    share: createShare(shareKey(cache)),
    cache,
    cacheLimit: () => 1e12,
    log,
    now: () => clock,
  });

k.write(
  "it/Il Padrino (1972) [tmdbid-238]/Il.Padrino.1972.mkv",
  "it/Matrix (1999) [tmdbid-603]/Matrix.1999.mkv",
  ...[1, 2, 3, 4, 5].map((n) => `it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E0${n}.mkv`),
);
const lib = await k.library("it", "it");
await k.scan(lib.id);
await k.refreshAll();
const viewer = await k.catalog.viewer(k.me());
const eps = (await k.catalog.seasonItems(viewer, catalogueId("ti", keys.tmdb("tv", 1668)), 1)).filter(
  (e) => e.available,
);
if (eps.length !== 5) throw new Error("fixture: the episodes are not placed");
const fileOf = async (itemId: string) => {
  const [v] = await k.files.versionsOf([itemId]);
  if (!v) throw new Error(`fixture: ${itemId} has no file`);
  return v.id;
};
const [e1, e2, e3, e4, e5] = (await Promise.all(eps.map((e) => fileOf(e.id)))) as [
  string,
  string,
  string,
  string,
  string,
];
const godfather = await fileOf(catalogueId("it", keys.tmdb("movie", 238)));
const matrix = await fileOf(catalogueId("it", keys.tmdb("movie", 603)));
const all = [e1, e2, e3, e4, e5, godfather, matrix];
// Every file probed, 30 minutes, with a video stream; all old on disk except Matrix, E2 newer than E1 and so on.
for (const [i, id] of all.entries()) {
  await k.db.db
    .update(mediaFile)
    .set({ probedAt: new Date(now), durationMs: 1_800_000, mtime: new Date(now - 2 * RECENT_MS + i * 60_000) })
    .where(eq(mediaFile.id, id));
  await k.streams(id, ["it"]);
}
await k.db.db
  .update(mediaFile)
  .set({ mtime: new Date(now - 3600_000) })
  .where(eq(mediaFile.id, matrix));
// E3 watched: E4 is next up. The Godfather is half watched.
const me = k.me();
await k.db.db.insert(person).values({ id: me.person.id, name: "Me", language: "it", createdAt: new Date() });
await k.db.db.insert(profile).values({
  id: k.profile.id,
  personId: me.person.id,
  name: "Me",
  audioLanguages: ["it"],
  subtitleLanguages: [],
  subtitleMode: "foreign",
  chips: [],
  createdAt: new Date(),
});
await k.db.db.insert(playState).values([
  { profileId: k.profile.id, itemId: eps[2]?.id as string, watched: true, updatedAt: new Date() },
  {
    profileId: k.profile.id,
    itemId: catalogueId("it", keys.tmdb("movie", 238)),
    positionMs: 600_000,
    updatedAt: new Date(),
  },
]);

const backfillJobs = () =>
  k.db.db
    .select()
    .from(job)
    .where(and(eq(job.kind, "transcode.trickplay"), inArray(job.state, ["queued", "running"])))
    .orderBy(job.priority, job.runAt);
/** A worker that claims the next sprite job, as nobody plays. */
const claim = () => jobs.claim({ kinds: ["transcode.trickplay"], by: "w" });

let p = server();

test("the backfill queues two at a time, at background priority, in progress and next up first", async () => {
  expect(await p.warm()).toEqual({ queued: BACKFILL_DEPTH });
  const q = await backfillJobs();
  expect(q.map((j) => j.dedupeKey).sort()).toEqual([e4, godfather].sort());
  expect(q.every((j) => (j.priority ?? 0) === BACKGROUND + TIER.watching)).toBe(true);
  // Topped up already: nothing more, however often it runs.
  expect(await p.warm()).toEqual({ queued: 0 });
  expect(await k.db.db.select().from(job).where(eq(job.kind, "transcode.trickplay"))).toHaveLength(2);
});

test("a finished job makes room for the next: recently added, then the rest newest first", async () => {
  const order: string[] = [];
  for (let c = await claim(); c; c = await claim()) {
    order.push((await jobs.row(c.id))?.dedupeKey ?? "");
    await jobs.complete(c.id, c.attempt, { intervalMs: 10_000, width: 320, height: 180, cols: 10, rows: 10 });
    await p.jobFinished(c.id);
    await p.warm(); // the hook's top-up runs in the background; this waits for it
    expect((await backfillJobs()).length).toBeLessThanOrEqual(BACKFILL_DEPTH);
    if (order.length === 3) {
      // A restart: a new process tops up from the same table and goes on where it was.
      p = server();
      expect(await p.warm()).toEqual({ queued: 0 });
    }
  }
  // E1 and E2 are not ahead of the rest here: their tier is for fingerprints.
  expect(order.slice(0, 2).sort()).toEqual([e4, godfather].sort());
  expect(order.slice(2)).toEqual([matrix, e5, e3, e2, e1]);
  expect(await p.warm()).toEqual({ queued: 0 });
});

test("a failed file is not queued again by the backfill until a day later", async () => {
  await k.db.db.delete(job).where(eq(job.kind, "transcode.trickplay"));
  await k.db.db.delete(playbackExtract);
  expect(await p.warm()).toEqual({ queued: 2 });
  for (let c = await claim(); c; c = await claim()) {
    const file = (await jobs.row(c.id))?.dedupeKey;
    // The Godfather's file cannot be read: every attempt fails (retryable, so it uses up its attempts).
    if (file === godfather) await jobs.fail(c.id, c.attempt, { code: "transcode.failed", retryable: true });
    else await jobs.complete(c.id, c.attempt, { intervalMs: 10_000, width: 320, height: 180, cols: 10, rows: 10 });
    await k.db.db
      .update(job)
      .set({ runAt: new Date(0) })
      .where(eq(job.state, "queued")); // skip the backoff
    await p.jobFinished(c.id);
    await p.warm();
  }
  const tries = await k.db.db.select().from(job).where(eq(job.dedupeKey, godfather));
  expect(tries.filter((j) => j.kind === "transcode.trickplay").map((j) => [j.state, j.attempt])).toEqual([
    ["failed", 3],
  ]);
  expect(await p.warm()).toEqual({ queued: 0 });
  // A day later (a NAS that was away fails a row of files at once): tried again.
  await k.db.db
    .update(job)
    .set({ finishedAt: new Date(now - BACKFILL_RETRY_MS - 1) })
    .where(eq(job.state, "failed"));
  expect(await p.warm()).toEqual({ queued: 1 });
  expect((await backfillJobs()).map((j) => j.dedupeKey)).toEqual([godfather]);
});

test("the depth follows the workers' trickplay parallelism plus a margin, bounded both ways", () => {
  const seen = new Date(now - 30_000).toISOString();
  const w = (parallel?: Record<string, number>, lastSeenAt = seen) => ({
    lastSeenAt,
    ...(parallel ? { parallel } : {}),
  });
  expect(backfillDepth([], now)).toBe(BACKFILL_DEPTH);
  // Not claimed since the server started: the old two each.
  expect(backfillDepth([w(), w()], now)).toBe(4 + BACKFILL_MARGIN);
  expect(backfillDepth([w({ trickplay: 6 }), w({ trickplay: 3 })], now)).toBe(9 + BACKFILL_MARGIN);
  // Gone for over two minutes, or no sprites at all: nothing to feed.
  expect(backfillDepth([w({ trickplay: 6 }, new Date(now - 300_000).toISOString())], now)).toBe(BACKFILL_DEPTH);
  expect(backfillDepth([w({ keyframes: 8 })], now)).toBe(BACKFILL_DEPTH);
  // Never a flood, whatever the workers claim.
  expect(backfillDepth([w({ trickplay: 256 }), w({ trickplay: 256 })], now)).toBe(BACKFILL_MAX);
});

test("a worker running five at once gets seven queued, and the queue stays there as jobs finish", async () => {
  await k.db.db.delete(job).where(eq(job.kind, "transcode.trickplay"));
  await k.db.db.delete(playbackExtract);
  const fed = server([
    {
      id: "wk_1",
      name: "box",
      capabilities: { backend: "cpu" },
      lastSeenAt: new Date(now).toISOString(),
      parallel: { trickplay: 5 },
    },
  ]);
  expect(await fed.warm()).toEqual({ queued: 5 + BACKFILL_MARGIN });
  expect(await fed.warm()).toEqual({ queued: 0 });
  const c = await claim();
  if (!c) throw new Error("nothing to claim");
  await jobs.complete(c.id, c.attempt, { intervalMs: 10_000, width: 320, height: 180, cols: 10, rows: 10 });
  await fed.jobFinished(c.id);
  await fed.warm();
  // 7 files in all: the six left are queued, never more than the depth.
  expect((await backfillJobs()).length).toBe(6);
  await k.db.db.delete(job).where(eq(job.kind, "transcode.trickplay"));
  await k.db.db.delete(playbackExtract);
});

test("an open playback session is what holds the backfill back", async () => {
  expect(await p.playing()).toBe(false);
  await k.db.db.insert(playbackSession).values({
    id: "ps_01kav9ft00b9d5mpjtb9d5mpjt",
    personId: me.person.id,
    personName: "Me",
    itemId: catalogueId("it", keys.tmdb("movie", 603)),
    copyId: "cp_x",
    versionId: matrix,
    mode: "direct-play",
    reasons: [],
    startMs: 0,
    positionMs: 0,
    deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpjt",
    deviceName: "web",
    platform: "web",
    deviceProfile: {},
    startedAt: new Date(now),
    heartbeatAt: new Date(now),
  });
  expect(await p.playing()).toBe(true);
  // A TV left paused keeps heartbeating, so the sweep never closes it: after PAUSED_IDLE_MS it no longer holds back.
  const hb = (paused: boolean) =>
    p.heartbeat(me.person.id, "ps_01kav9ft00b9d5mpjtb9d5mpjt", { positionMs: 0, paused, buffering: false, events: [] });
  await hb(true);
  clock = now + PAUSED_IDLE_MS - 1000;
  await hb(true);
  expect(await p.playing()).toBe(true);
  expect([...(await p.inUse([matrix, "mf_x"]))]).toEqual([matrix]);
  clock = now + PAUSED_IDLE_MS;
  await hb(true);
  expect(await p.playing()).toBe(false);
  expect(await p.inUse([matrix])).toEqual(new Set());
  // Played again: it holds the backfill back at once, and a new pause starts the clock over.
  await hb(false);
  expect(await p.playing()).toBe(true);
  await hb(true);
  expect(await p.playing()).toBe(true);
  clock = now;
  await k.db.db.update(playbackSession).set({ endedAt: new Date(now) });
  expect(await p.playing()).toBe(false);
});

test("a probe queues sprites at once for a new file or one being watched, not for an old one", async () => {
  await k.db.db.delete(job);
  await k.db.db.delete(playbackExtract);
  const probe = {
    container: "matroska",
    durationMs: 1_800_000,
    sizeBytes: 100,
    bitrate: 8_000_000,
    streams: [
      {
        index: 0,
        type: "video",
        codec: "h264",
        width: 1920,
        height: 1080,
        default: true,
        forced: false,
        hearingImpaired: false,
      },
    ],
  };
  const probed = async (file: string) => {
    const [made] = await k.db.db
      .insert(job)
      .values({
        id: `jb_${file.slice(3)}`,
        kind: "transcode.probe",
        payload: { kind: "probe", source: { path: "/x.mkv" } },
        dedupeKey: file,
        state: "done",
        result: probe,
        runAt: new Date(now),
        maxAttempts: 3,
        createdAt: new Date(now),
      })
      .returning();
    await p.jobFinished(made?.id ?? "");
    const [tp] = await k.db.db
      .select()
      .from(job)
      .where(and(eq(job.kind, "transcode.trickplay"), eq(job.dedupeKey, file)));
    return tp?.priority ?? null;
  };
  expect(await probed(matrix)).toBe(TIER.recent);
  expect(await probed(e4)).toBe(TIER.watching);
  expect(await probed(e5)).toBe(null);
});

test("a sprite job that waits for the keyframes runs again, with their times, once the scan stored them", async () => {
  const p = server();
  // A file id of its own, which no backfill picks: only `retrick` queues its sprites here.
  const file = "mf_01kbwa1tkeyframes0000000000";
  await k.db.db.delete(job).where(and(eq(job.dedupeKey, file), inArray(job.kind, ["transcode.trickplay"])));
  await k.db.db.delete(playbackKeyframes).where(eq(playbackKeyframes.fileId, file));
  const row = (id: string, kind: string, o: Partial<typeof job.$inferInsert>) => ({
    id,
    kind,
    payload: { kind: kind.slice(10), source: { path: "/x.mkv" } },
    dedupeKey: file,
    runAt: new Date(now),
    maxAttempts: 3,
    createdAt: new Date(now),
    ...o,
  });
  const waited = async (id: string) => {
    await k.db.db
      .insert(job)
      .values(row(id, "transcode.trickplay", { state: "failed", error: "trickplay.needs-keyframes", priority: 3 }));
    await k.db.db
      .insert(playbackExtract)
      .values({ fileId: file, kind: "trickplay", jobId: id })
      .onConflictDoUpdate({ target: [playbackExtract.fileId, playbackExtract.kind], set: { jobId: id } });
    await p.jobFinished(id);
  };
  const queued = () =>
    k.db.db
      .select()
      .from(job)
      .where(and(eq(job.kind, "transcode.trickplay"), eq(job.dedupeKey, file), eq(job.state, "queued")));
  // No keyframes yet and the scan still running: nothing to do until it ends.
  await k.db.db.delete(job).where(eq(job.id, "jb_scan1"));
  await k.db.db.insert(job).values(row("jb_scan1", "transcode.keyframes-scan", { state: "running" }));
  await waited("jb_wait1");
  expect(await queued()).toEqual([]);
  // The scan's list lands: the sprite job comes back at its priority, carrying the times.
  const timesMs = [0, 20_000, 40_000];
  await k.db.db.update(job).set({ state: "done", result: { timesMs } }).where(eq(job.id, "jb_scan1"));
  await p.jobFinished("jb_scan1");
  const [again] = await queued();
  expect(again?.payload).toEqual({ kind: "trickplay", source: { path: "/x.mkv" }, keyframesMs: timesMs });
  expect(again?.priority).toBe(3);
  // The other order: the times were stored while the job ran without them.
  await k.db.db.delete(job).where(eq(job.id, again?.id ?? ""));
  await waited("jb_wait2");
  expect((await queued())[0]?.payload).toMatchObject({ keyframesMs: timesMs });
});

test("a sprite job that waits for a keyframes scan that fails for good reads the whole file instead, once", async () => {
  const p = server();
  const file = "mf_01kbwa1tscanfa1led000000000";
  const at = { runAt: new Date(now), maxAttempts: 3, createdAt: new Date(now), dedupeKey: file };
  const sprite = { kind: "trickplay", source: { path: "/y.mkv" } };
  await k.db.db.insert(job).values({
    id: "jb_wait3",
    kind: "transcode.trickplay",
    payload: sprite,
    state: "failed",
    error: "trickplay.needs-keyframes",
    priority: 4,
    ...at,
  });
  await k.db.db.insert(playbackExtract).values({ fileId: file, kind: "trickplay", jobId: "jb_wait3" });
  await p.jobFinished("jb_wait3");
  const sprites = () =>
    k.db.db
      .select()
      .from(job)
      .where(and(eq(job.kind, "transcode.trickplay"), eq(job.dedupeKey, file)));
  const scanFails = async (id: string) => {
    const payload = { kind: "keyframes", source: { path: "/y.mkv" } };
    await k.db.db
      .insert(job)
      .values({ id, kind: "transcode.keyframes-scan", payload, state: "failed", error: "keyframes.unreadable", ...at });
    await p.jobFinished(id);
  };
  await scanFails("jb_scanf1");
  const again = (await sprites()).filter((j) => j.state === "queued");
  expect(again.map((j) => [j.payload, j.priority])).toEqual([[{ ...sprite, fullRead: true }, 4]]);
  // That one fails too (a broken file): nothing more, even when a later scan fails again.
  await k.db.db
    .update(job)
    .set({ state: "failed", error: "trickplay.failed" })
    .where(eq(job.id, again[0]?.id ?? ""));
  await p.jobFinished(again[0]?.id ?? "");
  await scanFails("jb_scanf2");
  expect((await sprites()).filter((j) => j.state === "queued")).toEqual([]);
  expect(await sprites()).toHaveLength(2);
});

test("a sprite job that ends waiting after the keyframes scan already failed reads the whole file (either order)", async () => {
  const p = server();
  const file = "mf_01kbwa1tscanf1rst000000000";
  const at = { runAt: new Date(now), maxAttempts: 3, createdAt: new Date(now), dedupeKey: file };
  const sprite = { kind: "trickplay", source: { path: "/z.mkv" } };
  // The scan failed first (its jobFinished found no waiting sprite job yet) …
  await k.db.db.insert(job).values({
    id: "jb_scanf3",
    kind: "transcode.keyframes-scan",
    payload: { kind: "keyframes", source: { path: "/z.mkv" } },
    state: "failed",
    error: "keyframes.unreadable",
    ...at,
  });
  await p.jobFinished("jb_scanf3");
  // … then the sprite job, which had started without a list, ends waiting for one that never comes.
  await k.db.db.insert(job).values({
    id: "jb_wait4",
    kind: "transcode.trickplay",
    payload: sprite,
    state: "failed",
    error: "trickplay.needs-keyframes",
    priority: 2,
    ...at,
  });
  await k.db.db.insert(playbackExtract).values({ fileId: file, kind: "trickplay", jobId: "jb_wait4" });
  await p.jobFinished("jb_wait4");
  const queued = await k.db.db
    .select()
    .from(job)
    .where(and(eq(job.kind, "transcode.trickplay"), eq(job.dedupeKey, file), eq(job.state, "queued")));
  expect(queued.map((j) => [j.payload, j.priority])).toEqual([[{ ...sprite, fullRead: true }, 2]]);
});
