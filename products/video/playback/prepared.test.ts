// Prepared versions (spec.md "Prepared versions") with the real decide() and the reference C1 profile: a DTS 7.1
// film plays as direct stream and queues a prepare job; once written it plays directly from the cache; browsers keep
// the source; the cache limit keeps oversized sources out and the LRU drops a prepared file nobody plays.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Version } from "@catodi/files";
import { BACKGROUND, createJobs, job, jobState } from "@catodi/jobs";
import { createLogger } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import { decide } from "@catodi/playback-decision";
import { reference } from "@catodi/playback-decision/reference";
import { createShare, shareKey } from "@catodi/share";
import { testDb } from "@catodi/testdb";
import { outputDir, PrepareSpec } from "@catodi/transcode";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Viewer } from "../catalog/index.ts";
import { mountMedia } from "./index.ts";
import { type Caller, createPlayback, type WorkerFacts } from "./playback.ts";
import { MP4, preparedOf } from "./prepared.ts";
import { derivedFile, playbackExtract, playbackKeyframes, playbackSession } from "./schema.ts";

const db = await testDb({ playbackSession, playbackExtract, playbackKeyframes, derivedFile, job, jobState, event });
const tmp = mkdtempSync(join(tmpdir(), "catodi-prepared-"));
afterAll(async () => {
  await db.drop();
  rmSync(tmp, { recursive: true, force: true });
});

const clock = Date.parse("2026-11-25T20:00:00Z");
const now = () => clock;
const log = createLogger("error", () => {});
const events = createEvents({ db, log, now });
const kinds = ["live", "prepare", "subtitles", "trickplay", "keyframes"].map((k) => [`transcode.${k}`, {}] as const);
const jobs = createJobs({ db, events, log, kinds: new Map(kinds), now });

const media = join(tmp, "media");
const cache = join(tmp, "cache");
mkdirSync(media);
writeFileSync(join(media, "film.mkv"), Buffer.alloc(4000, 1));

const stream = (o: Partial<Version["streams"][number]>): Version["streams"][number] => ({
  index: 0,
  kind: "video",
  codec: "h264",
  language: null,
  title: null,
  default: false,
  forced: false,
  hearingImpaired: false,
  channels: null,
  width: null,
  height: null,
  hdr: null,
  dvProfile: null,
  bitDepth: null,
  profile: null,
  level: null,
  interlaced: false,
  external: false,
  ...o,
});
/** A 4K HDR10 remux with DTS-HD MA 7.1 in German, AC-3 5.1 in English and a text subtitle. */
const film: Version = {
  id: "mf_01kav9ft00b9d5mpjtb9d5mpjt",
  libraryId: "lb_01kav9ft00b9d5mpjtb9d5mpjt",
  itemId: "it_01kav9ft00b9d5mpjtb9d5mpjt",
  path: "film.mkv",
  folder: null,
  size: 4000,
  container: "matroska,webm",
  durationMs: 600_000,
  bitrateKbps: 40_000,
  edition: null,
  streams: [
    stream({ codec: "hevc", width: 3840, height: 2160, bitDepth: 10, hdr: "hdr10", profile: "Main 10", level: 153 }),
    stream({ index: 1, kind: "audio", codec: "dts", profile: "DTS-HD MA", language: "de", channels: 8, default: true }),
    stream({ index: 2, kind: "audio", codec: "ac3", language: "en", channels: 6 }),
    stream({ index: 3, kind: "subtitle", codec: "subrip", language: "de" }),
  ],
  missingSince: null,
  addedAt: "2026-11-24T10:00:00Z",
};
let version = film;
/** More versions of the copy, after `version`. */
let others: Version[] = [];
let limit = 1_000_000;

const p = createPlayback({
  db,
  events,
  jobs,
  audit: { record: async () => {} },
  catalog: {
    copies: async () => [
      { id: "cp_de", itemId: version.itemId ?? "", edition: null, audioLanguage: "de", versions: [version, ...others] },
    ],
  },
  library: async () => ({ paths: [media] }),
  version: async (id) => [version, ...others].find((v) => v.id === id),
  probeOf: async () => ({ path: "", probed: true, error: null }),
  workers: async (): Promise<WorkerFacts[]> => [
    {
      id: "wk_01kav9ft00b9d5mpjtb9d5mpjt",
      name: "arc",
      capabilities: { backend: "vaapi", encode: ["h264", "hevc"], tonemap: ["hdr10"] },
      lastSeenAt: new Date(clock).toISOString(),
    },
  ],
  state: {
    defaults: async (_p, _i, _c, copyId) => ({ copyId: copyId ?? "cp_de", subtitle: null }),
    progress: async () => {},
    remember: async () => {},
    markers: async () => [],
  },
  reports: { open: async () => {}, events: async () => ({ kept: false }), close: async () => {} },
  share: createShare(shareKey(tmp), now),
  cache,
  cacheLimit: () => limit,
  decide,
  log,
  now,
});
const app = new Hono();
mountMedia(app, createShare(shareKey(tmp), now), () => p);
await db.db.insert(playbackKeyframes).values({ fileId: film.id, timesMs: [0, 2000, 4000, 6000] });

const caller: Caller = {
  personId: "us_01kav9ft00b9d5mpjtb9d5mpjt",
  personName: "Max",
  profile: { id: "pr_01kav9ft00b9d5mpjtb9d5mpjt", name: "Max" },
  deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpjt",
  viewer: {} as Viewer,
};
const play = (device: "c1" | "chrome") =>
  p.create(caller, { itemId: film.itemId ?? "", deviceProfile: reference(device) }, device);
const prepares = () => db.db.select().from(job).where(eq(job.kind, "transcode.prepare"));

/** Runs the prepare job like a worker: claims it, writes `prepared.mp4` and completes. */
async function runPrepare(content = Buffer.alloc(3000, 7)) {
  const c = await jobs.claim({ kinds: ["transcode.prepare"], by: "wk_x" });
  if (!c) throw new Error("nothing to prepare");
  const dir = outputDir(cache, c.id, c.attempt);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "prepared.mp4"), content);
  await jobs.complete(c.id, c.attempt);
  return c;
}

test("the prepared version: video copied, DTS and TrueHD to E-AC-3 (at most 5.1), TV-safe tracks copied, as MP4", () => {
  const prep = preparedOf(film);
  expect(prep).not.toBeNull();
  expect(PrepareSpec.safeParse({ ...prep?.spec, source: { path: "/m/film.mkv" } }).success).toBe(true);
  expect(prep?.spec.video).toEqual({ copy: true });
  expect(prep?.spec.audio).toEqual([
    { track: 0, codec: "eac3", channels: 6, bitrateKbps: 640 },
    { track: 1, copy: true },
  ]);
  expect(prep?.spec.sourceVideo).toMatchObject({ codec: "hevc", bitDepth: 10, hdr: "hdr10" });
  expect(prep?.version.container).toBe(MP4);
  expect(prep?.version.streams.map((s) => [s.kind, s.codec, s.channels, s.language])).toEqual([
    ["video", "hevc", null, null],
    ["audio", "eac3", 6, "de"],
    ["audio", "ac3", 6, "en"],
  ]);
  // A stereo TrueHD track gets stereo E-AC-3 at the stereo rate.
  const stereo = {
    ...film,
    streams: [film.streams[0], stream({ index: 1, kind: "audio", codec: "truehd", channels: 2 })],
  };
  expect(preparedOf(stereo as Version)?.spec.audio).toEqual([
    { track: 0, codec: "eac3", channels: 2, bitrateKbps: 224 },
  ]);
  // Nothing to change: every track is TV-safe already, or there is no sound or no video.
  expect(preparedOf({ ...film, streams: [film.streams[0], film.streams[2]] as Version["streams"] })).toBeNull();
  expect(preparedOf({ ...film, streams: [film.streams[0]] as Version["streams"] })).toBeNull();
  expect(preparedOf({ ...film, streams: [film.streams[1]] as Version["streams"] })).toBeNull();
  // A replaced file (another size) is another prepared version.
  expect(preparedOf({ ...film, size: 4001 })?.id).not.toBe(prep?.id);
});

test("another sound track: written first and default, its own prepared file, played directly only for that choice", () => {
  const de = preparedOf(film);
  const en = preparedOf(film, 1);
  if (!de || !en) throw new Error("no prepared version");
  expect(en.id).not.toBe(de.id);
  // The file: the chosen track first (a TV plays the first, default track); decide() sees the source's order.
  expect(en.spec.audio).toEqual([
    { track: 1, copy: true },
    { track: 0, codec: "eac3", channels: 6, bitrateKbps: 640 },
  ]);
  expect(en.version.streams.filter((s) => s.kind === "audio").map((s) => [s.language, s.default])).toEqual([
    ["de", false],
    ["en", true],
  ]);
  const lims = { encode: ["h264" as const], tonemap: [], dv5: false, audioTrack: 1, subtitle: null };
  const src = { ...film, keyframes: true };
  // The prepared file of the other track never plays directly for English: the TV would play German.
  expect(decide([src, de.version], reference("c1"), lims).versionId).toBe(film.id);
  expect(decide([src, en.version], reference("c1"), lims)).toMatchObject({ mode: "direct-play", versionId: en.id });
});

test("decide(): the C1 plays the prepared DTS film directly, the source only as a direct stream; Chrome neither", () => {
  const prep = preparedOf(film);
  if (!prep) throw new Error("no prepared version");
  const limits = {
    encode: ["h264", "hevc"] as const,
    tonemap: ["hdr10"] as const,
    dv5: false,
    audioTrack: 0,
    subtitle: null,
  };
  const lims = { ...limits, encode: [...limits.encode], tonemap: [...limits.tonemap] };
  const src = { ...film, keyframes: true };
  expect(decide([src], reference("c1"), lims)).toMatchObject({ mode: "direct-stream" });
  expect(decide([src, prep.version], reference("c1"), lims)).toMatchObject({ mode: "direct-play", versionId: prep.id });
  // Chrome decodes no Dolby sound: the prepared file does not play more directly there, so the source stays.
  expect(decide([src, prep.version], reference("chrome"), lims).versionId).toBe(film.id);
  // TrueHD 7.1 (dropped by the webOS 6 quirk) is prepared the same way.
  const truehd = {
    ...film,
    streams: film.streams.map((s) => (s.codec === "dts" ? { ...s, codec: "truehd", profile: null } : s)),
  };
  const tp = preparedOf(truehd);
  expect(tp && decide([{ ...truehd, keyframes: true }, tp.version], reference("c1"), lims).mode).toBe("direct-play");
});

test("sessions: the first C1 session streams and queues one prepare job; once written the C1 plays it directly", async () => {
  const first = await play("c1");
  expect(first.mode).toBe("direct-stream");
  expect(first.versionId).toBe(film.id);
  const [queued] = await prepares();
  expect(queued?.payload).toMatchObject({
    kind: "prepare",
    source: { path: join(media, "film.mkv") },
    video: { copy: true },
    audio: [
      { track: 0, codec: "eac3", channels: 6 },
      { track: 1, copy: true },
    ],
    container: "mp4",
  });
  // A second session while it is queued, and a browser, add no job.
  expect((await play("c1")).mode).toBe("direct-stream");
  expect((await play("chrome")).mode).not.toBe("direct-play");
  expect(await prepares()).toHaveLength(1);

  const c = await runPrepare();
  const s = await play("c1");
  expect(s.mode).toBe("direct-play");
  expect(s.versionId).toBe(film.id);
  expect(s.audio.find((a) => a.selected)?.language).toBe("de");
  const [row] = await db.db.select().from(playbackSession).where(eq(playbackSession.id, s.id));
  expect(row?.preparedJob).toBe(c.id);
  const res = await app.request(s.url, { headers: { range: "bytes=0-9" } });
  expect(res.status).toBe(206);
  expect(res.headers.get("content-type")).toBe("video/mp4");
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(10).fill(7));
  // The browser still gets the source.
  const web = await play("chrome");
  const [webRow] = await db.db.select().from(playbackSession).where(eq(playbackSession.id, web.id));
  expect(webRow?.preparedJob).toBeNull();

  // Cache limit: held while a session plays it, evicted once none does; the next C1 session queues it again.
  limit = 100;
  expect(await p.evictNow()).not.toContain(c.id);
  await db.db.update(playbackSession).set({ endedAt: new Date(clock) });
  expect(await p.evictNow()).toContain(c.id);
  expect((await app.request(s.url)).status).toBe(404);
  limit = 1_000_000;
  expect((await play("c1")).mode).toBe("direct-stream");
  expect((await prepares()).filter((j) => j.state === "queued")).toHaveLength(1);
  const again = await runPrepare();
  expect((await db.db.select().from(derivedFile))[0]).toMatchObject({
    derivedFrom: film.id,
    origin: "prepared",
    jobId: again.id,
  });
  expect((await play("c1")).mode).toBe("direct-play");
});

test("a prepare waits while someone plays: it reads the whole file the stream reads from", async () => {
  await db.db.delete(job);
  await db.db.delete(derivedFile);
  await play("c1");
  expect((await prepares()).map((j) => j.state)).toEqual(["queued"]);
  // What core.workers claims with while a session is open (`busy`).
  expect(await p.playing()).toBe(true);
  expect(await jobs.claim({ kinds: ["transcode.prepare"], by: "wk_x", below: BACKGROUND })).toBeNull();
  await runPrepare();
});

test("a prepared file with an empty hvcC is made again, once; a whole one plays directly", async () => {
  await db.db.delete(job);
  await db.db.delete(derivedFile);
  const mp4 = (hvcC: string) => {
    const box = Buffer.concat([Buffer.alloc(4), Buffer.from(`hvcC${hvcC}`)]);
    box.writeUInt32BE(box.length);
    return Buffer.concat([Buffer.alloc(300, 7), box, Buffer.alloc(300, 7)]);
  };
  await play("c1");
  await runPrepare(mp4(""));
  expect((await play("c1")).mode).toBe("direct-stream");
  expect((await prepares()).filter((j) => j.state === "queued")).toHaveLength(1);
  await runPrepare(mp4("\u0001setup"));
  expect((await play("c1")).mode).toBe("direct-play");
  // A worker without the fix writes it empty again: the film streams, no endless remakes.
  const [row] = await db.db.select().from(derivedFile);
  const done = (await prepares()).find((j) => j.id === row?.jobId);
  writeFileSync(join(outputDir(cache, done?.id ?? "", done?.attempt ?? 0), "prepared.mp4"), mp4(""));
  expect((await play("c1")).mode).toBe("direct-stream");
  expect((await prepares()).filter((j) => j.state === "queued")).toHaveLength(0);
});

test("a source larger than half the cache gets no prepared version; a failed prepare is not retried", async () => {
  await db.db.delete(job);
  await db.db.delete(derivedFile);
  limit = 7000;
  expect((await play("c1")).mode).toBe("direct-stream");
  expect(await prepares()).toHaveLength(0);
  limit = 1_000_000;
  version = { ...film, size: 4001 };
  await play("c1");
  const c = await jobs.claim({ kinds: ["transcode.prepare"], by: "wk_x" });
  if (!c) throw new Error("nothing queued");
  await jobs.fail(c.id, c.attempt, { code: "prepare.failed", retryable: false });
  expect((await play("c1")).mode).toBe("direct-stream");
  expect(await prepares()).toHaveLength(1);
  version = film;
});

test("an audio switch on the C1 leaves the prepared German file: English streams alone and queues no copy", async () => {
  await db.db.delete(job);
  await db.db.delete(derivedFile);
  await play("c1");
  await runPrepare();
  const s = await play("c1");
  expect(s.mode).toBe("direct-play");
  // Before: the switch kept the same file and URL, so the TV went on playing the German first track.
  const en = await p.switchTracks(caller.personId, s.id, { audio: 2, positionMs: 60_000 });
  expect(en.mode).toBe("direct-stream");
  expect(en.url).not.toBe(s.url);
  expect(en.audio.find((a) => a.selected)?.language).toBe("en");
  const [row] = await db.db.select().from(playbackSession).where(eq(playbackSession.id, s.id));
  expect(row?.preparedJob).toBeNull();
  expect(row?.target).toMatchObject({ audio: { track: 1, copy: true } });
  // A switch queues no file of its own: a person trying every track of a big remux would fill the cache with
  // full copies nobody plays again (the next start takes the copy's language).
  expect((await prepares()).filter((j) => j.state === "queued")).toEqual([]);
  // Back to German: the German prepared file again, on its own URL.
  const de = await p.switchTracks(caller.personId, s.id, { audio: 1, positionMs: 60_000 });
  expect(de.mode).toBe("direct-play");
  expect(de.url).not.toBe(en.url);
  await p.end(caller.personId, s.id);
});

test("two versions with the sounds in another order: the direct-played one plays the chosen language", async () => {
  // German is the copy's language. The FLV (no TV plays it as it is) lists it second and default; the MP4 lists it first, with English
  // second and default. Counted by the FLV's order (track 1), the MP4's track 1 is its own English one: before,
  // the C1 played the MP4 directly and the person heard English under a German menu.
  const avi: Version = {
    ...film,
    id: "mf_01kav9ft00b9d5mpjtb9d5mpja",
    path: "a.avi",
    container: "flv",
    bitrateKbps: 8000,
    streams: [
      stream({ codec: "h264", width: 1920, height: 1080, bitDepth: 8, profile: "High", level: 41 }),
      stream({ index: 1, kind: "audio", codec: "aac", language: "en", channels: 2 }),
      stream({ index: 2, kind: "audio", codec: "aac", language: "de", channels: 2, default: true }),
    ],
  };
  const mp4: Version = {
    ...avi,
    id: "mf_01kav9ft00b9d5mpjtb9d5mpjb",
    path: "b.mp4",
    container: MP4,
    streams: [
      avi.streams[0] as Version["streams"][number],
      stream({ index: 1, kind: "audio", codec: "aac", language: "de", channels: 2 }),
      stream({ index: 2, kind: "audio", codec: "aac", language: "en", channels: 2, default: true }),
    ],
  };
  writeFileSync(join(media, "a.avi"), Buffer.alloc(100, 1));
  writeFileSync(join(media, "b.mp4"), Buffer.alloc(100, 1));
  version = avi;
  others = [mp4];
  try {
    const s = await play("c1");
    expect(s.audio.find((a) => a.selected)?.language).toBe("de");
    const [row] = await db.db.select().from(playbackSession).where(eq(playbackSession.id, s.id));
    // Either the MP4 streamed with its German track, or a file whose own track is German played directly.
    if (s.mode === "direct-play") {
      const v = [avi, mp4].find((x) => x.id === row?.versionId);
      const sounds = v?.streams.filter((x) => x.kind === "audio") ?? [];
      expect((sounds.find((x) => x.default) ?? sounds[0])?.language).toBe("de");
    } else expect(row?.target).toMatchObject({ audio: { track: row?.versionId === mp4.id ? 0 : 1 } });
    await p.end(caller.personId, s.id);
  } finally {
    version = film;
    others = [];
  }
});
