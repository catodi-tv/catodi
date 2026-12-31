// The self-test (architecture §12, protocols/transcode golden.ts): every golden case through this worker's own
// buildArgv, checked for codec, SDR colour, duration and SSIM against the CPU reference chain. The same code runs at
// start (a `selftest` job), in the release matrix and in W3.10's real run (with a test-media `source`).
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Capture,
  GOLDEN,
  type GoldenCase,
  type GoldenCaseId,
  type SelftestResult,
  type SourceVideo,
  SubtitlesSpec,
  TranscodeSpec,
  TrickplaySpec,
} from "@catodi/transcode";
import { buildArgv, cpuChain, subtitleArgv, trickplayArgv, Unsupported } from "./argv.ts";
import { countCues, durationS, type Env, inputOf } from "./jobs.ts";
import { pgsBox } from "./pgs.ts";
import { parseProbe, probeArgv } from "./probe.ts";
import { runTool } from "./tool.ts";

type GeneratedInput = NonNullable<GoldenCase["input"]>;
type CaseResult = SelftestResult["cases"][number];

/** Segments in the self-test: short, so a 4 s clip has two and the duration check means something. */
const SEGMENT_S = 2;
/** A real source (matrix, W3.10) is cut to this many seconds. */
export const SOURCE_S = 10;

// HDR10 static metadata as x265 writes it: BT.2020 primaries and D65 (SMPTE ST 2086 units), 1000 nits peak.
const HDR10 =
  "hdr10=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:" +
  "master-display=G(8500,39850)B(6550,2300)R(35400,14600)WP(15635,16450)L(10000000,50):max-cll=1000,400";
const HLG = "colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc";
// The generated inputs only have to be valid streams for the decoders, so their encoders run lean. x265 holds every
// frame of its lookahead, B-frame queue and frame threads at once: 2.15 GB for the 4K 10-bit clip, over staging's
// 2 GB worker on its own (28 Nov, "memory at 95 %" 25 s after start); without B-frames and lookahead, two frame
// threads: 880 MB, 5 s on 4 CPUs. SVT-AV1 and x264 size theirs by the host's cores (20 here): SVT 1.2 GB at 1080p, 470 MB
// at lp=1; x264 740 MB, 220 MB with 4 threads.
const LEAN_X265 = "bframes=0:rc-lookahead=0:frame-threads=2";

/** argv that makes a golden input clip (lavfi test pattern and tone, CPU encoders), plus its subtitle files. */
export function inputArgv(ffmpeg: string, g: GeneratedInput, dir: string): { argv: string[]; out: string } {
  const v = g.video;
  const out = join(dir, "in.mkv");
  const subs = (g.subtitles ?? []).map((s) => join(dir, `sub.${s === "pgs" ? "sup" : s}`));
  const pix = v.bitDepth === 10 ? "yuv420p10le" : "yuv420p";
  const enc =
    v.codec === "h264"
      ? [
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          ...["-threads", "4"],
          ...(v.interlaced ? ["-flags", "+ildct+ilme", "-x264-params", "tff=1"] : []),
        ]
      : v.codec === "hevc"
        ? [
            "-c:v",
            "libx265",
            "-preset",
            "ultrafast",
            "-x265-params",
            `${v.hdr === "hdr10" ? HDR10 : v.hdr === "hlg" ? HLG : ""}:log-level=error:${LEAN_X265}`,
          ]
        : ["-c:v", "libsvtav1", "-preset", "12", "-svtav1-params", "lp=1"];
  // A filter tags the frames: ffmpeg 8 ignores the encoder options (-color_trc and so on).
  const trc = v.hdr === "hdr10" ? "smpte2084" : v.hdr === "hlg" ? "arib-std-b67" : undefined;
  const filters = [
    ...(v.interlaced ? ["setfield=tff"] : []),
    ...(trc ? [`setparams=color_primaries=bt2020:color_trc=${trc}:colorspace=bt2020nc`] : []),
  ];
  const a = g.audio;
  const audio =
    a.codec === "aac"
      ? ["-c:a", "aac", "-b:a", "128k"]
      : a.codec === "truehd"
        ? ["-c:a", "truehd", "-strict", "-2"]
        : ["-c:a", "dca", "-strict", "-2"];
  return {
    out,
    argv: [
      ffmpeg,
      // -copyts: the subtitle files keep their times (a box from 0.5 s); else ffmpeg starts each input at 0 and the
      // burn-in check at 1 s sat on the box's end, one frame from failing.
      ...["-hide_banner", "-v", "error", "-y", "-copyts"],
      ...["-f", "lavfi", "-i", `testsrc2=s=${v.width}x${v.height}:r=25:d=${g.durationS}`],
      ...["-f", "lavfi", "-i", `sine=f=440:sample_rate=48000:d=${g.durationS}`],
      ...subs.flatMap((s) => ["-i", s]),
      ...["-map", "0:v", "-map", "1:a", ...subs.flatMap((_, i) => ["-map", String(i + 2)])],
      ...(filters.length ? ["-vf", filters.join(",")] : []),
      "-pix_fmt",
      pix,
      ...enc,
      ...audio,
      ...["-ac", String(a.channels)],
      ...(subs.length ? ["-c:s", "copy"] : []),
      out,
    ],
  };
}

/** The self-test's PGS subtitle: a white box, on screen from 0.5 s to 1.5 s (1920 × 1080 coordinates). */
const BOX = { x: 860, y: 960, w: 200, h: 40 };

const SRT = "1\n00:00:00,500 --> 00:00:01,500\nCatodi self-test\n";
const ASS = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV
Style: Default,Sans,48,&H00FFFFFF,&H00000000,&H00000000,0,0,1,2,0,2,10,10,40

[Events]
Format: Layer, Start, End, Style, Text
Dialogue: 0,0:00:00.50,0:00:01.50,Default,Catodi self-test
`;

export function writeSubs(g: GeneratedInput, dir: string) {
  for (const s of g.subtitles ?? []) {
    if (s === "srt") writeFileSync(join(dir, "sub.srt"), SRT);
    if (s === "ass") writeFileSync(join(dir, "sub.ass"), ASS);
    if (s === "pgs")
      writeFileSync(
        join(dir, "sub.sup"),
        pgsBox({ width: g.video.width, height: g.video.height, ...BOX, fromS: 0.5, toS: 1.5 }),
      );
  }
}

/** Both SSIM inputs on one time base from zero, so frame n meets frame n (fMP4 output and the source differ). */
const ZERO = "settb=AVTB,setpts=PTS-STARTPTS";

/** `SSIM Y:… All:0.987654 (19.1)` → 0.987654. */
export const parseSsim = (stderr: string) => {
  const m = /All:([0-9.]+)/.exec(stderr.split("\n").findLast((l) => l.includes("SSIM")) ?? "");
  return m ? Number(m[1]) : undefined;
};

/** Joins init.mp4 and the segments into one fragmented MP4, so ffprobe and the SSIM read the whole output. */
function joinOutput(dir: string): string {
  const names = readdirSync(dir)
    .filter((n) => /^seg_\d+\.(m4s|ts)$/.test(n))
    .sort();
  const parts = [...(names[0]?.endsWith(".m4s") ? ["init.mp4"] : []), ...names].map((n) => readFileSync(join(dir, n)));
  const out = join(dir, names[0]?.endsWith(".ts") ? "all.ts" : "all.mp4");
  writeFileSync(out, Buffer.concat(parts));
  return out;
}

type Streams = {
  codec_type: string;
  codec_name: string;
  pix_fmt?: string;
  color_primaries?: string;
  color_transfer?: string;
  color_space?: string;
}[];

async function probeOut(env: Env, file: string) {
  const r = await runTool([
    env.ffprobe,
    ...[
      "-v",
      "error",
      "-show_entries",
      "format=duration:stream=codec_type,codec_name,pix_fmt,color_primaries,color_transfer,color_space",
    ],
    ...["-of", "json", file],
  ]);
  const j = JSON.parse(r.stdout || "{}") as { format?: { duration?: string }; streams?: Streams };
  return { duration: Number.parseFloat(j.format?.duration ?? "0") || 0, streams: j.streams ?? [] };
}

/** Runs the cases and returns the result; generated inputs live under `env.scratch` and are removed afterwards. */
export async function runSelftest(
  env: Env,
  cases: { id: GoldenCaseId; source?: { path: string; url?: string } }[],
  signal?: AbortSignal,
): Promise<SelftestResult> {
  const root = join(env.scratch, `selftest-${process.pid}-${Date.now()}`);
  mkdirSync(root, { recursive: true });
  chmodSync(root, 0o777);
  const out: CaseResult[] = [];
  try {
    for (const c of cases) {
      if (signal?.aborted) break;
      const g = GOLDEN.find((x) => x.id === c.id);
      if (!g) continue;
      const dir = join(root, c.id);
      mkdirSync(dir, { recursive: true });
      const t0 = performance.now();
      const ms = () => Math.round(performance.now() - t0);
      try {
        out.push({ ...(await runCase(env, g, c.source, dir, signal)), durationMs: ms() });
      } catch (e) {
        out.push({ id: g.id, outcome: "fail", code: "selftest.error", durationMs: ms(), ...capOf(String(e)) });
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return { backend: env.backend, ffmpeg: (env.ffmpegVersion ?? "unknown").slice(0, 300), cases: out };
}

const capOf = (msg: string) => ({
  capture: { argv: [], exitCode: null, signal: null, stderrTail: msg.slice(0, 4000), durationMs: 0 },
});

async function runCase(
  env: Env,
  g: GoldenCase,
  source: { path: string; url?: string } | undefined,
  dir: string,
  signal?: AbortSignal,
): Promise<Omit<CaseResult, "durationMs">> {
  const fail = (code: string, capture?: Capture, more: Partial<CaseResult> = {}) =>
    ({ id: g.id, outcome: "fail", code, ...(capture ? { capture } : {}), ...more }) as const;
  let input: string;
  let sv: SourceVideo | undefined;
  if (source) {
    input = inputOf(env, source);
    const p = await runTool(probeArgv(env.ffprobe, input));
    const v = p.exitCode === 0 ? parseProbe(JSON.parse(p.stdout)).streams.find((s) => s.type === "video") : undefined;
    if (!v?.codec) return fail("selftest.source-unreadable", p);
    sv = {
      codec: v.codec,
      bitDepth: v.bitDepth ?? 8,
      ...(v.hdr ? { hdr: v.hdr } : {}),
      ...(v.dvProfile !== undefined ? { dvProfile: v.dvProfile } : {}),
      interlaced: v.interlaced ?? false,
    };
  } else if (g.input) {
    writeSubs(g.input, dir);
    const made = inputArgv(env.ffmpeg, g.input, dir);
    const r = await runTool(made.argv, { signal });
    if (r.exitCode !== 0) return fail("selftest.input-failed", r);
    input = made.out;
    const v = g.input.video;
    sv = { codec: v.codec, bitDepth: v.bitDepth, ...(v.hdr ? { hdr: v.hdr } : {}), interlaced: !!v.interlaced };
  } else return { id: g.id, outcome: "skipped", code: "selftest.needs-source" };
  const inS = Math.min(await durationS(env, input), source ? SOURCE_S : Number.POSITIVE_INFINITY);
  const outDir = join(dir, "out");
  mkdirSync(outDir, { recursive: true });
  chmodSync(outDir, 0o777);
  const run = g.run;

  if (run.kind === "subtitles") {
    const spec = SubtitlesSpec.parse({ kind: "subtitles", source: { path: input }, tracks: run.tracks });
    let n = 0;
    for (const t of spec.tracks) {
      const r = await runTool(subtitleArgv(t, { ffmpeg: env.ffmpeg, input, outDir }), { signal });
      if (r.exitCode !== 0) return fail("selftest.subtitles-failed", r);
      if (countCues(readFileSync(join(outDir, `sub_${t}.vtt`), "utf8")) > 0) n++;
    }
    return n >= (g.check.vtt ?? 0) ? { id: g.id, outcome: "pass" } : fail("selftest.no-cues");
  }

  if (run.kind === "trickplay") {
    const spec = TrickplaySpec.parse({ ...run, source: { path: input } });
    const io = { ffmpeg: env.ffmpeg, input, outDir, threads: env.threads };
    const r = await runTool(trickplayArgv(spec, io, await durationS(env, input)), { signal });
    if (r.exitCode !== 0) return fail("selftest.trickplay-failed", r);
    const sprites = readdirSync(outDir).filter((n) => n.startsWith("sprite_")).length;
    return sprites === g.check.sprites ? { id: g.id, outcome: "pass" } : fail("selftest.sprites", r);
  }

  const spec = TranscodeSpec.parse({
    kind: "live",
    source: { path: input },
    sourceVideo: sv,
    ...run.target,
    segmentS: SEGMENT_S,
  });
  let argv: string[];
  try {
    argv = buildArgv(env.backend, spec, {
      ffmpeg: env.ffmpeg,
      input,
      outDir,
      device: env.device,
      threads: env.threads,
    });
  } catch (e) {
    if (e instanceof Unsupported) return { id: g.id, outcome: "unsupported", code: e.code };
    throw e;
  }
  if (source) argv.splice(argv.indexOf("-f"), 0, "-t", String(SOURCE_S));
  const t0 = performance.now();
  const r = await runTool(argv, { signal });
  const speed = Math.round((inS / ((performance.now() - t0) / 1000)) * 100) / 100;
  if (r.exitCode !== 0) return fail("selftest.ffmpeg-failed", r);
  const file = joinOutput(outDir);
  const o = await probeOut(env, file);
  const video = o.streams.find((s) => s.codec_type === "video");
  const audio = o.streams.find((s) => s.codec_type === "audio");
  const ck = g.check;
  const why =
    (ck.videoCodec && video?.codec_name !== ck.videoCodec && `video ${video?.codec_name}`) ||
    (ck.audioCodec && audio?.codec_name !== ck.audioCodec && `audio ${audio?.codec_name}`) ||
    (ck.sdr &&
      !(
        video?.pix_fmt === "yuv420p" &&
        video.color_primaries === "bt709" &&
        video.color_transfer === "bt709" &&
        video.color_space === "bt709"
      ) &&
      `colour ${video?.pix_fmt}/${video?.color_primaries}/${video?.color_transfer}/${video?.color_space}`) ||
    (Math.abs(o.duration - inS) > SEGMENT_S && `duration ${o.duration} of ${inS}`);
  if (why)
    return fail("selftest.check", r, {
      speed,
      capture: { ...r, stderrTail: `${why}\n${r.stderrTail}`.slice(-60_000) },
    });
  if (ck.speedMin && speed < ck.speedMin) return { id: g.id, outcome: "unsupported", code: "selftest.too-slow", speed };
  const th = env.threads ? ["-threads", String(env.threads)] : [];
  let ssim: number | undefined;
  if (ck.ssimMin !== undefined && "codec" in spec.video) {
    const tone = spec.video.tonemap && sv?.hdr ? (sv.hdr === "hlg" ? "hlg" : "pq") : "none";
    const ref = cpuChain(spec.video.width, spec.video.height, { deinterlace: spec.video.deinterlace, tone }).join(",");
    const s = await runTool([
      env.ffmpeg,
      // Decoders size their threads by the host's cores: 4K 10-bit HEVC took 990 MB on staging's 4 CPUs, 430 MB capped.
      ...["-hide_banner", ...th, "-i", file, ...th, "-t", String(inS), "-i", input],
      ...["-filter_complex", `[1:v:0]${ref},${ZERO}[r];[0:v:0]format=yuv420p,${ZERO}[o];[o][r]ssim`, "-f", "null", "-"],
    ]);
    ssim = parseSsim(s.stderrTail);
    if (ssim === undefined || ssim < ck.ssimMin)
      return fail("selftest.ssim", s, { speed, ...(ssim !== undefined ? { ssim } : {}) });
  }
  // The burned-in box must show at 1 s.
  if (spec.burnIn && g.input && "codec" in spec.video) {
    const kx = spec.video.width / g.input.video.width;
    const ky = spec.video.height / g.input.video.height;
    const crop = [BOX.w * kx, BOX.h * ky, BOX.x * kx, BOX.y * ky].map(Math.round);
    const y = await runTool([
      env.ffmpeg,
      ...["-hide_banner", ...th, "-ss", "1", "-i", file, "-frames:v", "1"],
      ...["-vf", `crop=${crop.join(":")},signalstats,metadata=print:key=lavfi.signalstats.YAVG`, "-f", "null", "-"],
    ]);
    const yavg = Number(/YAVG=([0-9.]+)/.exec(y.stderrTail)?.[1] ?? 0);
    if (yavg < 200) return fail("selftest.burn-in-missing", y, { speed, ...(ssim !== undefined ? { ssim } : {}) });
  }
  return { id: g.id, outcome: "pass", speed, ...(ssim !== undefined ? { ssim } : {}) };
}
