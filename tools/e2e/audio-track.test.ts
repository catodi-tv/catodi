// The sound track a player gets is the one the menu shows (27 Nov, The Road to El Dorado on the C1: Greek E-AC-3 first
// and default-flagged, English DTS second; the menu said English, the TV played Greek, switching changed nothing).
// A generated MKV with a 440 Hz Greek E-AC-3 track (default) and a 1000 Hz English DTS track goes through the real
// decide() with the C1's profile, the server's sessions and the real worker code (ffmpeg on PATH); the test then
// fetches what the player would (HLS init and first segment, or the direct-play file) and tells the tracks apart by
// their language tag and their tone. Each path: the start in English, a switch to Greek and back. Then the next start
// follows the remembered pick (video.state track memory, faked here the way it answers). Last, a better version
// without Greek joins the copy: a remembered Greek still starts the lesser file in Greek (language beats resolution).
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Version } from "@catodi/files";
import { createJobs, job, jobState } from "@catodi/jobs";
import { createLogger } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import { decide } from "@catodi/playback-decision";
import { reference } from "@catodi/playback-decision/reference";
import { createShare, shareKey } from "@catodi/share";
import { testDb } from "@catodi/testdb";
import { type ClaimedJob, outputDir } from "@catodi/transcode";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Viewer } from "../../products/video/catalog/index.ts";
import { mountMedia } from "../../products/video/playback/index.ts";
import { type Caller, createPlayback } from "../../products/video/playback/playback.ts";
import {
  derivedFile,
  playbackExtract,
  playbackKeyframes,
  playbackSession,
} from "../../products/video/playback/schema.ts";
import { runJob } from "../../workers/transcode/jobs.ts";

setDefaultTimeout(120_000);
type Session = Awaited<ReturnType<ReturnType<typeof createPlayback>["create"]>>;
/** The ffprobe stream fields read here. */
type Probed = {
  index: number;
  codec_type: "video" | "audio" | "subtitle";
  codec_name: string;
  profile?: string;
  level?: number;
  channels?: number;
  width?: number;
  height?: number;
  tags?: { language?: string };
  disposition: { default: number };
};
const ffmpeg = Bun.which("ffmpeg");
const ffprobe = Bun.which("ffprobe");
const on = !!ffmpeg && !!ffprobe && !!process.env.TEST_DATABASE_URL;

const GREEK = 440;
const ENGLISH = 1000;

test.skipIf(!on)("the delivered sound is the chosen track: direct stream, transcode and prepared file", async () => {
  const db = await testDb({ playbackSession, playbackExtract, playbackKeyframes, derivedFile, job, jobState, event });
  const tmp = mkdtempSync(join(tmpdir(), "catodi-audio-track-"));
  afterAll(async () => {
    await db.drop();
    rmSync(tmp, { recursive: true, force: true });
  });
  const media = join(tmp, "media");
  const cache = join(tmp, "cache");
  mkdirSync(media);
  const src = join(media, "film.mkv");
  const run = (args: string[]) => {
    const r = Bun.spawnSync(args);
    if (r.exitCode !== 0) throw new Error(r.stderr.toString().slice(-500));
    return r.stdout;
  };
  run([
    ffmpeg as string,
    ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=8"],
    ...["-f", "lavfi", "-i", `sine=frequency=${GREEK}:duration=8`],
    ...["-f", "lavfi", "-i", `sine=frequency=${ENGLISH}:duration=8`],
    ...["-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-preset", "ultrafast"],
    ...["-g", "25", "-keyint_min", "25", "-sc_threshold", "0"],
    ...["-c:a:0", "eac3", "-b:a:0", "192k", "-filter:a:1", "aformat=channel_layouts=5.1(side)", "-c:a:1", "dca"],
    ...["-strict", "-2", "-metadata:s:a:0", "language=gre", "-metadata:s:a:1", "language=eng"],
    ...["-disposition:a:0", "default", "-disposition:a:1", "0", src],
  ]);
  const probe = JSON.parse(
    run([ffprobe as string, "-v", "error", "-show_format", "-show_streams", "-of", "json", src]).toString(),
  );
  const lang: Record<string, string> = { gre: "el", eng: "en" };
  const film: Version = {
    id: "mf_01kav9ft00b9d5mpjtb9d5mpjt",
    libraryId: "lb_01kav9ft00b9d5mpjtb9d5mpjt",
    itemId: "it_01kav9ft00b9d5mpjtb9d5mpjt",
    path: "film.mkv",
    folder: null,
    size: Number(probe.format.size),
    container: probe.format.format_name,
    durationMs: Math.round(Number(probe.format.duration) * 1000),
    bitrateKbps: Math.round(Number(probe.format.bit_rate) / 1000),
    edition: null,
    streams: (probe.streams as Probed[]).map((s) => ({
      index: s.index,
      kind: s.codec_type,
      codec: s.codec_name,
      language: lang[s.tags?.language ?? ""] ?? null,
      title: null,
      default: s.disposition.default === 1,
      forced: false,
      hearingImpaired: false,
      channels: s.channels ?? null,
      width: s.width ?? null,
      height: s.height ?? null,
      hdr: s.codec_type === "video" ? "sdr" : null,
      dvProfile: null,
      bitDepth: s.codec_type === "video" ? 8 : null,
      profile: s.profile ?? null,
      level: s.level ?? null,
      interlaced: false,
      external: false,
    })),
    missingSince: null,
    addedAt: "2026-11-27T10:00:00Z",
  };
  await db.db
    .insert(playbackKeyframes)
    .values({ fileId: film.id, timesMs: [0, 1, 2, 3, 4, 5, 6, 7].map((s) => s * 1000) });

  const log = createLogger("error", () => {});
  const events = createEvents({ db, log });
  const kinds = ["live", "prepare", "subtitles", "trickplay", "keyframes"].map((k) => [`transcode.${k}`, {}] as const);
  const jobs = createJobs({ db, events, log, kinds: new Map(kinds) });
  let remembered: string | null = null;
  /** The copy's versions, best first (the last step puts a better one without Greek in front). */
  let versions: Version[] = [film];
  const share = createShare(shareKey(tmp));
  const p = createPlayback({
    db,
    events,
    jobs,
    audit: { record: async () => {} },
    catalog: {
      copies: async () => [{ id: "cp_en", itemId: film.itemId ?? "", edition: null, audioLanguage: "en", versions }],
    },
    library: async () => ({ paths: [media] }),
    version: async (id) => versions.find((v) => v.id === id),
    probeOf: async () => ({ path: "", probed: true, error: null }),
    workers: async () => [
      {
        id: "wk_01kav9ft00b9d5mpjtb9d5mpjt",
        name: "cpu",
        capabilities: { backend: "cpu", encode: ["h264"], tonemap: [] },
        lastSeenAt: new Date().toISOString(),
      },
    ],
    // Track memory as video.state keeps it: the language last picked, an override only when not the copy's own.
    state: {
      defaults: async (_p, _i, _c, copyId) => ({
        copyId: copyId ?? "cp_en",
        subtitle: null,
        audioLang: remembered === "en" ? null : remembered,
      }),
      progress: async () => {},
      remember: async (_p, _i, m) => {
        remembered = m.audioLang;
      },
      markers: async () => [],
    },
    reports: { open: async () => {}, events: async () => ({ kept: false }), close: async () => {} },
    share,
    cache,
    cacheLimit: () => 10 * 1024 ** 3,
    decide,
    log,
  });
  const app = new Hono();
  mountMedia(app, share, () => p);
  const caller: Caller = {
    personId: "us_01kav9ft00b9d5mpjtb9d5mpjt",
    personName: "Max",
    profile: { id: "pr_01kav9ft00b9d5mpjtb9d5mpjt", name: "Max" },
    deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpjt",
    viewer: {} as Viewer,
  };
  const env = { backend: "cpu" as const, ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: tmp };

  /** Claims the queued job of `kind` and runs it with the worker's own code into its cache folder. */
  async function work(kind: "live" | "prepare") {
    const c = await jobs.claim({ kinds: [`transcode.${kind}`], by: "wk_01kav9ft00b9d5mpjtb9d5mpjt" });
    if (!c) throw new Error(`no ${kind} job`);
    const dir = outputDir(cache, c.id, c.attempt);
    mkdirSync(dir, { recursive: true });
    const claimed = { jobId: c.id, attempt: c.attempt, kind, spec: c.payload, leaseMs: 60_000 } as ClaimedJob;
    const out = await runJob(env, {
      job: claimed,
      signal: new AbortController().signal,
      dir,
      publish: async () => {},
      attach: () => {},
      takeRestart: () => undefined,
    });
    expect(out).toMatchObject({ ok: true });
    await jobs.complete(c.id, c.attempt);
  }

  const fetchBytes = async (url: string) => {
    const r = await app.request(url);
    expect(r.status).toBeLessThan(300);
    return new Uint8Array(await r.arrayBuffer());
  };

  /** What a player gets: the HLS init plus first segment, or the direct-play file. Language and tone of its sound. */
  async function heard(s: Session): Promise<{ language: string; hz: number; tracks: number }> {
    let bytes: Uint8Array;
    if (s.mode === "direct-play") bytes = await fetchBytes(s.url);
    else {
      await work("live");
      const base = s.url.replace(/master\.m3u8$/, "");
      const media = new TextDecoder().decode(await fetchBytes(`${base}media.m3u8`));
      const first = media.split("\n").find((l) => l && !l.startsWith("#"));
      bytes = Buffer.concat([await fetchBytes(`${base}init.mp4`), await fetchBytes(`${base}${first}`)]);
    }
    const file = join(tmp, `heard-${Math.random()}.mp4`);
    await Bun.write(file, bytes);
    const info = JSON.parse(
      run([
        ...[ffprobe as string, "-v", "error", "-select_streams", "a"],
        ...["-show_entries", "stream=index:stream_tags=language:stream_disposition=default", "-of", "json", file],
      ]).toString(),
    );
    type A = { tags?: { language?: string }; disposition: { default: number } };
    const audio: A[] = info.streams;
    // A player plays the default-flagged track, else the first one; with several, the played one must be both.
    const played = audio.find((a) => a.disposition.default === 1) ?? audio[0];
    expect(played).toBe(audio[0]);
    const pcm = run([
      ...[ffmpeg as string, "-v", "error", "-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "16000"],
      ...["-t", "1", "-f", "s16le", "-"],
    ]);
    const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2));
    let crossings = 0;
    for (let i = 1; i < samples.length; i++) if ((samples[i - 1] ?? 0) < 0 !== (samples[i] ?? 0) < 0) crossings++;
    return {
      language: played?.tags?.language ?? "",
      hz: Math.round(crossings / 2 / (samples.length / 16000)),
      tracks: audio.length,
    };
  }
  const near = (hz: number) => (Math.abs(hz - ENGLISH) < 50 ? "en" : Math.abs(hz - GREEK) < 30 ? "el" : `${hz} Hz`);
  const check = async (s: Session, want: "en" | "el", mode: Session["mode"]) => {
    expect(s.mode).toBe(mode);
    expect(s.audio.find((a) => a.selected)?.language).toBe(want);
    const h = await heard(s);
    expect({ language: h.language, tone: near(h.hz) }).toEqual({ language: want === "en" ? "eng" : "gre", tone: want });
  };
  const switchTo = (s: Session, language: "en" | "el") =>
    p.switchTracks(caller.personId, s.id, {
      audio: film.streams.find((x) => x.kind === "audio" && x.language === language)?.index,
      positionMs: 0,
    });
  // The containers tv-web declares on the C1 (its report of 27 Nov): no MKV, so the source never plays directly.
  const c1 = { ...reference("c1"), containers: ["mp4", "webm", "mpegts"] };
  const start = (profile = c1) => p.create(caller, { itemId: film.itemId ?? "", deviceProfile: profile }, "LG TV");

  // Direct stream (MKV on the C1: video copied): English starts though Greek is first and default; DTS → E-AC-3,
  // Greek's E-AC-3 copied.
  const ds = await start();
  await check(ds, "en", "direct-stream");
  const dsEl = await switchTo(ds, "el");
  await check(dsEl, "el", "direct-stream");
  await check(await switchTo(dsEl, "en"), "en", "direct-stream");
  await p.end(caller.personId, ds.id);

  // Transcode (a 240p cap: the video encoded too).
  const tc = await start({ ...c1, maxHeight: 240 });
  await check(tc, "en", "transcode");
  await check(await switchTo(tc, "el"), "el", "transcode");
  await check(await switchTo(tc, "en"), "en", "transcode");
  await p.end(caller.personId, tc.id);

  // The prepared MP4 the first C1 session queued: English first and default, played directly.
  await work("prepare");
  const pp = await start();
  await check(pp, "en", "direct-play");
  // Greek, switched to: streamed alone (a switch queues no prepared file of its own); back to English, the file again.
  const ppEl = await switchTo(pp, "el");
  await check(ppEl, "el", "direct-stream");
  const ppEn = await switchTo(ppEl, "en");
  expect(ppEn.url).not.toBe(ppEl.url);
  await check(ppEn, "en", "direct-play");
  const [row] = await db.db.select().from(playbackSession).where(eq(playbackSession.id, pp.id));
  expect(row?.preparedJob).not.toBeNull();
  await p.end(caller.personId, pp.id);

  // Greek picked: the next start delivers Greek (streamed, the English file does not carry it first) and queues
  // Greek's own prepared file, which the start after plays directly. English again clears it.
  const pick = await start();
  await switchTo(pick, "el");
  await p.end(caller.personId, pick.id);
  expect(remembered as string | null).toBe("el");
  const next = await start();
  await check(next, "el", "direct-stream");
  await p.end(caller.personId, next.id);
  await work("prepare");
  const nextPrepared = await start();
  await check(nextPrepared, "el", "direct-play");
  await check(await switchTo(nextPrepared, "en"), "en", "direct-play");
  await p.end(caller.personId, nextPrepared.id);
  await check(await start(), "en", "direct-play");

  // A better file (720p, English AAC only) in front of the film: with Greek remembered the start still takes the
  // lesser film, delivered in Greek from its prepared file; with English it is the better file.
  const bestSrc = join(media, "best.mkv");
  run([
    ffmpeg as string,
    ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25:duration=8"],
    ...["-f", "lavfi", "-i", `sine=frequency=${ENGLISH}:duration=8`],
    ...["-map", "0", "-map", "1", "-c:v", "libx264", "-preset", "ultrafast", "-g", "25", "-keyint_min", "25"],
    ...["-sc_threshold", "0", "-c:a", "aac", "-metadata:s:a:0", "language=eng", bestSrc],
  ]);
  const size = Bun.file(bestSrc).size;
  const best: Version = {
    ...film,
    id: "mf_01kav9ft00b9d5mpjtb9d5mpjw",
    path: "best.mkv",
    size,
    streams: [
      { ...(film.streams[0] as Version["streams"][number]), width: 1280, height: 720 },
      { ...(film.streams.find((x) => x.language === "en") as Version["streams"][number]), index: 1, codec: "aac" },
    ],
  };
  await db.db
    .insert(playbackKeyframes)
    .values({ fileId: best.id, timesMs: [0, 1, 2, 3, 4, 5, 6, 7].map((x) => x * 1000) });
  versions = [best, film];
  remembered = "el";
  const lesser = await start();
  expect(lesser.versionId).toBe(film.id);
  await check(lesser, "el", "direct-play");
  await p.end(caller.personId, lesser.id);
  remembered = null;
  const better = await start();
  expect(better.versionId).toBe(best.id);
  await check(better, "en", "direct-stream");
  await p.end(caller.personId, better.id);
});
