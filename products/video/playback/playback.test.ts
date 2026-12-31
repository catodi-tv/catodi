// Playback sessions on a real Postgres schema and the real job queue, with fakes for the catalogue, the workers,
// decide() and the state and reports handles: transcode and direct play, the HLS origin (serve, wait, far seek,
// timeout), throttle, capture, track switches, admin stop, the idle sweep and the LRU keeping open sessions.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Version } from "@catodi/files";
import { createJobs, job, jobState } from "@catodi/jobs";
import { createLogger, Problem, problemResponse } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import type { Decision, DeviceProfile } from "@catodi/playback-decision";
import { createShare, shareKey } from "@catodi/share";
import { testDb } from "@catodi/testdb";
import { outputDir, type TranscodeSpec } from "@catodi/transcode";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { Viewer } from "../catalog/index.ts";
import { CAST_PROFILE } from "./cast.ts";
import { mountMedia } from "./index.ts";
import {
  CAST_SLACK_MS,
  type Caller,
  createPlayback,
  IDLE_MS,
  limitsOf,
  PARK_MS,
  PAUSED_IDLE_MS,
  pgsCanvas,
  pickSubtitle,
  type ReportEvents,
  type SessionFacts,
  type WorkerFacts,
} from "./playback.ts";
import { derivedFile, playbackExtract, playbackKeyframes, playbackSession } from "./schema.ts";

const db = await testDb({ derivedFile, playbackSession, playbackExtract, playbackKeyframes, job, jobState, event });
const tmp = mkdtempSync(join(tmpdir(), "catodi-playback-"));
afterAll(async () => {
  await db.drop();
  rmSync(tmp, { recursive: true, force: true });
});

let clock = Date.parse("2026-11-24T20:00:00Z");
const now = () => clock;
// Waiting advances the clock; `during` lets a test drop a segment in while the origin waits.
let during: (() => void | Promise<void>) | undefined;
const sleep = async (ms: number) => {
  clock += ms;
  await during?.();
};
const log = createLogger("error", () => {});
const events = createEvents({ db, log, now });
const jobs = createJobs({
  db,
  events,
  log,
  kinds: new Map(
    [
      "transcode.live",
      "transcode.subtitles",
      "transcode.trickplay",
      "transcode.probe",
      "transcode.keyframes",
      "transcode.keyframes-scan",
    ].map((k) => [k, {}]),
  ),
  now,
});
// Play's hurry runs in the background (`void hurryAround`) and row-locks the file's queued jobs for a moment; a claim
// (FOR UPDATE SKIP LOCKED) during it skips them, which a worker's next poll makes good. The tests' claims wait for it.
const hurries = new Set<Promise<number>>();
const { hurry, claim } = jobs;
jobs.hurry = (keys) => {
  const h = hurry(keys);
  hurries.add(h);
  void h.finally(() => hurries.delete(h)).catch(() => {});
  return h;
};
jobs.claim = async (o) => {
  await Bun.sleep(0); // a hurry still on its way (awaiting microtasks) has started by now
  await Promise.allSettled([...hurries]);
  return claim(o);
};

const media = join(tmp, "media");
mkdirSync(media);
writeFileSync(join(media, "film.mkv"), Buffer.from(Array.from({ length: 256 }, (_, i) => i)));
const cache = join(tmp, "cache");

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
const version: Version = {
  id: "mf_01kav9ft00b9d5mpjtb9d5mpjt",
  libraryId: "lb_01kav9ft00b9d5mpjtb9d5mpjt",
  itemId: "it_01kav9ft00b9d5mpjtb9d5mpjt",
  path: "film.mkv",
  folder: null,
  size: 256,
  container: "matroska",
  durationMs: 7_200_000,
  bitrateKbps: 8000,
  edition: null,
  streams: [
    stream({
      index: 0,
      kind: "video",
      codec: "hevc",
      width: 3840,
      height: 2160,
      bitDepth: 10,
      hdr: "hdr10",
      profile: "Main 10",
      level: 153,
    }),
    stream({ index: 1, kind: "audio", codec: "truehd", language: "en", channels: 8, default: true }),
    stream({ index: 2, kind: "audio", codec: "ac3", language: "de", channels: 6 }),
    stream({ index: 3, kind: "subtitle", codec: "subrip", language: "de" }),
    stream({ index: 4, kind: "subtitle", codec: "hdmv_pgs_subtitle", language: "de", forced: true }),
  ],
  missingSince: null,
  addedAt: "2026-11-24T10:00:00Z",
};
const copy = { id: "cp_de", itemId: version.itemId ?? "", edition: null, audioLanguage: "de", versions: [version] };

const transcode: Decision = {
  mode: "transcode",
  versionId: version.id,
  reasons: [{ code: "video-range", params: { range: "hdr10" } }],
  target: {
    video: { codec: "h264", width: 1920, height: 1080, bitrateKbps: 8000, tonemap: true, deinterlace: false },
    audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 192 },
    segmentType: "fmp4",
  },
};
const directPlay: Decision = { mode: "direct-play", versionId: version.id, reasons: [] };
const remux: Decision = {
  mode: "direct-stream",
  versionId: version.id,
  reasons: [{ code: "container", params: {} }],
  target: {
    video: { codec: "h264", width: 1920, height: 1080, bitrateKbps: 8000, tonemap: false, deinterlace: false },
    audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 192 },
    segmentType: "fmp4",
  },
};
let decision: Decision = transcode;
/** A version the fake decide() cannot play alone (a picked version that does not fit the device). */
let refuse: string | null = null;
/** The fake decide() plays the first version it is given (as the real one does when it fits). */
let firstWins = false;
const decided: { audioTrack: number; subtitle: unknown }[] = [];
/** The Quality cap decide() heard, per call. */
const capped: (number | undefined)[] = [];
/** What decide() was told about each version's keyframe index, per call. */
const indexed: (boolean | undefined)[] = [];
let workers: WorkerFacts[] = [];
const kept = { value: false };
let free: number | null = Number.POSITIVE_INFINITY;
let diskSize = 100e9;
let limit = 1;
const reported: ReportEvents[] = [];
/** Reports opened for sessions, and the decision each was opened with. */
const opened: { sessionId: string; decision: Decision; workers?: SessionFacts["workers"] }[] = [];
const recovered: [string, string][] = [];
/** The positions the play state was told, in order. */
const progressed: number[] = [];
/** The copies the catalogue answers, and the probe of a file without streams (W8b.2). */
let copies = [copy];
const probes = new Map<string, { path: string; probed: boolean; error: string | null }>();

const deps: Parameters<typeof createPlayback>[0] = {
  db,
  events,
  jobs,
  audit: { record: async () => {} },
  catalog: { copies: async () => copies },
  library: async () => ({ paths: [media] }),
  version: async (id) => (id === version.id ? version : undefined),
  probeOf: async (id) => probes.get(id),
  priority: async () => 3,
  workers: async () => workers,
  state: {
    defaults: async (_p, _i, _c, copyId) => ({ copyId: copyId ?? "cp_de", subtitle: null }),
    progress: async (_pr, _it, pr) => {
      progressed.push(pr.positionMs);
    },
    remember: async () => {},
    markers: async () => [],
  },
  reports: {
    open: async (f) => {
      opened.push({ sessionId: f.sessionId, decision: f.decision, workers: f.workers });
    },
    events: async (_ps, e) => {
      reported.push(e);
      return { kept: kept.value };
    },
    close: async () => {},
    recovered: async (ps, by) => {
      recovered.push([ps, by]);
    },
  },
  share: createShare(shareKey(tmp), now),
  cache,
  cacheLimit: () => limit,
  statfs: () => {
    if (free === null) throw new Error("ENOSYS");
    return { blocks: diskSize, bavail: free, bsize: 1 };
  },
  decide: (v, d, limits) => {
    decided.push({ audioTrack: limits.audioTrack, subtitle: limits.subtitle });
    if (refuse && v.every((x) => x.id === refuse)) return { mode: "unsupported", versionId: null, reasons: [] };
    if (firstWins) return { ...structuredClone(decision), versionId: v[0]?.id ?? null };
    capped.push(d.maxHeight);
    indexed.push(v[0]?.keyframes);
    // No container fits (an audio offset asks for a stream): the file is remuxed to HLS.
    if (!d.containers.length && decision.mode === "direct-play") return structuredClone(remux);
    return structuredClone(decision);
  },
  log,
  now,
  sleep,
};
const p = createPlayback(deps);

const app = new Hono();
app.onError((err) => problemResponse(err));
mountMedia(app, createShare(shareKey(tmp), now), () => p);

const caller = (personId = "us_01kav9ft00b9d5mpjtb9d5mpjt"): Caller => ({
  personId,
  personName: "Max",
  profile: { id: "pr_01kav9ft00b9d5mpjtb9d5mpjt", name: "Max" },
  deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpjt",
  viewer: {} as Viewer,
});
const profile: DeviceProfile = {
  platform: "webos",
  modelYear: 2021,
  containers: ["mp4"],
  hls: { native: true, mse: true, fmp4: true },
  video: [],
  audio: [],
  webvtt: true,
  ass: false,
  network: "ethernet",
};
const worker: WorkerFacts = {
  id: "wk_01kav9ft00b9d5mpjtb9d5mpjt",
  name: "pc-cpu",
  capabilities: { backend: "cpu" },
  lastSeenAt: new Date(clock).toISOString(),
};

beforeEach(() => {
  decision = transcode;
  workers = [{ ...worker, lastSeenAt: new Date(clock).toISOString() }];
  kept.value = false;
  free = Number.POSITIVE_INFINITY;
  diskSize = 100e9;
  limit = 1;
  during = undefined;
  copies = [copy];
  probes.clear();
  refuse = null;
  firstWins = false;
});

const start = (startMs = 125_000) =>
  p.create(caller(), { itemId: copy.itemId, deviceProfile: profile, startMs }, "LG C1");
const get = (url: string, headers: Record<string, string> = {}) => app.request(url, { headers });
const jobOf = (url: string) => /\/hls\/(jb_[0-9a-z]+)\//.exec(url)?.[1] ?? "";
const seg = (jb: string, n: number, attempt = 1) => {
  const dir = outputDir(cache, jb, attempt);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `seg_${String(n).padStart(5, "0")}.m4s`), "segment");
};

test("a transcode session queues the live job at the resume segment and hands out the master playlist", async () => {
  const s = await start();
  expect(s.mode).toBe("transcode");
  expect(s.startMs).toBe(120_000);
  expect(s.url).toMatch(/^\/s\/[^/]+\/hls\/jb_[0-9a-z]{26}\/master\.m3u8$/);
  // German copy: the AC-3 track (second audio stream), the forced PGS track is on by itself.
  expect(decided.at(-1)).toEqual({ audioTrack: 1, subtitle: { track: 1, image: true, ass: false } });
  expect(s.audio.find((a) => a.selected)?.index).toBe(2);
  expect(s.subtitles.find((x) => x.selected)?.index).toBe(4);
  const row = await jobs.row(jobOf(s.url));
  const spec = row?.payload as TranscodeSpec;
  expect(spec).toMatchObject({ kind: "live", startSegment: 20, segmentS: 6, audio: { track: 1 } });
  expect(spec.source.path).toBe(join(media, "film.mkv"));
  expect(spec.sourceVideo).toMatchObject({ codec: "hevc", bitDepth: 10, hdr: "hdr10" });
  // The text subtitle is not extracted yet: its job is queued, its URL comes with a later answer.
  expect(s.subtitles.find((x) => x.index === 3)?.url).toBeNull();

  const master = await get(s.url);
  expect(master.headers.get("content-type")).toBe("application/vnd.apple.mpegurl");
  expect(await master.text()).toContain('RESOLUTION=1920x1080,CODECS="avc1.640029,mp4a.40.2"');
  const playlist = await (await get(s.url.replace("master.m3u8", "media.m3u8"))).text();
  expect(playlist.match(/#EXTINF/g)).toHaveLength(1200);
  // The token opens this session's folder only.
  expect((await get(s.url.replace(jobOf(s.url), "jb_01kav9ft00b9d5mpjtb9d5mpjt"))).status).toBe(404);
});

test("segments: served when written, waited for when near, 503 with Retry-After when they do not come", async () => {
  const s = await start();
  const jb = jobOf(s.url);
  p.steer({ jobId: jb, attempt: 1 });
  seg(jb, 20);
  const ok = await get(s.url.replace("master.m3u8", "seg_00020.m4s"));
  expect(ok.status).toBe(200);
  expect(ok.headers.get("content-type")).toBe("video/mp4");
  // Near (the next one): waits, and is served once the worker wrote it.
  let ticks = 0;
  during = () => {
    if (++ticks === 20) seg(jb, 21);
  };
  const t0 = clock;
  expect((await get(s.url.replace("master.m3u8", "seg_00021.m4s"))).status).toBe(200);
  expect(clock - t0).toBe(2000);
  expect(p.live(jb)?.restarts).toBe(0);
  // Near but never written: 10 s, then 503.
  during = undefined;
  const t1 = clock;
  const late = await get(s.url.replace("master.m3u8", "seg_00022.m4s"));
  expect(late.status).toBe(503);
  expect(late.headers.get("retry-after")).toBe("1");
  expect(clock - t1).toBe(10_000);
});

test("an empty init.mp4 (ffmpeg creates it before the first segment) is waited for, not served", async () => {
  const s = await start();
  const jb = jobOf(s.url);
  p.steer({ jobId: jb, attempt: 1 });
  const dir = outputDir(cache, jb, 1);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "init.mp4"), "");
  let ticks = 0;
  during = () => {
    if (++ticks === 5) writeFileSync(join(dir, "init.mp4"), "ftyp moov");
  };
  const init = await get(s.url.replace("master.m3u8", "init.mp4"));
  expect(init.status).toBe(200);
  expect(await init.text()).toBe("ftyp moov");
  during = undefined;
});

test("a far seek restarts the job at the asked segment, sent once with the next heartbeat", async () => {
  const s = await start(0);
  const jb = jobOf(s.url);
  p.steer({ jobId: jb, attempt: 1, lastSegment: 3 });
  const t0 = clock;
  let ticks = 0;
  during = () => {
    if (++ticks === 10) {
      expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 4 })).toEqual({ restartAt: 900, throttle: false });
      seg(jb, 900);
    }
  };
  // 900 × 6 s = 1 h 30 min into a 2 h file.
  expect((await get(s.url.replace("master.m3u8", "seg_00900.m4s"))).status).toBe(200);
  expect(clock - t0).toBe(1000);
  // Sent once; the old run's numbers no longer count as written.
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 5 })).toEqual({ throttle: false });
  expect(p.live(jb)).toMatchObject({ runStart: 900, head: 900, restarts: 1 });
  // A segment just after the new start is near: no second restart.
  during = () => seg(jb, 901);
  expect((await get(s.url.replace("master.m3u8", "seg_00901.m4s"))).status).toBe(200);
  expect(p.live(jb)?.restarts).toBe(1);
  // Segments of the earlier run stay and are served at once.
  seg(jb, 2);
  expect((await get(s.url.replace("master.m3u8", "seg_00002.m4s"))).status).toBe(200);
  // The waits reach the report with the next heartbeat.
  await p.heartbeat(caller().personId, s.id, { positionMs: 5_400_000, paused: false, buffering: false, events: [] });
  expect(reported.at(-1)?.waits?.map((w) => w.segment)).toEqual([900, 901]);
  expect(reported.at(-1)?.restarts).toBe(1);
});

test("APP-65: a seek one segment behind a far seek's run restarts there without throttling the new run", async () => {
  const s = await start(0);
  const jb = jobOf(s.url);
  p.steer({ jobId: jb, attempt: 1, lastSegment: 3 });
  // A far seek to 335 (33 min 30 s); the run writes 60 s ahead and more.
  during = () => seg(jb, 335);
  expect((await get(s.url.replace("master.m3u8", "seg_00335.m4s"))).status).toBe(200);
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 4 })).toMatchObject({ restartAt: 335 });
  for (let n = 336; n <= 347; n++) seg(jb, n);
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 347 })).toEqual({ throttle: true });
  // Back 10 s: segment 334 lies before the run, so the job restarts there. The beat that takes the restart still
  // carries the old run's 347; the run must not be throttled before 334 is written (staging: 503 after 15 s).
  let ticks = 0;
  during = () => {
    ticks++;
    if (ticks === 5)
      expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 347 })).toEqual({ restartAt: 334, throttle: false });
    if (ticks === 6) expect(p.steer({ jobId: jb, attempt: 1 })).toEqual({ throttle: false });
    if (ticks === 10) seg(jb, 334);
  };
  expect((await get(s.url.replace("master.m3u8", "seg_00334.m4s"))).status).toBe(200);
  during = undefined;
});

test("PLAY-6: a segment of the old run served after a far seek back does not throttle the new run", async () => {
  // Staging, 1917 4K: forward far, then far back. The player's load of the next old segment was cut by the seek, but
  // its request kept waiting here; the old ffmpeg wrote that segment as it was killed, the request was answered and
  // counted it as the new run's head, 100 segments past the player: throttle on, the new ffmpeg paused, 25 s stall.
  const s = await start(0);
  const jb = jobOf(s.url);
  const url = (n: number) => s.url.replace("master.m3u8", `seg_${String(n).padStart(5, "0")}.m4s`);
  p.steer({ jobId: jb, attempt: 1, lastSegment: 3 });
  during = () => seg(jb, 400);
  expect((await get(url(400))).status).toBe(200);
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 4 })).toEqual({ restartAt: 400, throttle: false });
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 400 })).toEqual({ throttle: false });
  // The next one is loading (near) when the player seeks back to 100.
  let phase = 0;
  let waiting = () => {};
  const inWait = new Promise<void>((r) => (waiting = r));
  during = () => {
    waiting();
    if (phase === 0 && p.live(jb)?.runStart === 100) {
      phase = 2;
      // The worker takes the restart; the old run's 401 lands as it is killed.
      expect(p.steer({ jobId: jb, attempt: 1 })).toEqual({ restartAt: 100, throttle: false });
      seg(jb, 401);
    } else if (phase === 2 && p.live(jb)?.waits.some((w) => w.segment === 401)) {
      phase = 3;
      // The new run's first beats: not a minute ahead of the player, so ffmpeg runs.
      expect(p.steer({ jobId: jb, attempt: 1 })).toEqual({ throttle: false });
      seg(jb, 100);
    }
    // Real time for the other request's database reads; the fake clock alone would run the first wait out.
    return Bun.sleep(2);
  };
  const old = get(url(401));
  await inWait;
  const back = get(url(100));
  expect((await old).status).toBe(200);
  expect((await back).status).toBe(200);
  expect(phase).toBe(3);
  expect(p.live(jb)).toMatchObject({ runStart: 100, head: 100, throttles: 0 });
  during = undefined;
});

test("PLAY-13: a heartbeat with no news is held: a far seek or the session's end answers it at once", async () => {
  const s = await start(0);
  const jb = jobOf(s.url);
  p.steer({ jobId: jb, attempt: 1, lastSegment: 3 });
  const t0 = performance.now();
  const held = p.steerHeld({ jobId: jb, attempt: 1, lastSegment: 4 }, 10_000);
  during = () => seg(jb, 900);
  expect((await get(s.url.replace("master.m3u8", "seg_00900.m4s"))).status).toBe(200);
  expect(await held).toEqual({ restartAt: 900, throttle: false });
  // Nothing new: held for its time, then the plain answer.
  expect(await p.steerHeld({ jobId: jb, attempt: 1, lastSegment: 900 }, 50)).toEqual({ throttle: false });
  const last = p.steerHeld({ jobId: jb, attempt: 1, lastSegment: 900 }, 10_000);
  await p.end(caller().personId, s.id);
  expect(await last).toMatchObject({ cancel: true });
  expect(performance.now() - t0).toBeLessThan(5_000);
});

test("PLAY-1: the end keeps where the player stood, not the last heartbeat's position, and stops the job", async () => {
  const s = await start(0);
  const me = caller().personId;
  await p.heartbeat(me, s.id, { positionMs: 600_000, paused: false, buffering: false, events: [] });
  await p.end(me, s.id, 607_500);
  expect(progressed.at(-1)).toBe(607_500);
  expect((await jobs.row(jobOf(s.url)))?.state).toBe("cancelled");
  // Without a position (an older client), the heartbeat's.
  const t = await start(0);
  await p.heartbeat(me, t.id, { positionMs: 300_000, paused: false, buffering: false, events: [] });
  await p.end(me, t.id);
  expect(progressed.at(-1)).toBe(300_000);
});

test("a player left paused writes its position once: another device's newer one stays, also when it closes", async () => {
  const s = await start(0);
  const me = caller().personId;
  const beat = (positionMs: number, paused: boolean) =>
    p.heartbeat(me, s.id, { positionMs, paused, buffering: false, events: [] });
  progressed.length = 0;
  await beat(1_800_000, false);
  await beat(1_800_000, true); // the first one paused still saves
  await beat(1_800_000, true);
  await beat(1_800_000, true);
  expect(progressed).toEqual([1_800_000, 1_800_000]);
  await beat(2_000_000, true); // a seek while paused
  await beat(2_000_000, true);
  expect(progressed.slice(2)).toEqual([2_000_000]);
  // A seek while paused that a track switch overtakes is saved by the next beat.
  await p.switchTracks(me, s.id, { audio: 1, positionMs: 2_100_000 });
  await beat(2_100_000, true);
  expect(progressed.slice(3)).toEqual([2_100_000]);
  await p.end(me, s.id, 2_100_000);
  expect(progressed).toHaveLength(4);
  // Closed somewhere else than it last said: saved.
  const t = await start(0);
  await p.heartbeat(me, t.id, { positionMs: 300_000, paused: true, buffering: false, events: [] });
  await p.end(me, t.id, 400_000);
  expect(progressed.slice(4)).toEqual([300_000, 400_000]);
});

test("after a server restart a seek into a gap behind the running attempt's head restarts the job (W10b.4)", async () => {
  const s = await start(0);
  const jb = jobOf(s.url);
  await jobs.runNow(jb);
  expect((await jobs.claim({ kinds: ["transcode.live"], by: "wk_x" }))?.id).toBe(jb);
  for (const n of [0, 1, 2, 3]) seg(jb, n);
  const old = new Date(clock - 60_000);
  for (const n of [0, 1, 2, 3])
    utimesSync(join(outputDir(cache, jb, 1), `seg_${String(n).padStart(5, "0")}.m4s`), old, old);
  for (const n of [100, 101, 102]) seg(jb, n);
  // A server that just started has no live state: it rebuilds it from the job row and the folder.
  const p2 = createPlayback(deps);
  const app2 = new Hono();
  mountMedia(app2, createShare(shareKey(tmp), now), () => p2);
  expect((await app2.request(s.url.replace("master.m3u8", "seg_00101.m4s"))).status).toBe(200);
  expect(p2.live(jb)).toMatchObject({ attempt: 1, runStart: 100, head: 102 });
  // The worker's heartbeat says 102; segment 50 is not near the run, so the job restarts at 50 (503 while it works).
  p2.steer({ jobId: jb, attempt: 1, lastSegment: 102 });
  expect((await app2.request(s.url.replace("master.m3u8", "seg_00050.m4s"))).status).toBe(503);
  expect(p2.steer({ jobId: jb, attempt: 1, lastSegment: 103 })).toEqual({ restartAt: 50, throttle: false });
  await jobs.complete(jb, 1, null); // frees the live slot for the next test
});

test("a job throttled before a server restart is un-throttled by the restart seek (W10b.4)", async () => {
  const s = await start(0);
  const jb = jobOf(s.url);
  await jobs.runNow(jb);
  expect((await jobs.claim({ kinds: ["transcode.live"], by: "wk_y" }))?.id).toBe(jb);
  for (let n = 0; n <= 11; n++) seg(jb, n);
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 11 })).toEqual({ throttle: true });
  const p2 = createPlayback(deps);
  const app2 = new Hono();
  mountMedia(app2, createShare(shareKey(tmp), now), () => p2);
  expect((await app2.request(s.url.replace("master.m3u8", "seg_00005.m4s"))).status).toBe(200);
  expect((await app2.request(s.url.replace("master.m3u8", "seg_00300.m4s"))).status).toBe(503);
  expect(p2.steer({ jobId: jb, attempt: 1, lastSegment: 11 })).toEqual({ restartAt: 300, throttle: false });
});

test("throttle on far ahead of the player, off when it caught up; capture once a report is kept", async () => {
  const s = await start(120_000);
  const jb = jobOf(s.url);
  const ps = s.id;
  const me = caller().personId;
  p.steer({ jobId: jb, attempt: 1 });
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 31 })).toEqual({ throttle: true });
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 31 })).toEqual({ throttle: true });
  await p.heartbeat(me, ps, { positionMs: 25 * 6000, paused: false, buffering: false, events: [] });
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 31 })).toEqual({ throttle: true });
  await p.heartbeat(me, ps, { positionMs: 28 * 6000, paused: false, buffering: false, events: [] });
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 31 })).toEqual({ throttle: false });
  // That answer may never reach the worker (a beat that timed out): every next one says it again.
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 31 })).toEqual({ throttle: false });
  kept.value = true;
  await p.heartbeat(me, ps, {
    positionMs: 28 * 6000,
    paused: false,
    buffering: true,
    events: [],
    error: { code: "media-error", message: "decode" },
  });
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 32 })).toEqual({ capture: true, throttle: false });
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 32 })).toEqual({ throttle: false });
});

test("PLAY-5: a session that ends right after a player error still asks for the capture, and the worker's answers stop", async () => {
  const s = await start(120_000);
  const jb = jobOf(s.url);
  const me = caller().personId;
  p.steer({ jobId: jb, attempt: 1 });
  kept.value = true;
  await p.heartbeat(me, s.id, {
    positionMs: 120_000,
    paused: false,
    buffering: true,
    events: [],
    error: { code: "media-error", message: "decode" },
  });
  kept.value = false;
  // Ended before the next beat asked for it: the cancel carries the ask, again until the capture came.
  // The end's wait for the capture holds (the fake sleep would end it at once).
  let release = () => {};
  during = () => new Promise<void>((r) => (release = r));
  await p.end(me, s.id);
  during = undefined;
  // A sweep in between keeps the ended job's steering while its capture is still to come.
  await p.sweep();
  expect(p.steer({ jobId: jb, attempt: 1 })).toEqual({ cancel: true, capture: true });
  expect(p.steer({ jobId: jb, attempt: 1 })).toEqual({ cancel: true, capture: true });
  expect(p.steer({ jobId: jb, attempt: 1, captured: true })).toEqual({ cancel: true });
  expect(p.steer({ jobId: jb, attempt: 1 })).toEqual({ cancel: true });
  release();
  // The capture came: the end stopped waiting, and the next sweep drops the steering.
  await Bun.sleep(0);
  await p.sweep();
  expect(p.live(jb)).toBeUndefined();
});

test("pause → play: a player that buffers past a throttled worker wakes it and gets the segment", async () => {
  // W8.3 (staging, Hobbit 2): paused at 0, the browser kept buffering; the worker was throttled 66 s ahead of the
  // heartbeat position, so the next segment's request waited for a worker nobody woke and answered 503.
  const s = await start(0);
  const jb = jobOf(s.url);
  const me = caller().personId;
  p.steer({ jobId: jb, attempt: 1 });
  for (let n = 0; n <= 11; n++) seg(jb, n);
  await p.heartbeat(me, s.id, { positionMs: 0, paused: true, buffering: false, events: [] });
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 11 })).toEqual({ throttle: true });
  // The player fetched what is written (no wake-up yet: still over 30 s ahead of segment 4).
  expect((await get(s.url.replace("master.m3u8", "seg_00004.m4s"))).status).toBe(200);
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 11 })).toEqual({ throttle: true });
  // Then the next one: the worker's next heartbeat (during the wait) is told to go on, and writes it.
  let beat = 0;
  during = () => {
    if (++beat === 30) expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 11 })).toEqual({ throttle: false });
    if (beat === 40) seg(jb, 12);
  };
  const r = await get(s.url.replace("master.m3u8", "seg_00012.m4s"));
  during = undefined;
  expect(r.status).toBe(200);
  expect(p.live(jb)?.waits.at(-1)).toMatchObject({ segment: 12, outcome: "served" });
});

test("a new attempt after a dead worker restarts where the player is", async () => {
  const s = await start(0);
  const jb = jobOf(s.url);
  p.steer({ jobId: jb, attempt: 1, lastSegment: 50 });
  await p.heartbeat(caller().personId, s.id, { positionMs: 40 * 6000, paused: false, buffering: false, events: [] });
  expect(p.steer({ jobId: jb, attempt: 2 })).toMatchObject({ restartAt: 40 });
});

test("a new attempt after a far seek restarts at the seek point and serves it from the new folder", async () => {
  const s = await start(0);
  const jb = jobOf(s.url);
  p.steer({ jobId: jb, attempt: 1, lastSegment: 3 });
  during = () => seg(jb, 900);
  expect((await get(s.url.replace("master.m3u8", "seg_00900.m4s"))).status).toBe(200);
  expect(p.steer({ jobId: jb, attempt: 1, lastSegment: 900 })).toEqual({ restartAt: 900, throttle: false });
  // The worker dies; attempt 2 starts at the spec's segment 0 unless told otherwise.
  during = undefined;
  expect(p.steer({ jobId: jb, attempt: 2 })).toMatchObject({ restartAt: 900 });
  expect(p.live(jb)).toMatchObject({ runStart: 900, head: 899, restarts: 1 });
  // 900 again, now from the attempt-2 folder: near, served without a second restart.
  during = () => seg(jb, 900, 2);
  expect((await get(s.url.replace("master.m3u8", "seg_00900.m4s"))).status).toBe(200);
  expect(p.live(jb)?.restarts).toBe(1);
});

test("ending a session cancels its job; its URLs answer 410; another person's session is 404", async () => {
  const s = await start();
  const jb = jobOf(s.url);
  await expect(p.end("us_01kavaaaaaaaaaaaaaaaaaaaaa", s.id)).rejects.toThrow("playback.session-not-found");
  await p.end(caller().personId, s.id);
  expect((await jobs.row(jb))?.state).toBe("cancelled");
  expect(p.steer({ jobId: jb, attempt: 1 })).toEqual({ cancel: true });
  expect((await get(s.url)).status).toBe(410);
  await expect(
    p.heartbeat(caller().personId, s.id, { positionMs: 0, paused: false, buffering: false, events: [] }),
  ).rejects.toThrow("playback.stopped");
});

test("admin stop: the next heartbeat says so; now playing lists only open sessions", async () => {
  const a = await start();
  clock += 1000;
  const b = await start();
  const ids = (await p.list()).map((x) => x.id);
  expect(ids.indexOf(b.id)).toBeLessThan(ids.indexOf(a.id));
  expect(ids.indexOf(b.id)).toBeGreaterThanOrEqual(0);
  await p.stop(a.id, "us_01kav9ft00b9d5mpjtb9d5mpjt");
  expect(
    await p.heartbeat(caller().personId, a.id, { positionMs: 0, paused: false, buffering: false, events: [] }),
  ).toEqual({
    stop: "admin",
  });
  expect((await p.list()).map((x) => x.id)).not.toContain(a.id);
  await expect(p.stop(a.id, "us_01kav9ft00b9d5mpjtb9d5mpjt")).rejects.toThrow("playback.session-not-found");
  await p.end(caller().personId, b.id);
});

test("a session without a heartbeat for a minute is closed by the sweep", async () => {
  const s = await start();
  clock += IDLE_MS + 1000;
  await p.sweep();
  const [row] = await db.db.select().from(playbackSession);
  expect((await p.list()).map((x) => x.id)).not.toContain(s.id);
  expect(row).toBeDefined();
});

test("a paused session survives the idle limit and resumes; only 30 minutes of pause end it", async () => {
  const s = await start();
  const me = caller().personId;
  await p.heartbeat(me, s.id, { positionMs: 2000, paused: false, buffering: false, events: [] });
  await p.heartbeat(me, s.id, { positionMs: 4000, paused: true, buffering: false, events: [] });
  clock += IDLE_MS + 1000;
  await p.sweep();
  await p.heartbeat(me, s.id, { positionMs: 4000, paused: false, buffering: false, events: [] });
  expect((await p.list()).map((x) => x.id)).toContain(s.id);
  await p.heartbeat(me, s.id, { positionMs: 4000, paused: true, buffering: false, events: [] });
  clock += PAUSED_IDLE_MS + 1000;
  await p.sweep();
  expect((await p.list()).map((x) => x.id)).not.toContain(s.id);
});

test("15 minutes of pause free the worker slot; play again runs the job from the asked segment, no failure", async () => {
  decision = transcode;
  const s = await start(0);
  const jb = jobOf(s.url);
  const me = caller().personId;
  await runAs(jb, 1);
  p.steer({ jobId: jb, attempt: 1 });
  for (let n = 0; n <= 4; n++) seg(jb, n);
  await p.heartbeat(me, s.id, { positionMs: 6000, paused: false, buffering: false, events: [] });
  await p.heartbeat(me, s.id, { positionMs: 6000, paused: true, buffering: false, events: [] });
  // Paused but still heartbeating: the job stays until PARK_MS.
  clock += PARK_MS - 1000;
  await p.heartbeat(me, s.id, { positionMs: 6000, paused: true, buffering: false, events: [] });
  await p.sweep();
  expect(await stateOf(jb)).toBe("running");
  clock += 2000;
  await p.heartbeat(me, s.id, { positionMs: 6000, paused: true, buffering: false, events: [] });
  await p.sweep();
  expect(await stateOf(jb)).toBe("cancelled");
  expect((await p.list()).map((x) => x.id)).toContain(s.id);
  // Play: what was written is served from the old folder; the next one runs the job again from there.
  await p.heartbeat(me, s.id, { positionMs: 6000, paused: false, buffering: false, events: [] });
  expect((await get(s.url.replace("master.m3u8", "seg_00004.m4s"))).status).toBe(200);
  during = async () => {
    if ((await stateOf(jb)) !== "queued") return;
    await runAs(jb, 2);
    seg(jb, 5, 2);
  };
  expect((await get(s.url.replace("master.m3u8", "seg_00005.m4s"))).status).toBe(200);
  during = undefined;
  expect((await payloadOf(jb)).startSegment).toBe(5);
  expect(p.steer({ jobId: jb, attempt: 2 }).restartAt).toBeUndefined();
  // No failure: the heartbeat goes on as before.
  expect(
    await p.heartbeat(me, s.id, { positionMs: 30_000, paused: false, buffering: false, events: [] }),
  ).toMatchObject({
    stop: null,
  });
  await p.end(me, s.id);
});

test("a session paused before it ever played is closed after a minute, its job cancelled", async () => {
  const s = await start();
  const me = caller().personId;
  // "Preparing the stream…": the player says paused until its first frame, then the tab is closed.
  await p.heartbeat(me, s.id, { positionMs: 0, paused: true, buffering: false, events: [] });
  clock += IDLE_MS + 1000;
  await p.sweep();
  expect((await p.list()).map((x) => x.id)).not.toContain(s.id);
  const [row] = await db.db.select().from(playbackSession).where(eq(playbackSession.id, s.id));
  expect((await jobs.row(row?.jobId ?? ""))?.state).toBe("cancelled");
});

test("direct play: a capability URL to the file, by range", async () => {
  decision = directPlay;
  const s = await start(0);
  expect(s.mode).toBe("direct-play");
  expect(s.url).toMatch(/^\/s\/[^/]+\/v\/ps_[0-9a-z]{26}$/);
  const r = await get(s.url, { range: "bytes=100-103" });
  expect(r.status).toBe(206);
  expect(r.headers.get("content-type")).toBe("video/x-matroska");
  expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([100, 101, 102, 103]);
  expect((await get(s.url.replace(/ps_[0-9a-z]+/, "ps_01kav9ft00b9d5mpjtb9d5mpjt"))).status).toBe(404);
  // Still good shortly after the end (a TV waking up), gone after the grace.
  await p.end(caller().personId, s.id);
  expect((await get(s.url, { range: "bytes=0-0" })).status).toBe(206);
  clock += 7 * 3600_000;
  expect((await get(s.url)).status).toBe(410);
});

test("quality cap (W12.0): a new stream with the audio and subtitles kept, remembered for later switches, null is Auto", async () => {
  const me = caller().personId;
  decision = directPlay;
  const s = await p.create(caller(), { itemId: copy.itemId, deviceProfile: profile, startMs: 0 }, "LG C1");
  expect(s.mode).toBe("direct-play");
  expect(s.quality).toMatchObject({ cap: null, original: true });
  decision = transcode;
  capped.length = 0;
  // Off the default forced image track (burned in), so only the cap can make a new stream.
  await p.switchTracks(me, s.id, { subtitle: 3, positionMs: 5000 });
  capped.length = 0;
  const low = await p.switchTracks(me, s.id, { maxHeight: 720, positionMs: 5000 });
  expect(low.mode).toBe("transcode");
  expect(low.quality.cap).toBe(720);
  expect(capped[0]).toBe(720);
  expect(low.audio.find((a) => a.selected)?.index).toBe(s.audio.find((a) => a.selected)?.index);
  // The same cap again is no new stream; another switch keeps it; null returns to Auto.
  expect((await p.switchTracks(me, s.id, { maxHeight: 720, positionMs: 5000 })).url).toBe(low.url);
  capped.length = 0;
  await p.switchTracks(me, s.id, { audioOffsetMs: 100, positionMs: 5000 });
  expect(capped[0]).toBe(720);
  decision = directPlay;
  capped.length = 0;
  const auto = await p.switchTracks(me, s.id, { maxHeight: null, positionMs: 5000 });
  expect(auto.quality.cap).toBeNull();
  expect(capped[0]).toBeUndefined();
});

test("audio offset: carried by the stream, a direct play streamed for it, a change is a new stream", async () => {
  const me = caller().personId;
  const s = await p.create(
    caller(),
    { itemId: copy.itemId, deviceProfile: profile, startMs: 0, audioOffsetMs: 250 },
    "LG C1",
  );
  expect(s.audioOffsetMs).toBe(250);
  expect(((await jobs.row(jobOf(s.url)))?.payload as TranscodeSpec | undefined)?.audioOffsetMs).toBe(250);
  // Off the default forced image track (burned in), then the same offset again: no new stream; another one is.
  const text = await p.switchTracks(me, s.id, { subtitle: 3, positionMs: 6000 });
  expect(text.audioOffsetMs).toBe(250);
  expect((await p.switchTracks(me, s.id, { audioOffsetMs: 250, positionMs: 6000 })).url).toBe(text.url);
  const back = await p.switchTracks(me, s.id, { audioOffsetMs: -100, positionMs: 60_000 });
  expect(back.url).not.toBe(text.url);
  expect(back.audioOffsetMs).toBe(-100);
  expect(((await jobs.row(jobOf(back.url)))?.payload as TranscodeSpec | undefined)?.audioOffsetMs).toBe(-100);
  // A file that would play directly is streamed while an offset is set, and plays directly again at 0.
  decision = directPlay;
  const d = await p.create(
    caller(),
    { itemId: copy.itemId, deviceProfile: profile, startMs: 0, audioOffsetMs: -300 },
    "LG C1",
  );
  expect(d.mode).toBe("direct-stream");
  expect(d.audioOffsetMs).toBe(-300);
  const zero = await p.switchTracks(me, d.id, { audioOffsetMs: 0, positionMs: 1000 });
  expect(zero.mode).toBe("direct-play");
  expect(zero.audioOffsetMs).toBe(0);
  // Without a worker nothing can carry it: direct play without the offset.
  workers = [];
  const none = await p.create(
    caller(),
    { itemId: copy.itemId, deviceProfile: profile, startMs: 0, audioOffsetMs: 200 },
    "LG C1",
  );
  expect([none.mode, none.audioOffsetMs]).toEqual(["direct-play", 0]);
});

test("no worker: a transcode answers 503 playback.no-worker; direct play still works", async () => {
  workers = [];
  const err = await start().catch((e) => e);
  expect(err).toBeInstanceOf(Problem);
  expect((err as Problem).def.code).toBe("playback.no-worker");
  // PLAY-4: the refused start's report says what it would have needed and that no worker was there.
  expect(opened.at(-1)?.decision).toMatchObject({ mode: decision.mode, reasons: decision.reasons });
  expect(opened.at(-1)?.workers).toEqual({ fresh: 0, encode: [], tonemap: [], maxHeight: null });
  expect(reported.at(-1)?.error?.code).toBe("playback.no-worker");
  workers = [{ ...worker, lastSeenAt: new Date(clock - 10 * 60_000).toISOString() }];
  expect(((await start().catch((e) => e)) as Problem).def.code).toBe("playback.no-worker");
  decision = directPlay;
  expect((await start()).mode).toBe("direct-play");
});

test("a disk almost full refuses a new conversion with a kept report; direct play and a running one's switch go on", async () => {
  const me = caller().personId;
  const s = await start();
  free = 4 * 1024 ** 3;
  expect(((await start().catch((e) => e)) as Problem).def.code).toBe("playback.no-space");
  expect(opened.at(-1)?.decision.mode).toBe("transcode");
  expect(reported.at(-1)?.error?.code).toBe("playback.no-space");
  expect((await p.switchTracks(me, s.id, { audio: 1, positionMs: 0 })).mode).toBe("transcode");
  decision = directPlay;
  const d = await start();
  expect(d.mode).toBe("direct-play");
  decision = transcode;
  const err = await p.switchTracks(me, d.id, { audio: 1, positionMs: 0 }).catch((e) => e);
  expect((err as Problem).def.code).toBe("playback.no-space");
});

test("the free-space floor follows the disk's size: a 4 GB cache volume converts; unknown space does too", async () => {
  diskSize = 4e9;
  free = 3.5e9;
  expect((await start()).mode).toBe("transcode");
  free = null;
  expect((await start()).mode).toBe("transcode");
  free = 1e8;
  expect(((await start().catch((e) => e)) as Problem).def.code).toBe("playback.no-space");
});

test("below the floor, starts at once share one clean-up of unused folders under the cache limit; used ones stay", async () => {
  await p.evictNow();
  limit = 1e6;
  const folder = (id: string, ageS: number) => {
    const dir = outputDir(cache, id, 1);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "f"), Buffer.alloc(400));
    const t = Date.now() / 1000 - ageS;
    for (const x of [join(dir, "f"), join(cache, "jobs", id)]) utimesSync(x, t, t);
  };
  const left = (id: string) => existsSync(join(cache, "jobs", id));
  // The oldest folders are in use: an open session's, a running prepare's, the subtitles of the file being played.
  const open = await start();
  await p.evictNow();
  folder(jobOf(open.url), 900);
  const at = new Date();
  const row = { runAt: at, createdAt: at, maxAttempts: 1, attempt: 1 };
  await db.db.insert(job).values([
    { ...row, id: "jb_running", kind: "transcode.prepare", state: "running" },
    { ...row, id: "jb_sprites", kind: "transcode.trickplay", state: "done", result: {} },
  ]);
  folder("jb_running", 800);
  await db.db
    .insert(playbackExtract)
    .values({ fileId: version.id, kind: "trickplay", jobId: "jb_sprites" })
    .onConflictDoUpdate({ target: [playbackExtract.fileId, playbackExtract.kind], set: { jobId: "jb_sprites" } });
  folder("jb_sprites", 700);
  // Its bytes live on in the analysis cache: deleting it frees nothing.
  folder("jb_linked", 600);
  linkSync(join(cache, "jobs/jb_linked/a1/f"), join(cache, "linked"));
  folder("jb_old", 500);
  folder("jb_new", 400);
  // The disk never reports the freed bytes (btrfs does so late): one run must still stop at what it needs.
  free = 5e9 - 300;
  const both = await Promise.all([start(), start()]);
  expect(both.map((s) => s.mode)).toEqual(["transcode", "transcode"]);
  expect(["jb_old", "jb_new"].map(left)).toEqual([false, true]);
  expect([jobOf(open.url), "jb_running", "jb_sprites", "jb_linked"].map(left)).toEqual([true, true, true, true]);
  // More missing than the unused folders hold: refused, and the used ones still stay.
  free = 5e9 - 5000;
  expect(((await start().catch((e) => e)) as Problem).def.code).toBe("playback.no-space");
  expect([jobOf(open.url), "jb_running", "jb_sprites"].map(left)).toEqual([true, true, true]);
  // Two at once walk the cache once: each folder's "in use?" is asked as often as for one.
  let asked = 0;
  p.hold(async () => {
    asked++;
    return [];
  });
  await p.requireSpace().catch(() => {});
  const once = asked;
  asked = 0;
  await Promise.allSettled([p.requireSpace(), p.requireSpace()]);
  expect(once).toBeGreaterThan(0);
  expect(asked).toBe(once);
  await db.db.delete(job).where(inArray(job.id, ["jb_running", "jb_sprites"]));
  await db.db.delete(playbackExtract).where(eq(playbackExtract.jobId, "jb_sprites"));
});

/** The live jobs still queued or running. */
const liveJobs = async () =>
  (await db.db.select().from(job).where(eq(job.kind, "transcode.live")))
    .filter((j) => j.state === "queued" || j.state === "running")
    .map((j) => j.id);

test("two track switches at once both hold and leave one live job; a session closed meanwhile leaves none", async () => {
  const me = caller().personId;
  const before = new Set(await liveJobs());
  const added = async () => (await liveJobs()).filter((id) => !before.has(id));
  const s = await start(0);
  await Promise.all([
    p.switchTracks(me, s.id, { audio: 1, positionMs: 0 }),
    p.switchTracks(me, s.id, { audioOffsetMs: 100, positionMs: 0 }),
  ]);
  const [row] = await db.db.select().from(playbackSession).where(eq(playbackSession.id, s.id));
  expect(await added()).toEqual([row?.jobId as string]);
  expect(row?.audioIndex).toBe(1);
  expect((await jobs.row(row?.jobId as string))?.payload).toMatchObject({ audioOffsetMs: 100, audio: { track: 0 } });
  // Closed while a switch is on its way, whichever comes first.
  await Promise.allSettled([p.switchTracks(me, s.id, { audio: 2, positionMs: 0 }), p.end(me, s.id)]);
  expect(await added()).toEqual([]);
  const t = await start(0);
  const switching = p.switchTracks(me, t.id, { audio: 1, positionMs: 0 }).catch(() => {});
  await Bun.sleep(1);
  await Promise.all([switching, p.stop(t.id, "us_admin")]);
  expect(await added()).toEqual([]);
});

test("track switches: a text subtitle keeps the stream; another audio track is a new job and URL", async () => {
  const s = await start();
  const me = caller().personId;
  // From the burned-in forced track to the text one: the burn-in goes, so that is a new stream too.
  decision = { ...transcode, target: { ...transcode.target, burnIn: { track: 1, image: true } } as Decision["target"] };
  const burn = await p.switchTracks(me, s.id, { subtitle: 4, positionMs: 300_000 });
  decision = transcode;
  const text = await p.switchTracks(me, s.id, { subtitle: 3, positionMs: 300_000 });
  expect(text.url).not.toBe(burn.url);
  const same = await p.switchTracks(me, s.id, { subtitle: null, positionMs: 300_000 });
  expect(same.url).toBe(text.url);
  expect(same.subtitles.every((x) => !x.selected)).toBe(true);
  const en = await p.switchTracks(me, s.id, { audio: 1, positionMs: 600_000 });
  expect(en.url).not.toBe(same.url);
  expect(en.startMs).toBe(600_000);
  expect(en.audio.find((a) => a.selected)?.index).toBe(1);
  expect((await jobs.row(jobOf(same.url)))?.state).toBe("cancelled");
  expect(((await jobs.row(jobOf(en.url)))?.payload as TranscodeSpec | undefined)?.audio.track).toBe(0);
  // Direct play to transcode is a fallback for the report.
  decision = directPlay;
  const d = await start(0);
  decision = transcode;
  await p.switchTracks(me, d.id, { audio: 1, positionMs: 0 });
  expect(reported.at(-1)?.fallback).toBe(true);
});

test("the LRU keeps the folders of open sessions and drops ended ones", async () => {
  const open = await start();
  const ended = await start();
  seg(jobOf(open.url), 20);
  seg(jobOf(ended.url), 20);
  await p.end(caller().personId, ended.id);
  const gone = await p.evictNow();
  expect(gone).toContain(jobOf(ended.url));
  expect(existsSync(join(cache, "jobs", jobOf(open.url)))).toBe(true);
  expect(existsSync(join(cache, "jobs", jobOf(ended.url)))).toBe(false);
});

test("the LRU never evicts a folder another module holds (video.downloads' prepared files)", async () => {
  const held = await start();
  seg(jobOf(held.url), 20);
  await p.end(caller().personId, held.id);
  p.hold(async () => [jobOf(held.url)]);
  await p.evictNow();
  expect(existsSync(join(cache, "jobs", jobOf(held.url)))).toBe(true);
});

test("extracted subtitles: URL once the job is done, served as WebVTT; the heartbeat side is TV-N2's test (PLAY-4)", async () => {
  const s = await start();
  const hb = { positionMs: 0, paused: false, buffering: false, events: [] };
  expect((await p.heartbeat(caller().personId, s.id, hb)).subtitles).toBeNull();
  const kinds = (await db.db.select().from(playbackExtract)).map((x) => x.kind);
  expect(kinds.sort()).toEqual(["subtitles", "trickplay"]);
  const claimed = await jobs.claim({ kinds: ["transcode.subtitles"], by: "wk_x" });
  expect((claimed?.payload as { tracks: number[] } | undefined)?.tracks).toEqual([0]);
  const dir = outputDir(cache, claimed?.id ?? "", claimed?.attempt ?? 1);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sub_0.vtt"), "WEBVTT\n");
  await jobs.complete(claimed?.id ?? "", claimed?.attempt ?? 1, {
    tracks: [{ track: 0, output: "sub_0.vtt", cues: 1 }],
    failed: [],
  });
  const again = await p.switchTracks(caller().personId, s.id, { subtitle: 3, positionMs: 0 });
  const url = again.subtitles.find((t) => t.index === 3)?.url ?? "";
  expect(url).toMatch(/^\/s\/[^/]+\/sub\/mf_[0-9a-z]+\/sub_0\.vtt$/);
  const r = await get(url);
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toBe("text/vtt; charset=utf-8");
  expect(await r.text()).toBe("WEBVTT\n");
});

test("TV-N2: a subtitle picked before its extraction finished reaches the player with the next heartbeat", async () => {
  await db.db.delete(job).where(eq(job.kind, "transcode.subtitles"));
  const s = await start();
  const me = caller().personId;
  const hb = { positionMs: 0, paused: false, buffering: false, events: [] };
  // Picked while the job runs: selected, no file yet.
  const picked = await p.switchTracks(me, s.id, { subtitle: 3, positionMs: 0 });
  expect(picked.subtitles.find((t) => t.index === 3)).toMatchObject({ selected: true, url: null });
  expect((await p.heartbeat(me, s.id, hb)).subtitles).toBeNull();
  const claimed = await jobs.claim({ kinds: ["transcode.subtitles"], by: "wk_x" });
  if (!claimed) throw new Error("no subtitles job");
  const dir = outputDir(cache, claimed.id, claimed.attempt);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "sub_0.vtt"), "WEBVTT\n");
  await jobs.complete(claimed.id, claimed.attempt, {
    tracks: [{ track: 0, output: "sub_0.vtt", cues: 1 }],
    failed: [],
  });
  const subs = (await p.heartbeat(me, s.id, hb)).subtitles;
  expect(subs?.map((x) => x.index)).toEqual([3]);
  expect(subs?.[0]?.url).toMatch(/\/sub\/mf_[0-9a-z]+\/sub_0\.vtt$/);
  expect((await get(subs?.[0]?.url ?? "")).status).toBe(200);
});

test("a heartbeat never queues a failed subtitles job again", async () => {
  await db.db.delete(job).where(eq(job.kind, "transcode.subtitles"));
  const s = await start();
  const me = caller().personId;
  await p.switchTracks(me, s.id, { subtitle: 3, positionMs: 0 });
  const claimed = await jobs.claim({ kinds: ["transcode.subtitles"], by: "wk_x" });
  if (!claimed) throw new Error("no subtitles job");
  await jobs.fail(claimed.id, claimed.attempt, { code: "subtitles.failed", retryable: false });
  expect(
    (await p.heartbeat(me, s.id, { positionMs: 0, paused: false, buffering: false, events: [] })).subtitles,
  ).toBeNull();
  expect(await jobs.claim({ kinds: ["transcode.subtitles"], by: "wk_x" })).toBeNull();
});

test("a heartbeat carries the scrubber's frames once they are made, and never queues a failed job again", async () => {
  const s = await start();
  expect(s.trickplay).toBeNull();
  const me = caller().personId;
  const hb = { positionMs: 0, paused: false, buffering: false, events: [] };
  expect((await p.heartbeat(me, s.id, hb)).trickplay).toBeNull();
  const claimed = await jobs.claim({ kinds: ["transcode.trickplay"], by: "wk_x" });
  if (!claimed) throw new Error("no trickplay job");
  // A failed job: the heartbeat only looks, it does not queue another one every 10 s.
  await jobs.fail(claimed.id, claimed.attempt, { code: "trickplay.failed", retryable: false });
  expect((await p.heartbeat(me, s.id, hb)).trickplay).toBeNull();
  expect(await jobs.claim({ kinds: ["transcode.trickplay"], by: "wk_x" })).toBeNull();
  // The next session queues it again; once done, the open one hears of it.
  const s2 = await start();
  const again = await jobs.claim({ kinds: ["transcode.trickplay"], by: "wk_x" });
  if (!again) throw new Error("no second trickplay job");
  mkdirSync(outputDir(cache, again.id, again.attempt), { recursive: true });
  await jobs.complete(again.id, again.attempt, {
    intervalMs: 10_000,
    width: 320,
    height: 180,
    cols: 10,
    rows: 10,
    frames: 720,
    sprites: 8,
  });
  const tp = (await p.heartbeat(me, s2.id, hb)).trickplay;
  expect(tp?.frames).toBe(720);
  expect(tp?.url).toMatch(/\/trick\/mf_[0-9a-z]+\/sprite_\{n\}\.jpg$/);
  // Once a session has them (from its start or a heartbeat), a heartbeat no longer asks the database for them.
  const sql = db.sql as unknown as { unsafe: (q: string, ...a: unknown[]) => unknown };
  const unsafe = sql.unsafe;
  const asked: string[] = [];
  sql.unsafe = (q: string, ...a: unknown[]) => {
    asked.push(q);
    return unsafe.call(sql, q, ...a);
  };
  try {
    expect((await p.heartbeat(me, s2.id, hb)).trickplay?.frames).toBe(720);
  } finally {
    sql.unsafe = unsafe;
  }
  expect(asked.filter((q) => q.includes('"playback_extract"') || q.includes('from "job"'))).toEqual([]);
});

test("D19: a probe queues the keyframe index; until it is stored the video is not copied, then segments are GOPs", async () => {
  decision = transcode;
  // Before the index: decide() hears `keyframes: false` and the index is queued for the file.
  await start(0);
  expect(indexed.at(-1)).toBe(false);
  const probe = await jobs.enqueue(
    "transcode.probe",
    { kind: "probe", source: { path: join(media, "film.mkv") } },
    { dedupeKey: version.id },
  );
  const pc = await jobs.claim({ kinds: ["transcode.probe"], by: "wk_x" });
  expect(pc?.id).toBe(probe.id);
  await jobs.complete(probe.id, pc?.attempt ?? 1, {
    container: "matroska",
    durationMs: 7_200_000,
    sizeBytes: 256,
    bitrate: null,
    streams: [{ index: 0, type: "video", codec: "hevc", default: true, forced: false, hearingImpaired: false }],
  });
  await p.jobFinished(probe.id);
  const ki = await jobs.claim({ kinds: ["transcode.keyframes"], by: "wk_x" });
  expect(ki?.payload).toEqual({ kind: "keyframes", source: { path: join(media, "film.mkv") } });
  // The container has no usable index: the worker asks for the whole-file scan, which gets the same payload.
  await jobs.complete(ki?.id ?? "", ki?.attempt ?? 1, { timesMs: [], needsScan: true });
  await p.jobFinished(ki?.id ?? "");
  await start(0);
  expect(indexed.at(-1)).toBe(false);
  const kc = await jobs.claim({ kinds: ["transcode.keyframes-scan"], by: "wk_x" });
  expect(kc?.payload).toEqual(ki?.payload);
  // The index job keeps the file's tier; the scan queues behind every tier's index job.
  const order = await db.db
    .select({ kind: job.kind, priority: job.priority })
    .from(job)
    .where(eq(job.dedupeKey, version.id));
  expect(order.find((j) => j.kind === "transcode.keyframes")?.priority).toBe(3);
  expect(order.find((j) => j.kind === "transcode.keyframes-scan")?.priority).toBe(8);
  // x265 keyint 250 at 23.976 fps: a keyframe every 10.427 s.
  const timesMs = Array.from({ length: 691 }, (_, i) => i * 10_427);
  await jobs.complete(kc?.id ?? "", kc?.attempt ?? 1, { timesMs });
  await p.jobFinished(kc?.id ?? "");

  decision = {
    mode: "direct-stream",
    versionId: version.id,
    reasons: [{ code: "container", params: { container: "matroska" } }],
    target: {
      video: { copy: true },
      audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 192 },
      segmentType: "fmp4",
    },
  };
  const s = await start(125_000);
  expect(indexed.at(-1)).toBe(true);
  // 125 s is in GOP 11 (114.697 s to 125.124 s): the session starts at its keyframe.
  expect(s.startMs).toBe(11 * 10_427);
  const jb = jobOf(s.url);
  const spec = (await jobs.row(jb))?.payload as TranscodeSpec;
  expect(spec).toMatchObject({ startSegment: 11, video: { copy: true } });
  expect(spec.cuts).toEqual(timesMs);
  const playlist = await (await get(s.url.replace("master.m3u8", "media.m3u8"))).text();
  expect(playlist.match(/#EXTINF/g)).toHaveLength(691);
  expect(playlist).toContain("#EXT-X-TARGETDURATION:10\n");
  expect(playlist).toContain("#EXTINF:10.427,\nseg_00011.m4s");
  // Near and far in time: the next GOP (10.4 s on) is waited for, two GOPs on (20.9 s) is a far seek.
  p.steer({ jobId: jb, attempt: 1 });
  seg(jb, 11);
  expect((await get(s.url.replace("master.m3u8", "seg_00011.m4s"))).status).toBe(200);
  during = () => seg(jb, 12);
  expect((await get(s.url.replace("master.m3u8", "seg_00012.m4s"))).status).toBe(200);
  expect(p.live(jb)?.restarts).toBe(0);
  during = () => seg(jb, 14);
  expect((await get(s.url.replace("master.m3u8", "seg_00014.m4s"))).status).toBe(200);
  expect(p.live(jb)?.restarts).toBe(1);
  // The player's position maps onto GOPs too: a heartbeat at 150 s is in GOP 14.
  await p.heartbeat(caller().personId, s.id, { positionMs: 150_000, paused: false, buffering: false, events: [] });
  expect(p.live(jb)?.playerSegment).toBe(14);
  during = undefined;
});

test("a failed live job ends its session at once: the origin and the heartbeat answer playback.failed", async () => {
  decision = transcode;
  const s = await start(0);
  const jb = jobOf(s.url);
  p.steer({ jobId: jb, attempt: 1 });
  await db.db.update(job).set({ state: "failed", error: "transcode.ffmpeg-failed" }).where(eq(job.id, jb));
  await p.jobFinished(jb);
  const t0 = clock;
  const r = await get(s.url.replace("master.m3u8", "seg_00003.m4s"));
  expect(r.status).toBe(410);
  expect(((await r.json()) as { code: string }).code).toBe("playback.failed");
  expect(clock).toBe(t0);
  const hb = await p
    .heartbeat(caller().personId, s.id, { positionMs: 0, paused: false, buffering: false, events: [] })
    .catch((e: Problem) => e);
  expect((hb as Problem).def.code).toBe("playback.failed");
  // The job stays failed (not cancelled), so its report names the failure.
  expect((await jobs.row(jb))?.state).toBe("failed");
});

test("a live job lost on its last attempt (its worker kept restarting) ends the session (playback.interrupted); the player's next play gets a new job", async () => {
  decision = transcode;
  const s = await start(0);
  const jb = jobOf(s.url);
  await db.db.update(job).set({ state: "failed", error: "job.lost", attempt: 3 }).where(eq(job.id, jb));
  await p.jobFinished(jb);
  const r = await get(s.url.replace("master.m3u8", "seg_00003.m4s"));
  expect(((await r.json()) as { code: string }).code).toBe("playback.interrupted");
  // Play again: a new session with a new live job and the kind's full budget, not the failed one.
  const again = await start(0);
  expect(jobOf(again.url)).not.toBe(jb);
  expect(await jobs.row(jobOf(again.url))).toMatchObject({ state: "queued", attempt: 0 });
  expect(
    (await p.heartbeat(caller().personId, again.id, { positionMs: 0, paused: false, buffering: false, events: [] }))
      .stop,
  ).toBeFalsy();
});

for (const error of ["job.lost", "job.lease-expired", "worker.stopping"])
  test(`a live job that failed as ${error} (its worker, not the file) ends with playback.interrupted; the recovery that plays marks the report`, async () => {
    decision = transcode;
    const s = await start(0);
    const jb = jobOf(s.url);
    await db.db.update(job).set({ state: "failed", error, attempt: 3 }).where(eq(job.id, jb));
    await p.jobFinished(jb);
    const r = await get(s.url.replace("master.m3u8", "seg_00003.m4s"));
    expect(r.status).toBe(410);
    expect(((await r.json()) as { code: string }).code).toBe("playback.interrupted");
    const hb = await p
      .heartbeat(caller().personId, s.id, { positionMs: 30_000, paused: false, buffering: false, events: [] })
      .catch((e: Problem) => e);
    expect((hb as Problem).def.code).toBe("playback.interrupted");
    expect((hb as Problem).def.status).toBe(410);
    // The player's new session at the position: marked as the recovery only once it plays.
    recovered.length = 0;
    const again = await start(30_000);
    const jb2 = jobOf(again.url);
    const beat = (buffering: boolean) =>
      p.heartbeat(caller().personId, again.id, { positionMs: 30_000, paused: false, buffering, events: [] });
    await beat(true);
    expect(recovered).toEqual([]);
    p.steer({ jobId: jb2, attempt: 1 });
    seg(jb2, 5); // 30 s on the 6 s grid
    expect((await get(again.url.replace("master.m3u8", "seg_00005.m4s"))).status).toBe(200);
    await beat(false);
    expect(recovered).toEqual([[s.id, again.id]]);
    await beat(false);
    expect(recovered).toHaveLength(1);
  });

test("PLAY-10: the player's new session after its own broke (a stall) marks the broken one's report once it plays", async () => {
  decision = directPlay;
  const s = await start(0);
  await p.end(caller().personId, s.id);
  recovered.length = 0;
  // Another person's session is no link.
  const other = await p.create(
    caller(),
    { itemId: copy.itemId, deviceProfile: profile, startMs: 0, recovers: "ps_01kav9ft00b9d5mpjtb9d5mpjt" },
    "LG C1",
  );
  await p.heartbeat(caller().personId, other.id, { positionMs: 0, paused: false, buffering: false, events: [] });
  expect(recovered).toEqual([]);
  const again = await p.create(
    caller(),
    { itemId: copy.itemId, deviceProfile: profile, startMs: 30_000, recovers: s.id },
    "LG C1",
  );
  await p.heartbeat(caller().personId, again.id, { positionMs: 30_000, paused: false, buffering: false, events: [] });
  expect(recovered).toEqual([[s.id, again.id]]);
});

test("PLAY-10b: a chain of tries after one stall marks every broken report once the last try plays", async () => {
  decision = directPlay;
  const a = await start(0);
  await p.end(caller().personId, a.id);
  recovered.length = 0;
  const go = (recovers: string) =>
    p.create(caller(), { itemId: copy.itemId, deviceProfile: profile, startMs: 30_000, recovers }, "LG C1");
  // The first try breaks before it plays and is ended; the second replaces it while it still runs.
  const b = await go(a.id);
  await p.end(caller().personId, b.id);
  const c = await go(b.id);
  const d = await go(c.id);
  await p.end(caller().personId, c.id);
  expect(recovered).toEqual([]);
  await p.heartbeat(caller().personId, d.id, { positionMs: 30_000, paused: false, buffering: false, events: [] });
  expect(recovered).toEqual([
    [a.id, d.id],
    [b.id, d.id],
    [c.id, d.id],
  ]);
});

test("PLAY-11: the copy's other files offer their subtitles; a pick plays that file with it and keeps it", async () => {
  decision = directPlay;
  const other: Version = {
    ...version,
    id: "mf_01kav9ft00b9d5mpjtb9d5mpjv",
    streams: [
      stream({ index: 0, kind: "video", codec: "hevc", width: 1920, height: 1080 }),
      stream({ index: 1, kind: "audio", codec: "dts", language: "en", channels: 6 }),
      stream({ index: 2, kind: "subtitle", codec: "ass", language: "it", forced: true }),
      stream({ index: 3, kind: "subtitle", codec: "ass", language: "en" }),
    ],
  };
  const bare: Version = { ...version, id: "mf_01kav9ft00b9d5mpjtb9d5mpjw", streams: version.streams.slice(0, 3) };
  copies = [{ ...copy, versions: [version, other, bare] }];
  const s = await start(0);
  expect(s.versionId).toBe(version.id);
  // A file without subtitles offers none.
  expect(s.otherVersions).toEqual([
    {
      id: other.id,
      subtitles: [
        { index: 2, language: "it", title: null, forced: true, hearingImpaired: false, image: false },
        { index: 3, language: "en", title: null, forced: false, hearingImpaired: false, image: false },
      ],
    },
  ]);
  const remembered: unknown[] = [];
  const was = deps.state.remember;
  deps.state.remember = async (_p, _i, m) => {
    remembered.push(m);
  };
  decision = { ...directPlay, versionId: other.id };
  const en = { lang: "en", forced: false, hearingImpaired: false };
  const again = await p
    .create(
      caller(),
      {
        itemId: copy.itemId,
        copyId: copy.id,
        versionId: other.id,
        subtitle: en,
        deviceProfile: profile,
        startMs: 60_000,
      },
      "LG C1",
    )
    .finally(() => {
      deps.state.remember = was;
    });
  expect(again.versionId).toBe(other.id);
  expect(again.subtitles.filter((x) => x.selected).map((x) => x.index)).toEqual([3]);
  // Back the other way: the first file's subtitles.
  expect(again.otherVersions?.map((x) => x.id)).toEqual([version.id]);
  // Kept for the title like a pick in the menu, without touching the remembered sound.
  expect(remembered).toEqual([{ audioLang: "en", subtitle: en, soundPicked: false }]);
});

test("a loss nobody comes back to within 2 minutes is no recovery and is forgotten, so the link map stays small", async () => {
  decision = transcode;
  const lose = async (deviceId: string) => {
    workers = [{ ...worker, lastSeenAt: new Date(clock).toISOString() }]; // the worker is back each time
    const s = await p.create(
      { ...caller(), deviceId },
      { itemId: copy.itemId, deviceProfile: profile, startMs: 0 },
      "TV",
    );
    await db.db
      .update(job)
      .set({ state: "failed", error: "job.lost", attempt: 3 })
      .where(eq(job.id, jobOf(s.url)));
    await p.jobFinished(jobOf(s.url));
  };
  // Three devices lose their sessions and never come back.
  for (const n of [1, 2, 3]) await lose(`dv_01kav9ft00b9d5mpjtb9d5mpj${n}`);
  const waiting = p.waitingRecoveries();
  clock += 2 * 60_000;
  // Too late: the next session of the main device after its own loss is a new playback, its report no recovery.
  await lose(caller().deviceId);
  clock += 2 * 60_000;
  workers = [{ ...worker, lastSeenAt: new Date(clock).toISOString() }];
  recovered.length = 0;
  const late = await start(0);
  p.steer({ jobId: jobOf(late.url), attempt: 1 });
  seg(jobOf(late.url), 0);
  await get(late.url.replace("master.m3u8", "seg_00000.m4s"));
  await p.heartbeat(caller().personId, late.id, { positionMs: 0, paused: false, buffering: false, events: [] });
  expect(recovered).toEqual([]);
  await p.end(caller().personId, late.id);
  // The next loss drops every stale entry: only its own waits.
  await lose("dv_01kav9ft00b9d5mpjtb9d5mpj4");
  expect(waiting).toBeGreaterThanOrEqual(3);
  expect(p.waitingRecoveries()).toBe(1);
});

test("ffmpeg failing on the file is no recovery: playback.failed, and the next session is no recovery either", async () => {
  decision = transcode;
  const s = await start(0);
  const jb = jobOf(s.url);
  await db.db.update(job).set({ state: "failed", error: "transcode.ffmpeg-failed", attempt: 3 }).where(eq(job.id, jb));
  await p.jobFinished(jb);
  const hb = await p
    .heartbeat(caller().personId, s.id, { positionMs: 0, paused: false, buffering: false, events: [] })
    .catch((e: Problem) => e);
  expect((hb as Problem).def.code).toBe("playback.failed");
  recovered.length = 0;
  const again = await start(0);
  p.steer({ jobId: jobOf(again.url), attempt: 1 });
  seg(jobOf(again.url), 0);
  await get(again.url.replace("master.m3u8", "seg_00000.m4s"));
  await p.heartbeat(caller().personId, again.id, { positionMs: 0, paused: false, buffering: false, events: [] });
  expect(recovered).toEqual([]);
});

test("PLAY-7: subtitles off still play a forced track: the audio's language first, else an untagged one", () => {
  const sub = (index: number, language: string | null, forced = true) =>
    stream({ index, kind: "subtitle", codec: "subrip", language, forced });
  const v = (...subs: ReturnType<typeof stream>[]) => ({
    ...version,
    streams: [...version.streams.slice(0, 3), ...subs],
  });
  expect(pickSubtitle(v(sub(3, "en"), sub(4, null)), null, "de")?.index).toBe(4);
  expect(pickSubtitle(v(sub(3, "und"), sub(4, "de")), null, "de")?.index).toBe(4);
  expect(pickSubtitle(v(sub(3, "ger")), null, "de")?.index).toBe(3);
  expect(pickSubtitle(v(sub(3, "en"), sub(4, null, false)), null, "de")).toBeUndefined();
});

test("C1-5: a text track before a picture twin of the same language and kind, forced ones too", () => {
  const sub = (index: number, codec: string, o: { forced?: boolean; hearingImpaired?: boolean } = {}) =>
    stream({ index, kind: "subtitle", codec, language: "en", forced: false, ...o });
  const v = (...subs: ReturnType<typeof stream>[]) => ({
    ...version,
    streams: [...version.streams.slice(0, 3), ...subs],
  });
  const full = { lang: "en", forced: false, hearingImpaired: false };
  expect(pickSubtitle(v(sub(3, "hdmv_pgs_subtitle"), sub(4, "subrip")), full, "ja")?.index).toBe(4);
  // The kind still comes first: the full picture track over an SDH text one.
  const sdh = sub(4, "subrip", { hearingImpaired: true });
  expect(pickSubtitle(v(sub(3, "hdmv_pgs_subtitle"), sdh), full, "ja")?.index).toBe(3);
  expect(pickSubtitle(v(sub(3, "hdmv_pgs_subtitle")), full, "ja")?.index).toBe(3);
  const forced = (i: number, codec: string) => sub(i, codec, { forced: true });
  expect(pickSubtitle(v(forced(3, "dvd_subtitle"), forced(4, "ass")), null, "en")?.index).toBe(4);
});

test("limits: only CPU workers cap transcodes at 1080p; a passed DV 5 self-test case allows DV 5", () => {
  const at = new Date(clock).toISOString();
  const cpu = { ...worker, lastSeenAt: at };
  const gpu = { ...worker, capabilities: { backend: "nvenc", tonemap: ["hdr10", "dv"] }, lastSeenAt: at };
  expect(limitsOf([cpu], clock)).toMatchObject({ maxHeight: 1080, dv5: false });
  const both = limitsOf([cpu, gpu], clock);
  expect(both.maxHeight).toBeUndefined();
  expect(both.dv5).toBe(true);
  // A GPU worker back from a restart with a fast probe (h264 only) beside a CPU worker with libx265: a 4K target
  // must not be HEVC, which the CPU may not encode that tall and the GPU has not proved (PLAY-15 claims).
  const x265 = { ...cpu, capabilities: { backend: "cpu", encode: ["h264", "hevc"] } };
  const fast = { ...gpu, capabilities: { backend: "nvenc", encode: ["h264"] } };
  expect(limitsOf([x265, fast], clock).encode).toEqual(["h264"]);
  expect(limitsOf([x265], clock).encode).toEqual(["h264", "hevc"]);
  // PLAY-9: HDR is kept only when a worker's probe encoded HEVC Main 10; beside a GPU, a CPU's does not count.
  expect(limitsOf([cpu, gpu], clock).hdr).toBeUndefined();
  const hdr = { ...gpu, capabilities: { backend: "nvenc", encode: ["h264", "hevc"], encodeHdr: ["hevc"] } };
  expect(limitsOf([cpu, hdr], clock).hdr).toBe(true);
  expect(limitsOf([hdr], clock).hdr).toBe(true);
  expect(limitsOf([fast], clock).hdr).toBeUndefined();
});

test("a job that ran to its end without a segment answers 404 at once (a truncated file), not 503 for minutes", async () => {
  decision = transcode;
  const s = await start(0);
  const jb = jobOf(s.url);
  p.steer({ jobId: jb, attempt: 1 });
  await db.db.update(job).set({ state: "done" }).where(eq(job.id, jb));
  const t0 = clock;
  expect((await get(s.url.replace("master.m3u8", "seg_00900.m4s"))).status).toBe(404);
  expect(clock).toBe(t0);
});

/** The worker's side of a job, by hand (other tests leave live jobs queued that a claim would take). */
const runAs = (jb: string, attempt: number) =>
  db.db.update(job).set({ state: "running", attempt }).where(eq(job.id, jb));
const ranToEnd = async (jb: string) => {
  await db.db.update(job).set({ state: "done" }).where(eq(job.id, jb));
  await p.jobFinished(jb);
};
const payloadOf = async (jb: string) => (await jobs.row(jb))?.payload as TranscodeSpec;
const stateOf = async (jb: string) => (await jobs.row(jb))?.state;

test("a seek back before where a finished job's run began runs the job again from there (W14.10)", async () => {
  decision = transcode;
  const s = await start(600_000); // segment 100
  const jb = jobOf(s.url);
  await runAs(jb, 1);
  p.steer({ jobId: jb, attempt: 1 });
  await ranToEnd(jb); // ffmpeg reached the end of the file
  // Past the run's start: the file ended early, 404 at once as before.
  expect((await get(s.url.replace("master.m3u8", "seg_01100.m4s"))).status).toBe(404);
  during = async () => {
    if ((await stateOf(jb)) !== "queued") return;
    await runAs(jb, 2);
    // The run is short enough to end before its first heartbeat: found through the job row's attempt.
    seg(jb, 10, 2);
  };
  expect((await get(s.url.replace("master.m3u8", "seg_00010.m4s"))).status).toBe(200);
  during = undefined;
  expect((await payloadOf(jb)).startSegment).toBe(10);
  // Its first heartbeat sends no restart: the attempt began where the player is.
  expect(p.steer({ jobId: jb, attempt: 2 }).restartAt).toBeUndefined();
});

test("a far seek whose restart the worker never took (its run ended first) gets a new attempt there (W14.10)", async () => {
  decision = transcode;
  const s = await start(1_200_000); // segment 200
  const jb = jobOf(s.url);
  await runAs(jb, 1);
  p.steer({ jobId: jb, attempt: 1 });
  let step = 0;
  during = async () => {
    // A native player's first look at segment 0; the run reaches the end of a short file before the next beat.
    if (step++ === 0) await ranToEnd(jb);
    if ((await stateOf(jb)) !== "queued") return;
    await runAs(jb, 2);
    seg(jb, 0, 2);
  };
  const t0 = clock;
  expect((await get(s.url.replace("master.m3u8", "seg_00000.m4s"))).status).toBe(200);
  during = undefined;
  expect((await payloadOf(jb)).startSegment).toBe(0);
  expect(clock - t0).toBeLessThan(2_000);
});

// --- Casting (W6.12) ----------------------------------------------------------------------------------------------

const cast = (startMs = 0) =>
  p.create({ ...caller(), cast: true }, { itemId: copy.itemId, deviceProfile: CAST_PROFILE, startMs }, "Chromecast");

test("cast, direct play: the URL opens only its session, closes with it (no grace) and expires", async () => {
  decision = directPlay;
  const s = await cast(1_200_000);
  const [row] = await db.db.select().from(playbackSession).where(eq(playbackSession.id, s.id));
  // The rest of the item (2 h − 20 min) plus the slack, not the usual 24–48 h day grid.
  expect(row?.until?.getTime()).toBe(clock + 7_200_000 - 1_200_000 + CAST_SLACK_MS);
  expect((await get(s.url, { range: "bytes=0-0" })).status).toBe(206);
  expect((await get(s.url, { range: "bytes=0-0" })).headers.get("access-control-allow-origin")).toBe("*");
  // Another session's path under this token: refused.
  expect((await get(s.url.replace(/ps_[0-9a-z]+/, "ps_01kav9ft00b9d5mpjtb9d5mpjt"))).status).toBe(404);
  await p.end(caller().personId, s.id);
  expect((await get(s.url, { range: "bytes=0-0" })).status).toBe(410);
});

test("cast: the token expires at the session's end of life even while it is open", async () => {
  decision = directPlay;
  const s = await cast(0);
  clock += 7_200_000 + CAST_SLACK_MS + 1000;
  expect((await get(s.url, { range: "bytes=0-0" })).status).toBe(410);
  await p.end(caller().personId, s.id);
});

test("cast, transcode: playlist with CORS while open, 410 once ended; an ordinary session keeps the day grid", async () => {
  const s = await cast(0);
  const master = await get(s.url);
  expect(master.status).toBe(200);
  expect(master.headers.get("access-control-allow-origin")).toBe("*");
  await p.end(caller().personId, s.id);
  expect((await get(s.url)).status).toBe(410);
  const plain = await start(0);
  const [row] = await db.db.select().from(playbackSession).where(eq(playbackSession.id, plain.id));
  expect(row?.until).toBeNull();
  await p.end(caller().personId, plain.id);
});

// --- Play before the library is analysed (W8b.2) ---------------------------------------------------------------------

const unprobed = { ...version, container: null, durationMs: null, bitrateKbps: null, streams: [] };
const unprobedCopy = { ...copy, versions: [unprobed] };
const problemOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e as Problem;
  }
  throw new Error("no problem");
};

test("Play on an unprobed file runs its probe first in the queue, waits for it and plays", async () => {
  copies = [unprobedCopy];
  probes.set(version.id, { path: join(media, "film.mkv"), probed: false, error: null });
  // A scan queued another file's probe earlier; this one's is queued too, behind it.
  await jobs.enqueue("transcode.probe", { kind: "probe", source: { path: "/m/older.mkv" } }, { dedupeKey: "mf_older" });
  clock += 1000;
  // The stand-in worker: claims the first probe due, finishes it, and core.files stores the streams.
  const claimed: string[] = [];
  during = async () => {
    const c = await jobs.claim({ kinds: ["transcode.probe"], by: "wk" });
    if (!c) return;
    claimed.push((c.payload as { source: { path: string } }).source.path);
    await jobs.complete(c.id, c.attempt, {});
    const f = probes.get(version.id);
    if (f && claimed.length === 1) f.probed = true;
  };
  const before = clock;
  const s = await start();
  expect(claimed[0]).toBe(join(media, "film.mkv"));
  expect(clock - before).toBeLessThan(2000);
  expect(s.mode).toBe("transcode");
  expect(s.audio.map((a) => a.index)).toEqual([1, 2]);
  await p.end(caller().personId, s.id);
});

test("still unprobed after the wait: playback.analysing, never a decision on no streams, and a kept report", async () => {
  copies = [unprobedCopy];
  probes.set(version.id, { path: join(media, "film.mkv"), probed: false, error: null });
  const calls = decided.length;
  const err = await problemOf(start());
  expect(err.def.code).toBe("playback.analysing");
  expect(err.def.status).toBe(503);
  expect(decided.length).toBe(calls);
  expect(reported.at(-1)?.error?.code).toBe("playback.analysing");
  expect(opened.at(-1)?.decision).toMatchObject({ mode: "unsupported", versionId: version.id });
});

test("a probe that failed for good: playback.unreadable with its code, and a kept report", async () => {
  copies = [unprobedCopy];
  probes.set(version.id, { path: join(media, "film.mkv"), probed: false, error: "probe.unreadable" });
  const err = await problemOf(start());
  expect(err.def.code).toBe("playback.unreadable");
  expect(err.params).toEqual({ code: "probe.unreadable" });
  expect(reported.at(-1)?.error?.message).toContain("(probe.unreadable)");
});

test("an unprobed second version does not hold up a probed one; an unsupported start leaves a report", async () => {
  copies = [{ ...copy, versions: [version, { ...unprobed, id: "mf_01kav9ft00b9d5mpjtb9d5mpjv" }] }];
  probes.set("mf_01kav9ft00b9d5mpjtb9d5mpjv", { path: "/m/other.mkv", probed: false, error: null });
  const before = clock;
  const s = await start();
  expect(clock).toBe(before);
  await p.end(caller().personId, s.id);

  decision = { mode: "unsupported", versionId: version.id, reasons: [{ code: "no-worker", params: { need: "av1" } }] };
  const err = await problemOf(start());
  expect(err.def.code).toBe("playback.unsupported");
  expect(opened.at(-1)?.decision.reasons).toEqual([{ code: "no-worker", params: { need: "av1" } }]);
  expect(reported.at(-1)?.error?.code).toBe("playback.unsupported");
});

test("PLAY-14: sidecar text subtitles are converted with the embedded ones, offered with URLs, burned in from their file", async () => {
  await db.db.delete(playbackExtract);
  await db.db.delete(job).where(eq(job.kind, "transcode.subtitles"));
  const side = (index: number, codec: string, file: string, language: string) =>
    stream({ index, kind: "subtitle", codec, language, external: true, sidecar: file });
  const two: Version = {
    ...version,
    streams: [
      ...version.streams.slice(0, 4),
      side(4, "subrip", "film.en.srt", "en"),
      side(5, "hdmv_pgs_subtitle", "film.de.sup", "de"),
    ],
  };
  copies = [{ ...copy, versions: [two] }];
  const own = deps.version;
  // The session reads its version back by ID: the one the catalogue answers now.
  deps.version = async (id) => copies.flatMap((c) => c.versions).find((v) => v.id === id);
  try {
    const s = await start();
    // Offered: the embedded SRT, the sidecar SRT (no URL until extracted), the image sidecar (burned in, never a URL).
    expect(s.subtitles.map((x) => [x.index, x.language, x.image])).toEqual([
      [3, "de", false],
      [4, "en", false],
      [5, "de", true],
    ]);
    const claimed = await jobs.claim({ kinds: ["transcode.subtitles"], by: "wk_x" });
    expect(claimed?.payload).toMatchObject({
      tracks: [0],
      sidecars: [{ track: 1, source: { path: join(media, "film.en.srt") } }],
    });
    const dir = outputDir(cache, claimed?.id ?? "", claimed?.attempt ?? 1);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "sub_0.vtt"), "WEBVTT\n");
    writeFileSync(join(dir, "sub_1.vtt"), "WEBVTT\n\n00:01.000 --> 00:02.000\nHello\n");
    await jobs.complete(claimed?.id ?? "", claimed?.attempt ?? 1, {
      tracks: [
        { track: 0, output: "sub_0.vtt", cues: 0 },
        { track: 1, output: "sub_1.vtt", cues: 1 },
      ],
      failed: [],
    });
    const again = await p.switchTracks(caller().personId, s.id, { subtitle: 4, positionMs: 0 });
    const url = again.subtitles.find((t) => t.index === 4)?.url ?? "";
    expect(url).toMatch(/\/sub_1\.vtt$/);
    expect(await (await get(url)).text()).toContain("Hello");
    expect(again.subtitles.find((t) => t.index === 5)?.url).toBeNull();

    // A sidecar added later: the done job asked for less, so the next session queues the extraction again.
    copies = [{ ...copy, versions: [{ ...two, streams: [...two.streams, side(6, "webvtt", "film.it.vtt", "it")] }] }];
    await start();
    const next = await jobs.claim({ kinds: ["transcode.subtitles"], by: "wk_x" });
    expect((next?.payload as { sidecars: { track: number }[] } | undefined)?.sidecars.map((x) => x.track)).toEqual([
      1, 3,
    ]);

    // The image sidecar burned in: the live job reads it from its own file, as its track 0.
    copies = [{ ...copy, versions: [two] }];
    const t = transcode.target as NonNullable<Decision["target"]>;
    decision = { ...transcode, target: { ...t, burnIn: { track: 0, image: true } } };
    const burned = await p.switchTracks(caller().personId, s.id, { subtitle: 5, positionMs: 0 });
    const live = await jobs.row(jobOf(burned.url));
    expect((live?.payload as TranscodeSpec | undefined)?.burnIn).toEqual({
      track: 0,
      image: true,
      source: { path: join(media, "film.de.sup") },
      canvas: { width: 3840, height: 2160 },
    });
  } finally {
    deps.version = own;
  }
});

test("decision 29: a PGS canvas is the 16:9 frame around the stored picture", () => {
  expect(pgsCanvas({ width: 1920, height: 804 })).toEqual({ width: 1920, height: 1080 });
  expect(pgsCanvas({ width: 1920, height: 1080 })).toEqual({ width: 1920, height: 1080 });
  expect(pgsCanvas({ width: 1440, height: 1080 })).toEqual({ width: 1920, height: 1080 });
  expect(pgsCanvas({ width: 3840, height: 1600 })).toEqual({ width: 3840, height: 2160 });
  expect(pgsCanvas({ width: null, height: null })).toBeUndefined();
});

test("TV-N5, PLAY-10b: only a refused burn-in is skipped on the next start, and the title keeps its subtitle", async () => {
  const remembered: unknown[] = [];
  const written: unknown[] = [];
  const own = deps.state.remember;
  const ownProgress = deps.state.progress;
  deps.state.remember = async (_p, _i, x) => {
    remembered.push(x.subtitle);
  };
  deps.state.progress = async (_p, _i, x) => {
    written.push(x.subtitle);
    return undefined as never;
  };
  try {
    const t = transcode.target as NonNullable<Decision["target"]>;
    const burn: Decision = { ...transcode, target: { ...t, burnIn: { track: 1, image: true } } };
    const hb = (code: string) => ({
      positionMs: 18_000,
      paused: false,
      buffering: true,
      events: [],
      error: { code, message: code },
    });
    const burned = async () => {
      const s = await start(0);
      decision = burn;
      return p.switchTracks(caller().personId, s.id, { subtitle: 4, positionMs: 18_000 });
    };

    // A network error before the first segment, then the person leaves: no burn-in failure, the next start keeps it.
    let b = await burned();
    await p.heartbeat(caller().personId, b.id, hb("hls.manifestLoadError"));
    await p.end(caller().personId, b.id);
    decision = transcode;
    let next = await start(18_000);
    expect(next.subtitleDropped).toBeUndefined();
    await p.end(caller().personId, next.id);

    // The player refused the burned-in stream: the next start on this device (its recovery, Retry) plays without.
    b = await burned();
    await p.heartbeat(caller().personId, b.id, hb("media.4"));
    await p.end(caller().personId, b.id);
    decision = transcode;
    const de = { lang: "de", forced: false, hearingImpaired: false };
    written.length = 0;
    next = await p.create(
      caller(),
      { itemId: copy.itemId, deviceProfile: profile, startMs: 18_000, subtitle: de },
      "LG C1",
    );
    expect(next.subtitleDropped).toBe(true);
    expect(decided.at(-1)?.subtitle).toBeNull();
    expect(next.subtitles.some((x) => x.selected)).toBe(false);
    // The pick is never cleared: neither remembered as none nor written as none by the session without it.
    await p.heartbeat(caller().personId, next.id, { positionMs: 20_000, paused: false, buffering: false, events: [] });
    await p.end(caller().personId, next.id);
    expect(remembered).not.toContain(null);
    expect(written).toEqual([de, de]);
    // Only that one start: the one after it is an ordinary start again.
    expect((await start(0)).subtitleDropped).toBeUndefined();

    // A burn-in that did show a picture is no failed burn-in, whatever error comes later.
    const s2 = await start(0);
    decision = burn;
    const ok = await p.switchTracks(caller().personId, s2.id, { subtitle: 4, positionMs: 0 });
    const jb = jobOf(ok.url);
    p.steer({ jobId: jb, attempt: 1 });
    seg(jb, 0);
    expect((await get(ok.url.replace("master.m3u8", "seg_00000.m4s"))).status).toBe(200);
    await p.heartbeat(caller().personId, ok.id, hb("media.4"));
    await p.end(caller().personId, ok.id);
    decision = transcode;
    expect((await start(0)).subtitleDropped).toBeUndefined();
  } finally {
    deps.state.remember = own;
    deps.state.progress = ownProgress;
  }
});

test("a picked version plays alone; gone or unplayable here, the copy's others play and the answer says versionDropped", async () => {
  writeFileSync(join(media, "other.mkv"), "x");
  const other = { ...version, id: "mf_01kav9ft00b9d5mpjtb9d5mpjw", path: "other.mkv" };
  copies = [{ ...copy, versions: [version, other] }];
  const pickStart = (versionId: string) =>
    p.create(caller(), { itemId: copy.itemId, deviceProfile: profile, versionId }, "LG C1");
  const picked = await pickStart(other.id);
  expect([picked.versionId, picked.versionDropped]).toEqual([other.id, undefined]);
  await p.end(caller().personId, picked.id);

  refuse = other.id;
  const fell = await pickStart(other.id);
  expect([fell.versionId, fell.versionDropped]).toEqual([version.id, true]);
  await p.end(caller().personId, fell.id);

  const gone = await pickStart("mf_01kav9ft00b9d5mpjtb9d5mpjx");
  expect([gone.versionId, gone.versionDropped]).toEqual([version.id, true]);
  await p.end(caller().personId, gone.id);
});

test("files equal on the sound: the one with the remembered subtitle plays; a picked version still wins", async () => {
  // Rock of Ages: two files with the same sound; only the second has the English subtitle the title remembers.
  writeFileSync(join(media, "subs.mkv"), "x");
  const bare: Version = { ...version, streams: version.streams.slice(0, 3) };
  const subbed: Version = {
    ...bare,
    id: "mf_01kav9ft00b9d5mpjtb9d5mpjw",
    path: "subs.mkv",
    streams: [...bare.streams, stream({ index: 3, kind: "subtitle", codec: "subrip", language: "en" })],
  };
  copies = [{ ...copy, versions: [bare, subbed] }];
  decision = directPlay;
  firstWins = true;
  const en = { lang: "en", forced: false, hearingImpaired: false };
  const run = async (o: { subtitle?: typeof en | null; versionId?: string }) => {
    const s = await p.create(caller(), { itemId: copy.itemId, deviceProfile: profile, ...o }, "LG C1");
    await p.end(caller().personId, s.id);
    return [s.versionId, s.subtitles.find((x) => x.selected)?.language ?? null];
  };
  expect(await run({ subtitle: en })).toEqual([subbed.id, "en"]);
  // Subtitles off: the best file, as before.
  expect(await run({ subtitle: null })).toEqual([bare.id, null]);
  expect(await run({ subtitle: en, versionId: bare.id })).toEqual([bare.id, null]);
  // The sound still comes first: a file without the remembered sound loses even with the subtitle.
  const was = deps.state.defaults;
  deps.state.defaults = async () => ({ copyId: copy.id, subtitle: en, audioLang: "de" });
  copies = [{ ...copy, versions: [{ ...subbed, streams: subbed.streams.filter((x) => x.language !== "de") }, bare] }];
  try {
    expect(await run({})).toEqual([bare.id, null]);
  } finally {
    deps.state.defaults = was;
  }
});

// A Matroska header whose Segment says 1000 bytes, and the file ends right behind it (core/files cutoff.ts).
const CUT_MKV = Buffer.from([
  ...[0x1a, 0x45, 0xdf, 0xa3, 0x83, 0x42, 0x86, 0x80, 0x18, 0x53, 0x80, 0x67],
  ...[0x01, 0, 0, 0, 0, 0, 0x03, 0xe8],
]);

test("a cut-off file: a resume is refused at once with a kept report, its start plays, a whole version goes first", async () => {
  writeFileSync(join(media, "cut.mkv"), CUT_MKV);
  const cut = { ...version, id: "mf_01kav9ft00b9d5mpjtb9d5mpjy", path: "cut.mkv" };
  copies = [{ ...copy, versions: [cut] }];
  const err = await problemOf(start(5_246_000));
  expect(err.def.code).toBe("playback.unreadable");
  expect(err.params).toEqual({ code: "probe.incomplete" });
  expect(reported.at(-1)?.error?.message).toContain("(probe.incomplete)");
  // From the front it plays as far as it goes.
  const front = await start(0);
  expect(front.versionId).toBe(cut.id);
  await p.end(caller().personId, front.id);

  copies = [{ ...copy, versions: [cut, version] }];
  const s = await start(5_246_000);
  expect(s.versionId).toBe(version.id);
  await p.end(caller().personId, s.id);
  // Picked by hand it cannot resume either: the whole one plays and the answer says so.
  const input = { itemId: copy.itemId, deviceProfile: profile, versionId: cut.id, startMs: 5_246_000 };
  const picked = await p.create(caller(), input, "LG C1");
  expect([picked.versionId, picked.versionDropped]).toEqual([version.id, true]);
  await p.end(caller().personId, picked.id);
});

test("a start given up on before any picture keeps its report; one that got a picture or was left early does not", async () => {
  const none = () => reported.filter((e) => e.neverStarted).length;
  const before = none();
  const early = await start();
  await p.end(caller().personId, early.id);
  expect(none()).toBe(before);

  const s = await start();
  p.steer({ jobId: jobOf(s.url), attempt: 1 });
  expect((await get(s.url.replace("master.m3u8", "seg_00020.m4s"))).status).toBe(503);
  // The heartbeat takes the wait along; the end still knows.
  await p.heartbeat(caller().personId, s.id, { positionMs: 0, paused: false, buffering: true, events: [] });
  await p.end(caller().personId, s.id);
  expect(none()).toBe(before + 1);
  // The worker is asked for ffmpeg's capture as it stops.
  expect(p.steer({ jobId: jobOf(s.url), attempt: 1 })).toEqual({ cancel: true, capture: true });

  const late = await start();
  p.steer({ jobId: jobOf(late.url), attempt: 1 });
  expect((await get(late.url.replace("master.m3u8", "seg_00020.m4s"))).status).toBe(503);
  seg(jobOf(late.url), 20);
  expect((await get(late.url.replace("master.m3u8", "seg_00020.m4s"))).status).toBe(200);
  await p.end(caller().personId, late.id);
  expect(none()).toBe(before + 1);
});
