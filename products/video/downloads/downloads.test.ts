// Downloads on a real Postgres schema and the real job queue, with fakes for the catalogue, state and playback:
// the fingerprint, the copy rule, shared files, states from the job, ranges with If-Range, access checked again on
// every file request, the prune and the cache hold, season asks and the refusals.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Version } from "@catodi/files";
import { person } from "@catodi/identity";
import { createJobs, job, jobState } from "@catodi/jobs";
import { createLogger, Problem } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import { testDb } from "@catodi/testdb";
import { outputDir, type PrepareSpec } from "@catodi/transcode";
import type { Viewer } from "../catalog/index.ts";
import { catalogErrors } from "../catalog/index.ts";
import { playbackErrors } from "../playback/playback.ts";
import {
  type Caller,
  createDownloads,
  etagOf,
  fingerprint,
  KEEP_MS,
  PREPARE,
  pickAudio,
  pickSubtitles,
  prepareSpec,
  videoFits,
} from "./downloads.ts";
import { download, downloadFile } from "./schema.ts";

const db = await testDb({ person, download, downloadFile, job, jobState, event });
const tmp = mkdtempSync(join(tmpdir(), "catodi-downloads-"));
afterAll(async () => {
  await db.drop();
  rmSync(tmp, { recursive: true, force: true });
});

let clock = Date.parse("2026-11-24T20:00:00Z");
const now = () => clock;
const log = createLogger("error", () => {});
const events = createEvents({ db, log, now });
const emitted: { type: string; audience: string }[] = [];
const jobs = createJobs({ db, events, log, kinds: new Map([[PREPARE, {}]]), now });

const media = join(tmp, "media");
const cache = join(tmp, "cache");
mkdirSync(media);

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
  width: 1920,
  height: 1080,
  hdr: "sdr",
  dvProfile: null,
  bitDepth: 8,
  profile: null,
  level: null,
  interlaced: false,
  external: false,
  ...o,
});
const v = (id: string, o: Partial<Version> = {}): Version => ({
  id,
  libraryId: "lb_01kav9ft00b9d5mpjtb9d5mpjt",
  itemId: `it_${id.slice(3)}`,
  path: `${id}.mkv`,
  folder: null,
  size: 2048,
  container: "matroska",
  durationMs: 600_000,
  bitrateKbps: 12_000,
  edition: null,
  streams: [
    stream({ index: 0, hdr: "hdr10", codec: "hevc", bitDepth: 10, width: 3840, height: 2160 }),
    stream({ index: 1, kind: "audio", codec: "ac3", language: "de", channels: 6, default: true }),
    stream({ index: 2, kind: "audio", codec: "aac", language: "en", channels: 2, title: "Director's commentary" }),
    stream({ index: 3, kind: "audio", codec: "aac", language: "en", channels: 2 }),
    stream({ index: 4, kind: "subtitle", codec: "subrip", language: "de", forced: true }),
    stream({ index: 5, kind: "subtitle", codec: "subrip", language: "de" }),
    stream({ index: 6, kind: "subtitle", codec: "hdmv_pgs_subtitle", language: "en" }),
  ],
  missingSince: null,
  addedAt: "2026-11-24T10:00:00Z",
  ...o,
});
const film = v("mf_01kav9ft00b9d5mpjtb9d5mpj1");
const episodes = [v("mf_01kav9ft00b9d5mpjtb9d5mpj2"), v("mf_01kav9ft00b9d5mpjtb9d5mpj3")];
const all = [film, ...episodes];
for (const x of all) writeFileSync(join(media, x.path), Buffer.alloc(x.size, 7));
const itemOf = (x: Version) => x.itemId ?? "";

const viewer = (personId: string): Viewer =>
  ({ personId, libraries: null, kidsMaxAge: null, textLangs: [], audioLangs: [], chips: [] }) as unknown as Viewer;
const ann: Caller = { personId: "us_ann", profileId: "pr_ann", viewer: viewer("us_ann"), canDownload: true };
const bob: Caller = { personId: "us_bob", profileId: "pr_bob", viewer: viewer("us_bob"), canDownload: true };
/** Items a person cannot see any more (a library taken away). */
const hidden = new Set<string>();
let subtitles: Map<number, string> | null = new Map();
let cacheBytes = 1e12;
let full = false;
/** The library's language, so the copy's. */
let copyLang = "de";

const dl = createDownloads({
  db,
  events: {
    emit: async (tx, e) => {
      emitted.push({ type: e.type, audience: e.audience });
      await events.emit(tx, e);
    },
  },
  jobs,
  catalog: {
    copies: async (vw, itemId) => {
      if (hidden.has(`${vw.personId}:${itemId}`)) throw new Problem(catalogErrors.notFound);
      const x = all.find((a) => a.itemId === itemId);
      if (!x) throw new Problem(catalogErrors.notFound);
      return [{ id: `cp_${x.id.slice(3)}`, itemId, edition: null, audioLanguage: copyLang, versions: [x] }];
    },
  },
  state: { defaults: async (_p, _i, copies, copyId) => ({ copyId: copyId ?? copies[0]?.id ?? "", subtitle: null }) },
  version: async (id) => all.find((x) => x.id === id),
  libraryLanguage: async () => copyLang,
  playback: {
    path: async (x) => {
      const p = join(media, x.path);
      if (!(await Bun.file(p).exists())) throw new Problem(catalogErrors.notFound);
      return p;
    },
    cacheBytes: () => cacheBytes,
    requireSpace: async () => {
      if (full) throw new Problem(playbackErrors.noSpace);
    },
    subtitleFiles: async () => subtitles,
  },
  cache,
  now,
});

beforeEach(async () => {
  await db.db.delete(download);
  await db.db.delete(downloadFile);
  await db.db.delete(job);
  hidden.clear();
  subtitles = new Map();
  cacheBytes = 1e12;
  full = false;
  copyLang = "de";
  emitted.length = 0;
});
for (const id of ["us_ann", "us_bob"])
  await db.db.insert(person).values({ id, name: id, language: "de", createdAt: new Date(clock) });

const ask = (c: Caller, o: Partial<Parameters<typeof dl.create>[1]> = {}) =>
  dl.create(c, { items: [itemOf(film)], preset: "hd", audio: ["de"], subtitles: [], ...o });
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof Problem ? e.def.code : String(e);
  }
};

/** Runs the prepare job like a worker: claims, writes `prepared.mp4` and completes. */
async function prepare(bytes = 1000) {
  const c = await jobs.claim({ kinds: [PREPARE], by: "wk_x" });
  if (!c) throw new Error("nothing to prepare");
  await dl.jobChanged(c.id);
  await jobs.heartbeat(c.id, c.attempt, { done: 150, total: 600 });
  const mid = (await dl.list(ann))[0];
  const dir = outputDir(cache, c.id, c.attempt);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "prepared.mp4"), Buffer.from(Array.from({ length: bytes }, (_, i) => i % 256)));
  await jobs.complete(c.id, c.attempt);
  await dl.jobChanged(c.id);
  return { claim: c, mid };
}

test("the fingerprint: audio order matters, subtitle order does not, a replaced file is a new one", () => {
  const f = {
    versionId: film.id,
    size: 10,
    mtimeMs: 1000.7,
    preset: "hd" as const,
    audio: [1, 3],
    subtitles: [5, 4],
  };
  expect(fingerprint(f)).toBe(fingerprint({ ...f, subtitles: [4, 5], mtimeMs: 1000 }));
  expect(fingerprint(f)).not.toBe(fingerprint({ ...f, audio: [3, 1] }));
  expect(fingerprint(f)).not.toBe(fingerprint({ ...f, size: 11 }));
  expect(fingerprint(f)).not.toBe(fingerprint({ ...f, mtimeMs: 2000 }));
  expect(fingerprint(f)).not.toBe(fingerprint({ ...f, preset: "sd" }));
});

test("the copy rule: copied when it fits, encoded when HDR, 10-bit, too tall or too fast", () => {
  const sdr720 = v("mf_x", {
    bitrateKbps: 2500,
    streams: [stream({ width: 1280, height: 720 }), stream({ index: 1, kind: "audio", codec: "aac", channels: 2 })],
  });
  expect(videoFits(sdr720, "hd")).toBe(true);
  const changed = (s: Partial<Version["streams"][number]>, o: Partial<Version> = {}) =>
    v("mf_x", { ...sdr720, ...o, streams: [stream({ width: 1280, height: 720, ...s }), ...sdr720.streams.slice(1)] });
  expect(videoFits(changed({ hdr: "hdr10" }), "hd")).toBe(false);
  expect(videoFits(changed({ bitDepth: 10 }), "hd")).toBe(false);
  expect(videoFits(changed({}), "sd")).toBe(false); // 720 lines > 480
  expect(videoFits(changed({}, { bitrateKbps: 9000 }), "hd")).toBe(false);
  expect(videoFits(changed({ codec: "hevc" }), "lower")).toBe(false);

  const spec: PrepareSpec = prepareSpec(film, "/m/f.mkv", "hd", pickAudio(film, ["de", "en"]));
  expect(spec.video).toEqual({
    codec: "h264",
    width: 1280,
    height: 720,
    bitrateKbps: 3000,
    tonemap: true,
    deinterlace: false,
  });
  expect(spec.sourceVideo).toMatchObject({ codec: "hevc", bitDepth: 10, hdr: "hdr10" });
  // AC-3 5.1 is encoded to AAC stereo; the English AAC stereo (not the commentary) is copied.
  expect(spec.audio).toEqual([
    { track: 0, codec: "aac", channels: 2, bitrateKbps: 160 },
    { track: 2, copy: true },
  ]);
  expect(prepareSpec(sdr720, "/m/s.mkv", "hd", pickAudio(sdr720, [""])).video).toEqual({ copy: true });
  // Cover art listed first is not the picture: the same spec as without it (decide's rule).
  const cover = stream({ index: 9, codec: "mjpeg", width: 600, height: 900 });
  const covered = v(film.id, { streams: [cover, ...film.streams] });
  expect(prepareSpec(covered, "/m/f.mkv", "hd", pickAudio(covered, ["de", "en"]))).toEqual(spec);
});

test("options: the presets a title's files make sense for, in order, with sizes summed over the items", async () => {
  // film: 2160 lines, 600 s, 2048 bytes (so about 27 kbit/s: lower saves nothing). HD and SD re-encode it, but never
  // above the file's own bitrate (owner, 13 Dec 2026), so their sizes are the file's.
  expect(await dl.options(ann, [itemOf(film)])).toEqual({
    options: [
      { preset: "original", bytes: 2048 },
      { preset: "hd", bytes: 2048 },
      { preset: "sd", bytes: 2048 },
    ],
    // The text subtitles only (AND-7: a language the files lack was offered): the PGS "en" never goes with a download.
    subtitles: ["de"],
  });
  // A season: summed over its episodes; an item asked twice counts once.
  expect((await dl.options(ann, [...episodes.map(itemOf), itemOf(episodes[0] as Version)])).options).toEqual([
    { preset: "original", bytes: 4096 },
    { preset: "hd", bytes: 4096 },
    { preset: "sd", bytes: 4096 },
  ]);
  expect(await code(dl.options({ ...ann, canDownload: false }, [itemOf(film)]))).toBe("download.not-allowed");
  expect(await code(dl.options(ann, episodes.map(itemOf), "cp_x"))).toBe("server.invalid-input");
});

test("tracks: no commentary, languages the file lacks are skipped, image subtitles never", () => {
  expect(pickAudio(film, ["en", "fr", "de"]).map((s) => s.index)).toEqual([3, 1]);
  expect(pickSubtitles(film, ["de", "en"], null).map((s) => s.index)).toEqual([5]);
  expect(pickSubtitles(film, ["de"], { forced: true, hearingImpaired: false }).map((s) => s.index)).toEqual([4]);
});

test("an untagged audio track speaks the copy's language (an AVI in an Italian library)", () => {
  const avi = v("mf_01kav9ft00b9d5mpjtb9d5mpj9", {
    streams: [stream({ index: 0, codec: "mpeg4" }), stream({ index: 1, kind: "audio", codec: "mp3", language: null })],
  });
  expect(pickAudio(avi, ["it"], "it").map((s) => s.index)).toEqual([1]);
  expect(pickAudio(avi, ["en"], "it")).toEqual([]);
  expect(pickAudio(avi, ["it"])).toEqual([]);
});

test("lower encodes at no more than the source's bitrate (Pingu: never bigger than Original)", () => {
  const pingu = v("mf_01kav9ft00b9d5mpjtb9d5mpj8", {
    path: "pingu.avi",
    container: "avi",
    size: 52_449_280,
    durationMs: 324_520,
    bitrateKbps: 1293,
    streams: [
      stream({ index: 0, codec: "mpeg4", width: 576, height: 432 }),
      stream({ index: 1, kind: "audio", codec: "mp3", language: null, channels: 2 }),
    ],
  });
  const spec = prepareSpec(pingu, "/m/pingu.avi", "lower", pickAudio(pingu, ["it"], "it"));
  expect(spec.video).toMatchObject({ codec: "h264", height: 432, bitrateKbps: 1101 });
  expect(spec.audio).toEqual([{ track: 0, codec: "aac", channels: 2, bitrateKbps: 192 }]);
});

test("the record names an untagged audio track by the copy's language, not und", async () => {
  const untagged = (l: string | null) =>
    film.streams.map((s) => (s.kind === "audio" && s.index === 1 ? { ...s, language: l } : s));
  copyLang = "it";
  for (const l of [null, "und"]) {
    film.streams = untagged(l);
    try {
      const [o] = await ask(ann, { preset: "original" });
      expect(o?.audio.map((x) => x.lang)).toEqual(["it", "en", "en"]);
      const [p] = await ask(ann, { preset: "hd", audio: ["it"] });
      expect(p?.audio).toEqual([{ lang: "it", default: true }]);
    } finally {
      film.streams = untagged("de");
    }
  }
});

test("two people share one prepared file; it lives until the last download of it goes", async () => {
  const [a] = await ask(ann);
  const [b] = await ask(bob);
  expect(a?.state).toBe("queued");
  expect(a?.queuePosition).toBe(1);
  expect(a?.estimateBytes).toBe(2048); // never above the (tiny) file's own bitrate
  expect(await db.db.select().from(downloadFile)).toHaveLength(1);
  expect(await db.db.select().from(job)).toHaveLength(1);
  // Asking again returns the same download.
  expect((await ask(ann))[0]?.id).toBe(a?.id);
  expect(emitted.filter((e) => e.type === "download.changed").map((e) => e.audience)).toContain("us_bob");

  await dl.remove(ann, a?.id ?? "");
  expect(await db.db.select().from(downloadFile)).toHaveLength(1);
  expect(await code(dl.get(ann, a?.id ?? ""))).toBe("download.not-found");
  await dl.remove(bob, b?.id ?? "");
  expect(await db.db.select().from(downloadFile)).toHaveLength(0);
  expect((await db.db.select().from(job))[0]?.state).toBe("cancelled");
});

test("states follow the job: queued, preparing with progress, ready once the MP4 and the subtitles exist", async () => {
  subtitles = null; // the extraction still runs
  const [a] = await ask(ann, { subtitles: ["de"] });
  const { claim, mid } = await prepare(1000);
  expect(mid?.state).toBe("preparing");
  expect(mid?.progress).toBe(0.25);
  expect((await dl.get(ann, a?.id ?? "")).state).toBe("preparing");
  expect(await code(dl.subtitle(ann, a?.id ?? "", 0))).toBe("download.not-ready");
  const vtt = join(tmp, "sub_1.vtt");
  writeFileSync(vtt, "WEBVTT\n\n00:01.000 --> 00:02.000\nHallo\n");
  subtitles = new Map([[5, vtt]]);
  const ready = await dl.get(ann, a?.id ?? "");
  expect(ready).toMatchObject({
    state: "ready",
    progress: null,
    error: null,
    subtitles: [{ lang: "de", forced: false }],
  });
  expect(ready.file).toMatchObject({ bytes: 1000, container: "mp4", url: `/api/v1/downloads/${a?.id}/file` });
  expect(await (await dl.subtitle(ann, a?.id ?? "", 0)).text()).toContain("Hallo");
  expect(await dl.held()).toEqual([claim.id]);
});

test("a failed job fails the download; asking again queues it again", async () => {
  const [a] = await ask(ann);
  const c = await jobs.claim({ kinds: [PREPARE], by: "wk_x" });
  await jobs.fail(c?.id ?? "", c?.attempt ?? 1, { code: "transcode.ffmpeg-failed", retryable: false });
  await dl.jobChanged(c?.id ?? "");
  expect(await dl.get(ann, a?.id ?? "")).toMatchObject({ state: "failed", error: "prepare-failed" });
  const [again] = await ask(ann);
  expect(again).toMatchObject({ id: a?.id, state: "queued", error: null });
});

test("ranges per RFC 9110: 206, 416, a stale If-Range gives the whole file", async () => {
  const [a] = await ask(ann);
  await prepare(1000);
  const id = a?.id ?? "";
  const whole = await dl.file(ann, id, {});
  expect(whole.status).toBe(200);
  expect(whole.headers.get("content-type")).toBe("video/mp4");
  const etag = whole.headers.get("etag") ?? "";
  expect(etag).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/);
  const part = await dl.file(ann, id, { range: "bytes=100-199", ifRange: etag });
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe("bytes 100-199/1000");
  expect(new Uint8Array(await part.arrayBuffer())[0]).toBe(100);
  expect((await dl.file(ann, id, { range: "bytes=5000-" })).status).toBe(416);
  const stale = await dl.file(ann, id, { range: "bytes=100-199", ifRange: '"0-0"' });
  expect(stale.status).toBe(200);
  expect(stale.headers.get("content-length")).toBe("1000");
});

test("access is checked on every file request: flag off, library removed, another person: 404", async () => {
  const [a] = await ask(ann);
  await prepare();
  const id = a?.id ?? "";
  expect(await code(dl.file({ ...ann, canDownload: false }, id, {}))).toBe("download.not-found");
  expect(await code(dl.file(bob, id, {}))).toBe("download.not-found");
  hidden.add(`us_ann:${itemOf(film)}`);
  expect(await code(dl.file(ann, id, {}))).toBe("download.not-found");
  expect(await code(dl.subtitle(ann, id, 0))).toBe("download.not-found");
  expect(await code(ask(ann))).toBe("catalog.not-found");
  expect(await code(ask({ ...ann, canDownload: false }))).toBe("download.not-allowed");
});

test("not ready: the file answers 409", async () => {
  const [a] = await ask(ann);
  expect(await code(dl.file(ann, a?.id ?? "", {}))).toBe("download.not-ready");
});

test("original: ready at once, the file itself with its own type; a missing file answers 404", async () => {
  const [o] = await ask(ann, { preset: "original" });
  expect(o).toMatchObject({ state: "ready", estimateBytes: null, expiresAt: null });
  expect(o?.file).toMatchObject({ bytes: film.size, container: "matroska" });
  expect(o?.audio.map((x) => x.lang)).toEqual(["de", "en", "en"]);
  expect(await db.db.select().from(job)).toHaveLength(0);
  const r = await dl.file(ann, o?.id ?? "", { range: "bytes=0-9" });
  expect(r.status).toBe(206);
  expect(r.headers.get("content-type")).toBe("video/x-matroska");
});

test("a season asks once per episode; refusals: no audio, too large, too many, copy with several items", async () => {
  const items = await dl.create(ann, {
    items: episodes.map(itemOf),
    preset: "sd",
    audio: ["en", "de"],
    subtitles: [],
  });
  expect(items.map((x) => x.itemId)).toEqual(episodes.map(itemOf));
  expect(items[0]?.audio).toEqual([
    { lang: "en", default: true },
    { lang: "de", default: false },
  ]);
  expect(await db.db.select().from(job)).toHaveLength(2);
  expect(await code(ask(ann, { audio: ["fr"] }))).toBe("download.no-audio");
  expect(
    await code(
      dl.create(ann, { items: episodes.map(itemOf), copyId: "cp_x", preset: "sd", audio: ["de"], subtitles: [] }),
    ),
  ).toBe("server.invalid-input");
  // A disk almost full: refused before anything is queued.
  full = true;
  expect(await code(ask(ann, { preset: "lower" }))).toBe("playback.no-space");
  expect(await db.db.select().from(job)).toHaveLength(2);
  full = false;
  cacheBytes = 100;
  expect((await ask(ann, { preset: "lower" }))[0]).toMatchObject({ state: "failed", error: "too-large" });
  // Three are pending now (two episodes and the failed one); 97 more make 100.
  const [pending] = await db.db.select().from(downloadFile).limit(1);
  const many = Array.from({ length: 97 }, (_, i) => ({
    id: `dl_${String(i).padStart(26, "0")}`,
    personId: "us_ann",
    itemId: itemOf(film),
    copyId: "cp",
    versionId: film.id,
    preset: "sd" as const,
    audio: [1],
    subtitles: [],
    fingerprint: `fp${i}`,
    fileId: pending?.fingerprint ?? null,
    createdAt: new Date(clock),
    lastAccessAt: new Date(clock),
  }));
  await db.db.insert(download).values(many);
  expect(await code(ask(ann, { preset: "hd" }))).toBe("download.too-many");
});

test("a file gone from disk fails as source-missing", async () => {
  const gone = join(media, film.path);
  rmSync(gone);
  try {
    expect((await ask(ann))[0]).toMatchObject({ state: "failed", error: "source-missing" });
  } finally {
    writeFileSync(gone, Buffer.alloc(film.size, 7));
    utimesSync(gone, new Date(clock), new Date(clock));
  }
});

test("prune: a prepared file not requested for 7 days goes with its folder; fetching it keeps it", async () => {
  const [a] = await ask(ann);
  const [b] = await ask(bob);
  const { claim } = await prepare();
  clock += KEEP_MS - 1000;
  await dl.file(bob, b?.id ?? "", { range: "bytes=0-0" });
  clock += 2000;
  expect(await dl.prune()).toEqual({ downloads: 1, files: 0 });
  expect(await code(dl.get(ann, a?.id ?? ""))).toBe("download.not-found");
  clock += KEEP_MS;
  expect(await dl.prune()).toEqual({ downloads: 1, files: 1 });
  expect(await Bun.file(join(outputDir(cache, claim.id, claim.attempt), "prepared.mp4")).exists()).toBe(false);
  expect(await dl.held()).toEqual([]);
});

test("the ETag is strong and changes with size or time", () => {
  expect(etagOf(1000, 1_700_000_000_000.4)).toBe(`"3e8-${Math.floor(1_700_000_000_000).toString(16)}"`);
  expect(etagOf(1000, 1)).not.toBe(etagOf(1001, 1));
});
