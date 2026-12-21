// Opt-in: seeks through a real 2 h 15 min film (read-only test library) with a same-host CPU worker stand-in that runs
// ffmpeg and follows the origin's steering (restartAt, throttle, cancel). Prints the time to each segment.
//   CATODI_REAL_HLS=1 CATODI_REAL_HLS_FILE=/path/to/film.mp4 PATH=.local/tools:$PATH taskset -c 0-7 bun test products/video/playback/real.test.ts
// The worker here is a test stand-in, not workers/transcode (W3.3 owns buildArgv); its argv comes from the ffmpeg
// formats documentation (hls muxer: hls_time, hls_segment_type fmp4, temp_file, start_number).
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Version } from "@catodi/files";
import { createJobs, job, jobState } from "@catodi/jobs";
import { createLogger } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import type { Decision } from "@catodi/playback-decision";
import { createShare, shareKey } from "@catodi/share";
import { testDb } from "@catodi/testdb";
import { outputDir, type TranscodeSpec } from "@catodi/transcode";
import { Hono } from "hono";
import type { Viewer } from "../catalog/index.ts";
import { mountMedia } from "./index.ts";
import { createPlayback, noReports, noState } from "./playback.ts";
import { playbackExtract, playbackSession } from "./schema.ts";

// The film is named by the runner, never in the repo (its file names are the household's).
const SOURCE = process.env.CATODI_REAL_HLS_FILE ?? "";
const FOLDER = dirname(SOURCE);
const FILE = basename(SOURCE);
const on = process.env.CATODI_REAL_HLS === "1" && SOURCE !== "" && existsSync(SOURCE);
/** A seek must start playing within this: the first segment of the new run served. */
const BUDGET_MS = 8000;

test.skipIf(!on)(
  "seek anywhere in a 2 h film: each far seek restarts the job and its segment arrives within the budget",
  async () => {
    const db = await testDb({ playbackSession, playbackExtract, job, jobState, event });
    const tmp = mkdtempSync(join(tmpdir(), "catodi-real-hls-"));
    const cache = join(tmp, "cache");
    afterAll(async () => {
      await db.drop();
      rmSync(tmp, { recursive: true, force: true });
    });
    const log = createLogger("error", () => {});
    const events = createEvents({ db, log });
    const jobs = createJobs({
      db,
      events,
      log,
      kinds: new Map(["transcode.live", "transcode.subtitles", "transcode.trickplay"].map((k) => [k, {}])),
    });
    const probe = JSON.parse(
      await new Response(
        Bun.spawn(["ffprobe", "-v", "error", "-show_format", "-show_streams", "-of", "json", join(FOLDER, FILE)])
          .stdout,
      ).text(),
    );
    const version: Version = {
      id: "mf_01kav9ft00b9d5mpjtb9d5mpjt",
      libraryId: "lb_01kav9ft00b9d5mpjtb9d5mpjt",
      itemId: "it_01kav9ft00b9d5mpjtb9d5mpjt",
      path: FILE,
      folder: null,
      size: Number(probe.format.size),
      container: "mp4",
      durationMs: Math.round(Number(probe.format.duration) * 1000),
      bitrateKbps: Math.round(Number(probe.format.bit_rate) / 1000),
      edition: null,
      streams: probe.streams.map((s: Record<string, never>) => ({
        index: s.index,
        kind: s.codec_type,
        codec: s.codec_name,
        language: null,
        title: null,
        default: true,
        forced: false,
        hearingImpaired: false,
        channels: s.channels ?? null,
        width: s.width ?? null,
        height: s.height ?? null,
        hdr: null,
        dvProfile: null,
        bitDepth: 8,
        profile: s.profile ?? null,
        level: s.level ?? null,
        interlaced: false,
        external: false,
      })),
      missingSince: null,
      addedAt: "2026-11-24T10:00:00Z",
    };
    const decision: Decision = {
      mode: "transcode",
      versionId: version.id,
      reasons: [{ code: "video-codec", params: { codec: "h264" } }],
      target: {
        video: { codec: "h264", width: 1280, height: 694, bitrateKbps: 3000, tonemap: false, deinterlace: false },
        audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 },
        segmentType: "fmp4",
      },
    };
    const p = createPlayback({
      db,
      events,
      jobs,
      audit: { record: async () => {} },
      catalog: {
        copies: async () => [
          { id: "cp_en", itemId: version.itemId ?? "", edition: null, audioLanguage: null, versions: [version] },
        ],
      },
      library: async () => ({ paths: [FOLDER] }),
      version: async () => version,
      probeOf: async () => ({ path: "", probed: true, error: null }),
      workers: async () => [
        { id: "wk_x", name: "cpu", capabilities: { backend: "cpu" }, lastSeenAt: new Date().toISOString() },
      ],
      state: noState,
      reports: noReports,
      share: createShare(shareKey(tmp)),
      cache,
      cacheLimit: () => 50 * 1024 ** 3,
      decide: () => structuredClone(decision),
      log,
    });
    const app = new Hono();
    mountMedia(app, createShare(shareKey(tmp)), () => p);

    const s = await p.create(
      { personId: "us_x", personName: "t", profile: { id: "pr_x", name: "t" }, deviceId: "dv_x", viewer: {} as Viewer },
      {
        itemId: version.itemId ?? "",
        deviceProfile: {
          platform: "web",
          containers: [],
          hls: { native: false, mse: true, fmp4: true },
          video: [],
          audio: [],
          webvtt: true,
          ass: false,
          network: "ethernet",
        },
      },
      "test",
    );

    // --- The worker stand-in: claim, run ffmpeg, heartbeat every 3.3 s, follow restartAt / throttle / cancel ----
    const claim = await jobs.claim({ kinds: ["transcode.live"], by: "wk_x" });
    if (!claim) throw new Error("no job");
    const spec = claim.payload as TranscodeSpec;
    const dir = outputDir(cache, claim.id, claim.attempt);
    mkdirSync(dir, { recursive: true });
    const restarts: number[] = [];
    let ff: ReturnType<typeof Bun.spawn> | undefined;
    const run = (from: number) => {
      ff?.kill("SIGKILL");
      const at = from * spec.segmentS;
      ff = Bun.spawn(
        [
          "ffmpeg",
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          ...(at ? ["-ss", String(at)] : []),
          "-i",
          join(FOLDER, FILE),
          "-map",
          "0:v:0",
          "-map",
          "0:a:0",
          "-vf",
          "scale=1280:694,format=yuv420p",
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-threads",
          "8",
          "-b:v",
          "3000k",
          "-maxrate",
          "3000k",
          "-bufsize",
          "6000k",
          "-force_key_frames",
          `expr:gte(t,n_forced*${spec.segmentS})`,
          "-sc_threshold",
          "0",
          "-c:a",
          "aac",
          "-ac",
          "2",
          "-b:a",
          "128k",
          // Timestamps continue where the playlist puts this segment, so a player's timeline matches.
          "-output_ts_offset",
          String(at),
          "-f",
          "hls",
          "-hls_time",
          String(spec.segmentS),
          "-hls_segment_type",
          "fmp4",
          "-hls_playlist_type",
          "vod",
          "-hls_flags",
          "independent_segments+temp_file",
          "-start_number",
          String(from),
          "-hls_fmp4_init_filename",
          "init.mp4",
          "-hls_segment_filename",
          `${dir}/seg_%05d.m4s`,
          `${dir}/ffmpeg.m3u8`,
        ],
        { stdout: "ignore", stderr: "inherit" },
      );
    };
    run(spec.startSegment);
    let stop = false;
    const beat = (async () => {
      while (!stop) {
        const segs = readdirSync(dir)
          .flatMap((n) => /^seg_(\d{5})\.m4s$/.exec(n)?.[1] ?? [])
          .map(Number);
        const a = p.steer({
          jobId: claim.id,
          attempt: claim.attempt,
          lastSegment: segs.length ? Math.max(...segs) : undefined,
        });
        if (a.cancel) break;
        if (a.restartAt !== undefined) {
          restarts.push(a.restartAt);
          run(a.restartAt);
        } else if (a.throttle !== undefined) ff?.kill(a.throttle ? "SIGSTOP" : "SIGCONT");
        // As a real worker does: every third of the 10 s live lease.
        await Bun.sleep(3333);
      }
      ff?.kill("SIGKILL");
    })();

    const base = s.url.replace("master.m3u8", "");
    const fetchSeg = async (n: number) => {
      const t0 = performance.now();
      for (;;) {
        const r = await app.request(`${base}seg_${String(n).padStart(5, "0")}.m4s`);
        if (r.status === 200)
          return { ms: Math.round(performance.now() - t0), bytes: (await r.arrayBuffer()).byteLength };
        if (r.status !== 503) throw new Error(`segment ${n}: ${r.status}`);
      }
    };
    const timings: { segment: number; ms: number }[] = [];
    // Start, a far seek forward, one back before the start of the current run, near the end, then the next one.
    for (const n of [0, 1, 700, 150, 1340, 1341, 1000]) {
      const t = await fetchSeg(n);
      timings.push({ segment: n, ms: t.ms });
      expect(t.bytes).toBeGreaterThan(10_000);
    }
    const init = await app.request(`${base}init.mp4`);
    expect(init.status).toBe(200);

    // The restarted run's first segment carries the playlist's time (1000 × 6 s), so the timeline matches.
    const joined = join(tmp, "joined.mp4");
    writeFileSync(
      joined,
      Buffer.concat([
        Buffer.from(await Bun.file(join(dir, "init.mp4")).arrayBuffer()),
        Buffer.from(await Bun.file(join(dir, "seg_01000.m4s")).arrayBuffer()),
      ]),
    );
    const pts = await new Response(
      Bun.spawn([
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-read_intervals",
        "%+#1",
        "-show_entries",
        "packet=pts_time",
        "-of",
        "csv=p=0",
        joined,
      ]).stdout,
    ).text();
    stop = true;
    await beat;
    await p.end("us_x", s.id);

    console.log(
      "segment timings (ms):",
      JSON.stringify(timings),
      "restarts:",
      JSON.stringify(restarts),
      "pts of seg 1000:",
      pts.trim(),
    );
    expect(restarts).toEqual([700, 150, 1340, 1000]);
    expect(Math.abs(Number(pts.trim().split("\n")[0]) - 6000)).toBeLessThan(1);
    for (const t of timings) expect(t.ms).toBeLessThan(BUDGET_MS);
  },
  120_000,
);
