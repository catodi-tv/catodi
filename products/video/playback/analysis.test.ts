// The analysis cache end to end on a real Postgres schema (spec.md "Analysis cache"): core/files' scanner and the
// real job queue, a fake worker that answers probes, keyframes and sprites, then a "reset" (every row gone) and a
// rescan that no worker sees; a changed file is analysed again; Play hurries the file's and the next episode's jobs.
import { afterAll, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Audit } from "@catodi/audit";
import { createScanner, mediaFile, mediaStream } from "@catodi/files";
import { person } from "@catodi/identity";
import { createJobs, job } from "@catodi/jobs";
import { KINDS } from "@catodi/jobs/workers";
import { createLogger } from "@catodi/kernel";
import { createEvents } from "@catodi/kernel/events";
import type { DeviceProfile } from "@catodi/playback-decision";
import { profile, subtitleMode } from "@catodi/profiles";
import { createShare, shareKey } from "@catodi/share";
import { outputDir, type ProbeResult } from "@catodi/transcode";
import { eq } from "drizzle-orm";
import type { Viewer } from "../catalog/index.ts";
import { videoKit } from "../catalog/testkit.ts";
import { playState } from "../state/schema.ts";
import { createAnalysisCache } from "./analysis.ts";
import { type CopyLike, createPlayback } from "./playback.ts";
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
const cache = join(k.media, "..", "cache");
afterAll(() => k.close());

const log = createLogger("error", () => {});
const events = createEvents({ db: k.db, log });
const jobs = createJobs({ db: k.db, events, log, kinds: new Map(Object.entries(KINDS)) });
const sc = createScanner({
  db: k.db,
  events,
  audit: { record: async () => {} } as unknown as Audit,
  jobs,
  mediaRoot: k.media,
  log,
});
let next: Record<string, string> = {};
let copies: Record<string, CopyLike[]> = {};
const p = createPlayback({
  db: k.db,
  events,
  jobs,
  audit: { record: async () => {} },
  catalog: { copies: async (_v, itemId) => copies[itemId] ?? [] },
  library: (id) => k.files.library(id),
  version: (id) => sc.version(id),
  probeOf: async (id) => {
    const [f] = await k.db.db.select().from(mediaFile).where(eq(mediaFile.id, id));
    return f && { path: f.path, probed: !!f.probedAt, error: f.probeError };
  },
  workers: async () => [],
  state: {
    defaults: async (_p, _i, c) => ({ copyId: c[0]?.id ?? "", subtitle: null }),
    progress: async () => {},
    remember: async () => {},
    markers: async () => [],
    next: async (itemId) => next[itemId] ?? null,
  },
  reports: { open: async () => {}, events: async () => ({ kept: false }), close: async () => {} },
  share: createShare(shareKey(cache)),
  cache,
  cacheLimit: () => 1e12,
  decide: (v) => ({ mode: "direct-play", versionId: v[0]?.id ?? "", reasons: [] }),
  log,
});
for (const kind of ["transcode.probe", "transcode.keyframes", "transcode.trickplay", "transcode.fingerprint"])
  jobs.answerFrom(kind, (payload, id) => p.answer(kind, payload, id));

const probe: ProbeResult = {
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
    {
      index: 1,
      type: "audio",
      codec: "aac",
      language: "de",
      channels: 2,
      default: true,
      forced: false,
      hearingImpaired: false,
    },
  ],
} as ProbeResult;
const sprites = { intervalMs: 10_000, width: 320, height: 180, cols: 10, rows: 10, frames: 180, sprites: 2 };

/** core.files and video.playback on `job.finished`, as their modules wire it. */
async function finished(id: string) {
  await sc.applyProbe(id);
  await p.jobFinished(id);
}
/** Answers everything queued as a worker would, following the chains (probe → keyframes); returns what it ran. */
async function work(): Promise<string[]> {
  const ran: string[] = [];
  for (let c = await jobs.claim({ kinds: Object.keys(KINDS), by: "w" }); c; ) {
    ran.push(c.kind);
    if (c.kind === "transcode.trickplay") {
      const out = outputDir(cache, c.id, c.attempt);
      mkdirSync(out, { recursive: true });
      for (const n of ["sprite_00000.jpg", "sprite_00001.jpg"]) writeFileSync(join(out, n), `jpeg ${c.id}`);
    }
    const result =
      c.kind === "transcode.probe" ? probe : c.kind === "transcode.keyframes" ? { timesMs: [0, 2000, 4000] } : sprites;
    await jobs.complete(c.id, c.attempt, result);
    await finished(c.id);
    c = await jobs.claim({ kinds: Object.keys(KINDS), by: "w" });
  }
  return ran;
}
/** Jobs answered from the cache (done at attempt 0): the hooks run on them as on any finished job. */
async function settle() {
  for (let round = 0; round < 5; round++) {
    const done = await k.db.db.select().from(job).where(eq(job.state, "done"));
    for (const j of done.filter((x) => x.attempt === 0)) await finished(j.id);
  }
}
/** Staging's schema reset: every row goes; the cache disk stays. */
async function reset() {
  for (const t of [job, playbackExtract, playbackKeyframes, playbackSession, mediaStream, mediaFile])
    await k.db.db.delete(t);
}
const filesNow = () => k.db.db.select().from(mediaFile);

k.write("de/Serie (2020)/Season 1/Serie.S01E01.mkv", "de/Serie (2020)/Season 1/Serie.S01E02.mkv");
const lib = await k.library("de", "de");

test("a worker's analysis is cached; after a reset the rescan finds probe, keyframes and sprites without a worker", async () => {
  await sc.run(lib.id);
  // New on disk: each probe queues the keyframe index and the sprites at once; the backfill has nothing left.
  expect((await work()).sort()).toEqual([
    "transcode.keyframes",
    "transcode.keyframes",
    "transcode.probe",
    "transcode.probe",
    "transcode.trickplay",
    "transcode.trickplay",
  ]);
  expect(await p.warm()).toEqual({ queued: 0 });
  expect(readdirSync(join(cache, "analysis"))).toHaveLength(2);

  await reset();
  await sc.run(lib.id);
  await settle();
  expect(await work()).toEqual([]);
  const files = await filesNow();
  expect(files.every((f) => f.probedAt && f.durationMs === 1_800_000)).toBe(true);
  expect(await k.db.db.select().from(playbackKeyframes)).toHaveLength(2);
  expect(await p.warm()).toEqual({ queued: 0 });
  // The cached sprites are linked into the answered job's folder, where the player's URLs read them.
  for (const x of await k.db.db.select().from(playbackExtract)) {
    const j = await jobs.row(x.jobId);
    expect(j).toMatchObject({ state: "done", attempt: 0, result: sprites });
    expect(readdirSync(outputDir(cache, x.jobId, 0)).sort()).toEqual(["sprite_00000.jpg", "sprite_00001.jpg"]);
  }

  // First play after the reset: sprites at once, no worker.
  const [f] = files;
  const v = f ? await sc.version(f.id) : undefined;
  if (!f || !v) throw new Error("fixture");
  copies = { it_a: [{ id: "cp_a", itemId: "it_a", edition: null, audioLanguage: "de", versions: [v] }] };
  const s = await p.create(
    {
      personId: "us_01kav9ft00b9d5mpjtb9d5mpjt",
      personName: "Me",
      profile: null,
      deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpjt",
      viewer: {} as Viewer,
    },
    { itemId: "it_a", deviceProfile: { platform: "web" } as DeviceProfile },
    "web",
  );
  expect(s.trickplay).toMatchObject({ intervalMs: 10_000, cols: 10 });
}, 30_000);

test("a changed file is analysed again; its old entry is replaced, the other file still comes from the cache", async () => {
  await reset();
  const changed = join(k.media, "de/Serie (2020)/Season 1/Serie.S01E02.mkv");
  appendFileSync(changed, " re-encoded");
  await sc.run(lib.id);
  await settle();
  expect(await work()).toEqual(["transcode.probe", "transcode.keyframes", "transcode.trickplay"]);
  await reset();
  await sc.run(lib.id);
  await settle();
  expect(await work()).toEqual([]);
}, 30_000);

test("the cache misses on another payload, a missing file and lost sprites", () => {
  const c = createAnalysisCache(join(cache, "..", "unit"));
  const path = join(k.media, "de/Serie (2020)/Season 1/Serie.S01E01.mkv");
  const out = join(cache, "..", "unit-out");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "sprite_00000.jpg"), "x");
  c.store("transcode.trickplay", { kind: "trickplay", source: { path }, width: 320 }, sprites, out);
  // jsonb hands keys back in another order: still a hit.
  expect(c.lookup("transcode.trickplay", { width: 320, source: { path }, kind: "trickplay" }, join(out, "b"))).toEqual(
    sprites,
  );
  expect(c.lookup("transcode.trickplay", { kind: "trickplay", source: { path }, width: 160 }, out)).toBeUndefined();
  // The keyframe times only help the worker find the keyframes: the same sheets.
  const keyed = { kind: "trickplay", source: { path }, width: 320, keyframesMs: [0, 20_000] };
  expect(c.lookup("transcode.trickplay", keyed, join(out, "c"))).toEqual(sprites);
  expect(c.lookup("transcode.probe", { kind: "probe", source: { path } }, out)).toBeUndefined();
  expect(c.lookup("transcode.probe", { kind: "probe", source: { path: "/nope.mkv" } }, out)).toBeUndefined();
  // Renamed by Catodi: the entry follows the file, for the same bytes only.
  const to = join(k.media, "de/Serie (2020)/Season 1/Serie - S01E01.mkv");
  renameSync(path, to);
  c.moved(path, to);
  const asked = { kind: "trickplay", source: { path: to }, width: 320 };
  expect(c.lookup("transcode.trickplay", asked, join(out, "d"))).toEqual(sprites);
  expect(readdirSync(join(out, "d"))).toEqual(["sprite_00000.jpg"]);
  c.moved("/nope.mkv", to);
  expect(c.lookup("transcode.trickplay", asked, join(out, "e"))).toEqual(sprites);
  renameSync(to, path);
  c.moved(to, path);
  rmSync(join(c.root), { recursive: true, force: true });
  expect(existsSync(c.root)).toBe(false);
  expect(c.lookup("transcode.trickplay", { kind: "trickplay", source: { path }, width: 320 }, out)).toBeUndefined();
});

test("Play moves the file's and the next episode's analysis ahead of a scan's backlog", async () => {
  await reset();
  rmSync(join(cache, "analysis"), { recursive: true, force: true });
  await sc.run(lib.id);
  // Probes only (no worker yet), then a backlog of other files' probes queued after.
  const [a, b] = (await filesNow()).sort((x, y) => (x.path < y.path ? -1 : 1));
  if (!a || !b) throw new Error("fixture");
  // E01 was probed earlier (its keyframes are queued); E02 not yet.
  const pa = (await jobs.claim({ kinds: ["transcode.probe"], by: "w" })) ?? undefined;
  const pb = (await jobs.claim({ kinds: ["transcode.probe"], by: "w" })) ?? undefined;
  if (!pa || !pb) throw new Error("fixture");
  const first = (await jobs.row(pa.id))?.dedupeKey === a.id ? pa : pb;
  const second = first === pa ? pb : pa;
  await jobs.complete(first.id, first.attempt, probe);
  await finished(first.id);
  // E02's probe failed once and waits out its backoff; Play makes it due.
  await jobs.fail(second.id, second.attempt, { code: "probe.timeout", retryable: true });
  for (let i = 0; i < 5; i++)
    await jobs.enqueue("transcode.probe", { kind: "probe", source: { path: `/x${i}` } }, { dedupeKey: `mf_x${i}` });

  const va = await sc.version(a.id);
  const vb = await sc.version(b.id);
  if (!va || !vb) throw new Error("fixture");
  copies = {
    it_e1: [{ id: "cp_1", itemId: "it_e1", edition: null, audioLanguage: "de", versions: [va] }],
    it_e2: [{ id: "cp_2", itemId: "it_e2", edition: null, audioLanguage: "de", versions: [vb] }],
  };
  next = { it_e1: "it_e2" };
  await p.create(
    {
      personId: "us_01kav9ft00b9d5mpjtb9d5mpjt",
      personName: "Me",
      profile: null,
      deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpjt",
      viewer: {} as Viewer,
    },
    { itemId: "it_e1", deviceProfile: { platform: "web" } as DeviceProfile },
    "web",
  );
  await Bun.sleep(50); // the hurry runs after the answer
  const order: string[] = [];
  for (let c = await jobs.claim({ kinds: Object.keys(KINDS), by: "w" }); c; ) {
    const key = (await jobs.row(c.id))?.dedupeKey;
    order.push(`${c.kind.slice(10)}:${key === a.id ? "e1" : key === b.id ? "e2" : "other"}`);
    await jobs.complete(
      c.id,
      c.attempt,
      c.kind === "transcode.probe" ? probe : c.kind === "transcode.keyframes" ? { timesMs: [0] } : sprites,
    );
    if (c.kind === "transcode.trickplay") mkdirSync(outputDir(cache, c.id, c.attempt), { recursive: true });
    await finished(c.id);
    c = await jobs.claim({ kinds: Object.keys(KINDS), by: "w" });
  }
  // E01's keyframes and sprites and E02's probe first; E02 is hot, so its keyframes and sprites follow it at once.
  expect(order.slice(0, 3).sort()).toEqual(["keyframes:e1", "probe:e2", "trickplay:e1"]);
  expect(order.slice(3, 5).sort()).toEqual(["keyframes:e2", "trickplay:e2"]);
  // Then the backlog (whose probes queue keyframes in turn).
  expect(order.slice(5, 10)).toEqual(Array(5).fill("probe:other"));
}, 30_000);

test("a stop leaves one frame job at the position; the frame is kept per item, a newer stop replaces it", async () => {
  await reset();
  rmSync(join(cache, "analysis"), { recursive: true, force: true });
  await sc.run(lib.id);
  await work();
  const [f] = await filesNow();
  const v = f ? await sc.version(f.id) : undefined;
  if (!f || !v) throw new Error("fixture");
  copies = { it_f: [{ id: "cp_f", itemId: "it_f", edition: null, audioLanguage: "de", versions: [v] }] };
  const me = { id: "pr_01kav9ft00b9d5mpjtb9d5mpjt", name: "Me" };
  const who = (profile: typeof me | null) => ({
    personId: "us_01kav9ft00b9d5mpjtb9d5mpjt",
    personName: "Me",
    profile,
    deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpjt",
    viewer: {} as Viewer,
  });
  const stopAt = async (positionMs: number | null, profile: typeof me | null = me) => {
    const s = await p.create(
      who(profile),
      { itemId: "it_f", deviceProfile: { platform: "web" } as DeviceProfile },
      "web",
    );
    if (positionMs !== null)
      await p.heartbeat(who(profile).personId, s.id, { positionMs, paused: false, buffering: false, events: [] });
    await p.end(who(profile).personId, s.id);
    const queued = await k.db.db.select().from(job).where(eq(job.kind, "transcode.frame"));
    return queued.filter((j) => j.state === "queued");
  };
  const finish = async (j: { id: string }) => {
    const c = await jobs.claim({ kinds: ["transcode.frame"], by: "w" });
    if (!c || c.id !== j.id) throw new Error("claimed another job");
    mkdirSync(outputDir(cache, c.id, c.attempt), { recursive: true });
    writeFileSync(join(outputDir(cache, c.id, c.attempt), "frame.jpg"), `jpeg ${c.id}`);
    await jobs.complete(c.id, c.attempt, null);
    await p.jobFinished(c.id);
  };

  // Nothing to resume: a start, a stop near the end, a guest.
  expect(await stopAt(4_000)).toHaveLength(0);
  expect(await stopAt(1_790_000)).toHaveLength(0);
  expect(await stopAt(600_000, null)).toHaveLength(0);

  const [first] = await stopAt(123_000);
  expect(first).toMatchObject({
    dedupeKey: "it_f@12",
    payload: { kind: "frame", atS: 120, source: { path: expect.any(String) } },
  });
  expect(p.frameUrl("it_f", 123_000)).toBeNull(); // not made yet
  if (first) await finish(first);
  const url = p.frameUrl("it_f", 123_000);
  expect(url).toMatch(/\/frame\/it_f\/12\.jpg$/);
  expect(p.frameUrl("it_f", 140_000)).toBe(url); // within 30 s
  expect(p.frameUrl("it_f", 400_000)).toBeNull(); // another profile's far position: no frame
  expect(await Bun.file(join(cache, "frames", "it_f", "12.jpg")).text()).toContain("jpeg");
  expect((await p.frame("it_f", "12.jpg")).status).toBe(200);
  expect((await p.frame("it_f", "../12.jpg")).status).toBe(404);
  expect((await p.frame("it_f", "99.jpg")).status).toBe(404);
  // The same stop again queues nothing: the frame is there.
  expect(await stopAt(121_000)).toHaveLength(0);

  // A newer stop replaces the old frame.
  const [second] = await stopAt(400_000);
  expect(second).toMatchObject({ dedupeKey: "it_f@40" });
  if (second) await finish(second);
  expect(readdirSync(join(cache, "frames", "it_f"))).toEqual(["40.jpg"]);
  expect(p.frameUrl("it_f", 123_000)).toBeNull();
  expect(p.frameUrl("it_f", 401_000)).toMatch(/\/40\.jpg$/);
}, 30_000);
