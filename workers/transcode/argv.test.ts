import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Backend, EXPECTED, FrameSpec, PrepareSpec, TranscodeSpec, TrickplaySpec } from "@catodi/transcode";
import {
  buildArgv,
  copyStart,
  escapeFilterPath,
  frameArgv,
  keyreadArgv,
  prepareArgv,
  subtitleArgv,
  toneOf,
  trickGpu,
  trickplayArgv,
  trickTicks,
  Unsupported,
} from "./argv.ts";
import { pgsBox } from "./pgs.ts";
import { keyframesArgv, parseKeyframes } from "./probe.ts";

const io = {
  ffmpeg: "ffmpeg",
  input: "/media/Glass Harbour (2021).mkv",
  outDir: "/cache/jobs/jb_x/a1",
  device: "/dev/dri/renderD129",
};
const sdr = TranscodeSpec.parse({
  kind: "live",
  source: { path: io.input },
  sourceVideo: { codec: "h264" },
  video: { codec: "h264", width: 1920, height: 1080, bitrateKbps: 8000 },
  audio: { track: 1, codec: "aac", channels: 2, bitrateKbps: 192 },
});
const with_ = (o: object) => TranscodeSpec.parse({ ...sdr, ...o });
const hdr10 = with_({
  sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "hdr10" },
  video: { ...sdr.video, codec: "hevc", tonemap: true },
  startSegment: 42,
});
const hlg = with_({ sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "hlg" }, video: { ...sdr.video, tonemap: true } });
const dv5 = with_({
  sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "dv", dvProfile: 5 },
  video: { ...sdr.video, tonemap: true },
});
const dv81 = with_({ ...dv5, sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "dv", dvProfile: 8 } });
const interlaced = with_({
  sourceVideo: { codec: "h264", interlaced: true },
  video: { ...sdr.video, deinterlace: true },
});
// A cropped film (decision 29): the PGS canvas is scaled as the 1920x804 picture was, not squashed onto it.
const pgs = with_({
  sourceVideo: { codec: "h264", width: 1920, height: 804 },
  video: { ...sdr.video, height: 804 },
  burnIn: { track: 0, image: true, canvas: { width: 1920, height: 1080 } },
});
const ass = with_({ burnIn: { track: 2, image: false } });
const assSeek = with_({ burnIn: { track: 2, image: false }, startSegment: 42 });
const vc1 = with_({ sourceVideo: { codec: "vc1" } });
const ts = with_({ segmentType: "ts" });
const gops = with_({
  sourceVideo: { codec: "hevc", bitDepth: 10 },
  video: { copy: true },
  audio: { track: 0, copy: true },
  cuts: [0, 10_427, 20_854, 31_281],
  startSegment: 2,
});

// PLAY-9: HDR kept as 10-bit HEVC; PLAY-10: DV 8.4's HLG base tone-mapped as HLG.
const keepHdr10 = with_({
  sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "hdr10" },
  video: { ...sdr.video, codec: "hevc", hdr: "hdr10" },
});
const keepHlg = with_({
  sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "hlg" },
  video: { ...keepHdr10.video, hdr: "hlg" },
});
const keepDv = with_({
  ...keepHdr10,
  sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "dv", dvProfile: 8, dvCompat: 1 },
});
const keepPgs = with_({ ...keepHdr10, burnIn: { track: 0, image: true } });
const dv84 = with_({ ...dv5, sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "dv", dvProfile: 8, dvCompat: 4 } });

const cases = {
  sdr,
  hdr10,
  hlg,
  dv5,
  dv81,
  dv84,
  keepHdr10,
  keepHlg,
  keepDv,
  keepPgs,
  interlaced,
  pgs,
  ass,
  assSeek,
  vc1,
  ts,
  gops,
};

for (const backend of Backend.options) {
  for (const [name, spec] of Object.entries(cases)) {
    test(`${backend}: ${name}`, () => {
      let argv: string[] | string;
      try {
        argv = buildArgv(backend, spec, io);
      } catch (e) {
        if (!(e instanceof Unsupported)) throw e;
        argv = `unsupported: ${e.message}`;
      }
      expect(argv).toMatchSnapshot();
    });
  }
}

test("what buildArgv refuses matches the golden set's expectations", () => {
  const refused = (b: Backend, s: TranscodeSpec) => {
    try {
      buildArgv(b, s, io);
      return "pass";
    } catch (e) {
      if (e instanceof Unsupported) return "unsupported";
      throw e;
    }
  };
  const av1 = with_({ video: { ...sdr.video, codec: "av1" } });
  for (const b of Backend.options) {
    expect(refused(b, hlg)).toBe(EXPECTED.hlg[b]);
    expect(refused(b, dv5)).toBe(EXPECTED["dv-5"][b]);
    expect(refused(b, dv81)).toBe(EXPECTED["dv-8.1"][b]);
    expect(refused(b, av1)).toBe(EXPECTED["encode-av1"][b]);
  }
});

test("direct stream copies the video and never asks for hardware decode", () => {
  const copy = with_({
    video: { copy: true },
    audio: { track: 0, codec: "eac3", channels: 6, bitrateKbps: 640 },
  });
  const argv = buildArgv("vaapi", copy, io);
  expect(argv).toMatchSnapshot();
  expect(argv.join(" ")).not.toMatch(/hwaccel|init_hw_device/);
  expect(() => buildArgv("cpu", { ...copy, burnIn: { track: 0, image: true } }, io)).toThrow(Unsupported);
});

test("every encode tags BT.709 SDR and forces a keyframe at each segment start", () => {
  for (const b of Backend.options)
    for (const s of [sdr, hdr10, pgs]) {
      const a = buildArgv(b, s, io).join(" ");
      expect(a).toContain("setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709");
      expect(a).toContain(`-force_key_frames expr:gte(t,n_forced*6)`);
      if (b === "qsv") expect(a).toContain("-forced_idr 1");
    }
});

test("a seek restarts with timestamps that fit the playlist written up front", () => {
  const a = buildArgv("nvenc", hdr10, io);
  expect(a.slice(a.indexOf("-ss"), a.indexOf("-ss") + 2)).toEqual(["-ss", "252"]);
  expect(a.slice(a.indexOf("-output_ts_offset"), a.indexOf("-output_ts_offset") + 2)).toEqual([
    "-output_ts_offset",
    "252",
  ]);
  expect(a.slice(a.indexOf("-start_number"), a.indexOf("-start_number") + 2)).toEqual(["-start_number", "42"]);
  expect(a.join(" ")).toContain("-hls_segment_options movflags=+frag_discont");
  // Since W8.3 every fMP4 run writes absolute fragment times (late sound); MPEG-TS carries its own PTS.
  expect(buildArgv("nvenc", sdr, io).join(" ")).toContain("frag_discont");
  expect(buildArgv("nvenc", ts, io).join(" ")).not.toContain("frag_discont");
});

test("no backend uses scale_npp, libfdk_aac or nonfree pieces", () => {
  for (const b of Backend.options)
    for (const s of [sdr, hdr10, pgs]) expect(buildArgv(b, s, io).join(" ")).not.toMatch(/scale_npp|fdk|nonfree/);
});

test("paths in a filter option are escaped at both levels (checked against ffmpeg's subtitles filter)", () => {
  expect(escapeFilterPath("/m/a:b, c's [x];y.mkv")).toBe("/m/a\\\\:b\\, c\\\\\\'s \\[x\\]\\;y.mkv");
});

test("trickplay ticks: one per interval that starts half an interval before the end, none without a duration", () => {
  expect(trickTicks(60, 10)).toBe(6);
  expect(trickTicks(4.021, 1)).toBe(4); // the sound's last 21 ms add no tick
  expect(trickTicks(56, 10)).toBe(6);
  expect(trickTicks(54, 10)).toBe(5);
  expect(trickTicks(3, 10)).toBe(1);
  expect(trickTicks(0, 10)).toBe(0);
});

test("subtitles and trickplay argv", () => {
  expect(subtitleArgv(3, io)).toMatchSnapshot();
  expect(trickplayArgv(TrickplaySpec.parse({ kind: "trickplay", source: { path: io.input } }), io)).toMatchSnapshot();
});

test("trickplay on the GPU: which sources it takes, and the argv of both paths per backend", () => {
  // QSV decodes through VAAPI on its node (the QSV decoders ignore -skip_frame); 10-bit stays 10-bit to the tone map.
  expect(trickGpu("qsv", "hevc", "yuv420p10le")).toEqual({ via: "vaapi", deep: true });
  expect(trickGpu("nvenc", "vc1", "yuv420p")).toEqual({ via: "nvenc", deep: false });
  expect(trickGpu("videotoolbox", "h264", "yuvj420p")).toEqual({ via: "videotoolbox", deep: false });
  // Never the GPU: no GPU, a codec its decoder does not take, 10-bit H.264, 4:2:2 and 4:4:4, an unknown layout.
  expect(trickGpu("cpu", "h264", "yuv420p")).toBeUndefined();
  expect(trickGpu("vaapi", "mpeg4", "yuv420p")).toBeUndefined();
  expect(trickGpu("videotoolbox", "vp8", "yuv420p")).toBeUndefined();
  expect(trickGpu("nvenc", "h264", "yuv420p10le")).toBeUndefined();
  expect(trickGpu("vaapi", "hevc", "yuv422p10le")).toBeUndefined();
  expect(trickGpu("nvenc", "hevc", "yuv444p")).toBeUndefined();
  expect(trickGpu("vaapi", "hevc", undefined)).toBeUndefined();
  expect(trickGpu("qsv", "hevc", "yuv420p10le", true)).toBeUndefined();
  expect(trickGpu("nvenc", "hevc", "yuv420p10le", true)).toEqual({ via: "nvenc", deep: true });
  const spec = TrickplaySpec.parse({ kind: "trickplay", source: { path: io.input } });
  const t = { ...io, threads: 2 };
  for (const b of ["vaapi", "qsv", "nvenc", "videotoolbox"] as const)
    for (const [codec, pix, tone] of [
      ["h264", "yuv420p", "none"],
      ["hevc", "yuv420p10le", "pq"],
    ] as const) {
      const gpu = trickGpu(b, codec, pix);
      expect(trickplayArgv(spec, t, 600, tone, false, gpu)).toMatchSnapshot(`${b} ${codec} full`);
      expect(keyreadArgv(spec, t, 600, tone, gpu)).toMatchSnapshot(`${b} ${codec} keyread`);
    }
  // Open-GOP H.264 decodes every frame, on the GPU too; the timing filters and full range are untouched.
  const every = trickplayArgv(spec, t, 600, "none", true, trickGpu("vaapi", "h264", "yuv420p")).join(" ");
  expect(every).not.toContain("-skip_frame");
  expect(every).toContain("-hwaccel vaapi -hwaccel_device /dev/dri/renderD129");
  expect(every).toContain(
    "scale_vaapi=w=320:h=-2:format=nv12,hwdownload,format=nv12,tpad=stop_mode=clone:stop_duration=600,fps=1/10:start_time=0,trim=end_frame=60,scale=320:-2:out_range=full,",
  );
  // No GPU: the very argv of before.
  expect(trickplayArgv(spec, t, 600, "pq")).toEqual(trickplayArgv(spec, t, 600, "pq", false, undefined));
  expect(trickplayArgv(spec, t, 600, "pq").join(" ")).not.toContain("hw");
});

// libass picks cues by frame PTS; after `-ss` the frames restart at 0. A cue past the seek point must still show.
const ffmpeg = Bun.which("ffmpeg");
const ffprobe = Bun.which("ffprobe");

// A player keeps the init.mp4 of the first run; a far seek's segments must carry their own time (found in W3.10).
test.skipIf(!ffmpeg || !ffprobe)(
  "a restarted run's segments sit at the seek point under the first run's init",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "catodi-seek-init-"));
    try {
      const input = join(dir, "in.mkv");
      const gen = Bun.spawnSync([
        ffmpeg as string,
        ...[
          "-hide_banner",
          "-y",
          "-f",
          "lavfi",
          "-i",
          "testsrc2=s=320x240:r=25:d=20",
          "-f",
          "lavfi",
          "-i",
          "sine=d=20",
        ],
        ...["-c:v", "libx264", "-g", "25", "-c:a", "aac", input],
      ]);
      expect(gen.exitCode).toBe(0);
      const run = (startSegment: number) => {
        const out = join(dir, `s${startSegment}`);
        mkdirSync(out);
        const spec = TranscodeSpec.parse({
          ...sdr,
          source: { path: input },
          video: { codec: "h264", width: 320, height: 240, bitrateKbps: 500 },
          audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 96 },
          startSegment,
        });
        const r = Bun.spawnSync(buildArgv("cpu", spec, { ffmpeg: ffmpeg as string, input, outDir: out }));
        expect(r.exitCode, r.stderr.toString().slice(-1500)).toBe(0);
        return out;
      };
      const first = run(0);
      const far = run(2);
      const joined = join(dir, "joined.mp4");
      writeFileSync(
        joined,
        Buffer.concat([join(first, "init.mp4"), join(far, "seg_00002.m4s")].map((f) => readFileSync(f))),
      );
      const p = Bun.spawnSync([
        ffprobe as string,
        ...["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time"],
        ...["-read_intervals", "%+#1", "-of", "csv=p=0", joined],
      ]);
      expect(Number(p.stdout.toString().trim())).toBeCloseTo(12, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  60_000,
);
test.skipIf(!ffmpeg)(
  "text burn-in after a seek draws the cues at the seek point, not the ones from the start",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "catodi-burn-seek-"));
    try {
      // Two white boxes as ASS drawings: A top-left at 0.2-0.6 s, B bottom-right at 13-14 s.
      const box = (x: number, y: number) =>
        `{\\an7\\pos(${x},${y})\\bord0\\shad0\\1c&HFFFFFF&\\p1}m 0 0 l 80 0 80 60 0 60`;
      writeFileSync(
        join(dir, "s.ass"),
        `[Script Info]\nScriptType: v4.00+\nPlayResX: 320\nPlayResY: 240\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV\nStyle: Default,Sans,20,&H00FFFFFF,&H00000000,&H00000000,0,0,1,0,0,7,0,0,0\n\n[Events]\nFormat: Layer, Start, End, Style, Text\nDialogue: 0,0:00:00.20,0:00:00.60,Default,${box(10, 10)}\nDialogue: 0,0:00:13.00,0:00:14.00,Default,${box(230, 170)}\n`,
      );
      const input = join(dir, "in.mkv");
      const gen = Bun.spawnSync([
        ffmpeg as string,
        ...["-hide_banner", "-y", "-f", "lavfi", "-i", "color=black:s=320x240:r=25:d=16"],
        ...["-f", "lavfi", "-i", "sine=d=16", "-i", join(dir, "s.ass")],
        ...["-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-g", "25", "-c:a", "aac", "-c:s", "ass", input],
      ]);
      expect(gen.exitCode).toBe(0);
      const spec = TranscodeSpec.parse({
        ...sdr,
        source: { path: input },
        video: { codec: "h264", width: 320, height: 240, bitrateKbps: 500 },
        audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 96 },
        burnIn: { track: 0, image: false },
        startSegment: 2,
      });
      const out = join(dir, "out");
      mkdirSync(out);
      const run = Bun.spawnSync(buildArgv("cpu", spec, { ffmpeg: ffmpeg as string, input, outDir: out }));
      expect(run.exitCode, run.stderr.toString().slice(-1500)).toBe(0);
      // Segments from 12 s: B (13-14 s) shows, A never does.
      const joined = join(dir, "joined.mp4");
      const segs = readdirSync(out)
        .filter((f) => f.endsWith(".m4s"))
        .sort();
      writeFileSync(
        joined,
        Buffer.concat([`${out}/init.mp4`, ...segs.map((f) => join(out, f))].map((f) => readFileSync(f))),
      );
      const brightest = (crop: string) => {
        const r = Bun.spawnSync([
          ffmpeg as string,
          ...[
            "-hide_banner",
            "-i",
            joined,
            "-vf",
            `crop=${crop},signalstats,metadata=print:key=lavfi.signalstats.YAVG`,
          ],
          ...["-f", "null", "-"],
        ]);
        return Math.max(0, ...[...r.stderr.toString().matchAll(/YAVG=([0-9.]+)/g)].map((m) => Number(m[1])));
      };
      expect(brightest("60:40:240:180")).toBeGreaterThan(200);
      expect(brightest("60:40:20:20")).toBeLessThan(50);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  60_000,
);

test("a thread cap goes before the input (decoder) and into the output (encoders); none without one", () => {
  const a = buildArgv("cpu", pgs, { ...io, threads: 2 }).join(" ");
  expect(a).toContain("-threads 2 -i /media/");
  expect(a).toMatch(/\[v\] -fps_mode .* -threads 2 -map 0:a:1\?/);
  const shifted = buildArgv("cpu", with_({ audio: { track: 0, copy: true }, audioOffsetMs: 200 }), {
    ...io,
    threads: 2,
  });
  expect(shifted.filter((x) => x === "-threads").length).toBe(3);
  expect(buildArgv("cpu", pgs, io)).not.toContain("-threads");
  expect(
    trickplayArgv(
      { kind: "trickplay", source: { path: io.input }, intervalS: 10, width: 320, cols: 10, rows: 10 },
      { ...io, threads: 2 },
    ).join(" "),
  ).toContain("-threads 2 -skip_frame nokey -i");
});

test.skipIf(!ffmpeg || !ffprobe)(
  "a common anime file (HEVC Main 10 1080p, two Opus tracks, a default PGS track in MKV) converts for the C1 inside staging's 1 GB worker (W9b.1)",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "catodi-anime-"));
    try {
      // The shape of the failing file: x265 10-bit 1080p, Opus ja (default) + en, PGS en (default), Matroska.
      writeFileSync(
        join(dir, "s.sup"),
        pgsBox({ width: 1920, height: 1080, x: 860, y: 960, w: 200, h: 40, fromS: 0.5, toS: 3.5 }),
      );
      const input = join(dir, "anime.mkv");
      const gen = Bun.spawnSync([
        ffmpeg as string,
        ...["-hide_banner", "-y", "-f", "lavfi", "-i", "color=black:s=1920x1080:r=24000/1001:d=4"],
        ...["-f", "lavfi", "-i", "sine=f=440:d=4", "-f", "lavfi", "-i", "sine=f=660:d=4", "-i", join(dir, "s.sup")],
        ...["-map", "0", "-map", "1", "-map", "2", "-map", "3", "-c:v", "libx265", "-preset", "ultrafast"],
        ...["-pix_fmt", "yuv420p10le", "-profile:v", "main10", "-x265-params", "log-level=error"],
        ...["-c:a", "libopus", "-b:a", "64k", "-c:s", "copy", "-metadata:s:a:0", "language=jpn"],
        ...["-metadata:s:a:1", "language=eng", "-disposition:a:0", "default", "-disposition:a:1", "0"],
        ...["-disposition:s:0", "default", input],
      ]);
      expect(gen.exitCode, gen.stderr.toString().slice(-800)).toBe(0);
      // What decide() gives the C1 for the English sound with and without the PGS track (decide.test.ts), from
      // 3 s into the file as a resume would. ffmpeg on a many-core host took 1.3 GB for the burn-in and the kernel
      // killed it in the 1 GB staging worker; capped at the worker's two CPUs it fits.
      const base = {
        kind: "live",
        source: { path: input },
        sourceVideo: { codec: "hevc", bitDepth: 10 },
        audio: { track: 1, codec: "aac", channels: 2, bitrateKbps: 192 },
        segmentS: 2,
        startSegment: 1,
      };
      const burn = TranscodeSpec.parse({
        ...base,
        video: { codec: "h264", width: 1920, height: 1080, bitrateKbps: 8000 },
        burnIn: { track: 0, image: true },
      });
      const cuts = parseKeyframes(Bun.spawnSync(keyframesArgv(ffprobe as string, input)).stdout.toString());
      const copy = TranscodeSpec.parse({ ...base, video: { copy: true }, cuts, startSegment: 0 });
      for (const [name, spec] of [
        ["burn", burn],
        ["copy", copy],
      ] as const) {
        const out = join(dir, name);
        mkdirSync(out);
        const r = Bun.spawnSync(buildArgv("cpu", spec, { ffmpeg: ffmpeg as string, input, outDir: out, threads: 2 }));
        expect(r.exitCode, `${name}: ${r.stderr.toString().slice(-1500)}`).toBe(0);
        expect(readdirSync(out).filter((f) => f.endsWith(".m4s")).length).toBeGreaterThan(0);
        expect(r.resourceUsage.maxRSS).toBeLessThan(800 * 1024 * 1024);
      }
      // The box is burned in where the PGS track puts it.
      const joined = join(dir, "joined.mp4");
      writeFileSync(
        joined,
        Buffer.concat([join(dir, "burn", "init.mp4"), join(dir, "burn", "seg_00001.m4s")].map((f) => readFileSync(f))),
      );
      const r = Bun.spawnSync([
        ffmpeg as string,
        ...[
          "-hide_banner",
          "-i",
          joined,
          "-vf",
          "crop=200:40:860:960,signalstats,metadata=print:key=lavfi.signalstats.YAVG",
        ],
        ...["-f", "null", "-"],
      ]);
      const yavg = [...r.stderr.toString().matchAll(/YAVG=([0-9.]+)/g)].map((m) => Number(m[1]));
      expect(Math.max(0, ...yavg)).toBeGreaterThan(200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  60_000,
);

test.skipIf(!ffmpeg)(
  "decision 29: a cropped film's PGS keeps its shape, scaled as the picture and laid on its bottom edge",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "catodi-pgs-crop-"));
    try {
      // A 1920x804 film with the disc's 1920x1080 subtitle canvas: a 200x200 square low in the frame.
      writeFileSync(
        join(dir, "s.sup"),
        pgsBox({ width: 1920, height: 1080, x: 860, y: 800, w: 200, h: 200, fromS: 0.2, toS: 1.8 }),
      );
      const input = join(dir, "film.mkv");
      const gen = Bun.spawnSync([
        ffmpeg as string,
        ...["-hide_banner", "-y", "-f", "lavfi", "-i", "color=black:s=1920x804:r=24:d=2", "-i", join(dir, "s.sup")],
        ...["-map", "0", "-map", "1", "-c:v", "libx264", "-preset", "ultrafast", "-c:s", "copy", input],
      ]);
      expect(gen.exitCode, gen.stderr.toString().slice(-800)).toBe(0);
      const spec = TranscodeSpec.parse({
        kind: "live",
        source: { path: input },
        sourceVideo: { codec: "h264", width: 1920, height: 804 },
        video: { codec: "h264", width: 960, height: 402, bitrateKbps: 2000 },
        audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 },
        burnIn: { track: 0, image: true, canvas: { width: 1920, height: 1080 } },
        segmentS: 2,
      });
      const out = join(dir, "out");
      mkdirSync(out);
      const argv = buildArgv("cpu", spec, { ffmpeg: ffmpeg as string, input, outDir: out, threads: 2 });
      // A film's first line lies past ffmpeg's probe (Bleach on staging: "unspecified size"), so the track's own size
      // is unknown when the graph starts: only `canvas` sizes it.
      argv.splice(argv.indexOf("-i"), 0, "-probesize", "32", "-analyzeduration", "0");
      const r = Bun.spawnSync(argv);
      expect(r.exitCode, r.stderr.toString().slice(-1500)).toBe(0);
      const joined = join(dir, "joined.mp4");
      writeFileSync(
        joined,
        Buffer.concat(
          [
            "init.mp4",
            ...readdirSync(out)
              .filter((f) => f.endsWith(".m4s"))
              .sort(),
          ].map((f) => readFileSync(join(out, f))),
        ),
      );
      // At half size the canvas is 960x540 with its bottom on the picture's: the square is 100x100 at (430, 262).
      // Squashed onto 960x402 it was 100x74 at (430, 298).
      const brightest = (crop: string) => {
        const p = Bun.spawnSync([
          ffmpeg as string,
          ...[
            "-hide_banner",
            "-i",
            joined,
            "-vf",
            `crop=${crop},signalstats,metadata=print:key=lavfi.signalstats.YAVG`,
          ],
          ...["-f", "null", "-"],
        ]);
        return Math.max(0, ...[...p.stderr.toString().matchAll(/YAVG=([0-9.]+)/g)].map((m) => Number(m[1])));
      };
      expect(brightest("80:20:440:268")).toBeGreaterThan(200);
      expect(brightest("80:6:440:366")).toBeLessThan(40);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  60_000,
);

test("copyStart: up to 0.3 s past the GOP's keyframe, never past half the GOP", () => {
  expect(copyStart([0, 10_000, 20_000], 0)).toBe(0);
  expect(copyStart([0, 10_000, 20_000], 1)).toBe(10.3);
  expect(copyStart([0, 10_000, 10_400, 20_000], 1)).toBe(10.2);
  expect(copyStart([0, 10_000], 1)).toBe(10.3);
});

test.skipIf(!ffmpeg || !ffprobe)(
  "a copied video is cut at every keyframe, and a restart at GOP n starts at its keyframe under the first init (D19)",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "catodi-gops-"));
    try {
      // Irregular GOPs with B-frames, in MKV and MP4: the containers the seek margin was measured on.
      for (const ext of ["mkv", "mp4"]) {
        const input = join(dir, `in.${ext}`);
        const gen = Bun.spawnSync([
          ffmpeg as string,
          ...["-hide_banner", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=24", "-f", "lavfi", "-i", "sine"],
          ...["-t", "40", "-c:v", "libx264", "-g", "1000", "-sc_threshold", "0"],
          ...["-force_key_frames", "0,3.3,10.1,12,20.5,21,33", "-c:a", "aac", "-shortest", input],
        ]);
        expect(gen.exitCode).toBe(0);
        const kf = Bun.spawnSync(keyframesArgv(ffprobe as string, input));
        const cuts = parseKeyframes(kf.stdout.toString());
        expect(cuts.length).toBe(7);
        const spec = (startSegment: number) =>
          TranscodeSpec.parse({
            ...sdr,
            source: { path: input },
            video: { copy: true },
            audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 96 },
            cuts,
            startSegment,
          });
        const run = (n: number, out: string) => {
          mkdirSync(out);
          const r = Bun.spawnSync(buildArgv("cpu", spec(n), { ffmpeg: ffmpeg as string, input, outDir: out }));
          expect(r.exitCode, r.stderr.toString().slice(-1500)).toBe(0);
          return readdirSync(out).filter((f) => f.endsWith(".m4s"));
        };
        const first = join(dir, `${ext}-a`);
        expect(run(0, first).length).toBe(7);
        const again = join(dir, `${ext}-b`);
        expect(run(3, again).sort()[0]).toBe("seg_00003.m4s");
        // Each segment's first video timestamp, under the first run's init.mp4 as a player keeps it.
        const startOf = (seg: string) => {
          const f = join(dir, "probe.mp4");
          writeFileSync(f, Buffer.concat([readFileSync(join(first, "init.mp4")), readFileSync(seg)]));
          const p = Bun.spawnSync([
            ffprobe as string,
            ...["-v", "error", "-select_streams", "v", "-show_entries", "packet=pts_time", "-of", "csv=p=0", f],
          ]);
          return Math.min(...p.stdout.toString().trim().split("\n").map(Number));
        };
        for (const n of [1, 3, 4, 5])
          expect(Math.abs(startOf(join(first, `seg_0000${n}.m4s`)) - (cuts[n] ?? 0) / 1000)).toBeLessThan(0.15);
        for (const n of [3, 4, 5, 6])
          expect(Math.abs(startOf(join(again, `seg_0000${n}.m4s`)) - (cuts[n] ?? 0) / 1000)).toBeLessThan(0.15);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  60_000,
);

test("a prepare job writes one faststart MP4: copied or encoded video, several audio tracks, the first default", () => {
  const spec = PrepareSpec.parse({
    kind: "prepare",
    source: { path: io.input },
    sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "hdr10" },
    video: { codec: "h264", width: 1280, height: 720, bitrateKbps: 3000, tonemap: true },
    audio: [
      { track: 1, codec: "aac", channels: 2, bitrateKbps: 160 },
      { track: 0, copy: true },
    ],
    container: "mp4",
  });
  const argv = prepareArgv("cpu", spec, io);
  expect(argv).toMatchSnapshot();
  const a = argv.join(" ");
  expect(a).toContain("-map 0:a:1? -c:a:0 aac -ac:a:0 2 -b:a:0 160k -map 0:a:0? -c:a:1 copy");
  expect(a).toContain("-disposition:a:0 default -disposition:a:1 0");
  expect(a).toContain("tonemap=tonemap=hable");
  expect(a).toContain("-movflags +faststart -f mp4 /cache/jobs/jb_x/a1/prepared.mp4");
  expect(a).not.toContain("hls");
  expect(a).not.toContain("force_key_frames");
  const copy = prepareArgv("vaapi", { ...spec, video: { copy: true } }, io).join(" ");
  expect(copy).toContain("-map 0:V:0 -c:v copy -strict unofficial"); // keeps the Dolby Vision box (C1-4)
  // Profile 7 goes out as its HDR10 base: no dvcC box naming a profile the device may lack.
  const p7 = { codec: "hevc", bitDepth: 10, hdr: "dv", dvProfile: 7, interlaced: false } as const;
  const copy7 = prepareArgv("vaapi", { ...spec, sourceVideo: p7, video: { copy: true } }, io).join(" ");
  expect(copy7).toContain("-map 0:V:0 -c:v copy");
  expect(copy7).not.toContain("-strict");
  expect(copy).not.toMatch(/hwaccel|init_hw_device/);
  // The same refusals as live: the CPU cannot read Dolby Vision 5.
  const dv = { codec: "hevc", bitDepth: 10, hdr: "dv", dvProfile: 5, interlaced: false } as const;
  expect(() => prepareArgv("cpu", { ...spec, sourceVideo: dv }, io)).toThrow(Unsupported);
});

test("the tone map of Dolby Vision in AV1 (profile 10) follows its base layer; 10.0 has none", () => {
  const p10 = (dvCompat: number) =>
    toneOf({ codec: "av1", bitDepth: 10, hdr: "dv", dvProfile: 10, dvCompat, interlaced: false }, true);
  expect([p10(1), p10(4), p10(0)]).toEqual(["pq", "hlg", "dv5"]);
});

test("frame: one scaled frame after a fast input seek", () => {
  const argv = frameArgv(FrameSpec.parse({ kind: "frame", source: { path: "/m/a.mkv" }, atS: 120 }), {
    ffmpeg: "ffmpeg",
    input: "/m/a.mkv",
    outDir: "/out",
  });
  expect(argv.indexOf("-ss")).toBeLessThan(argv.indexOf("-i")); // before the input: a seek, not a decode of 2 minutes
  expect(argv[argv.indexOf("-ss") + 1]).toBe("120");
  expect(argv).toContain("scale=480:-2:out_range=full");
  expect(argv.at(-1)).toBe("/out/frame.jpg");
});

test("a copied video resumed far in seeks at its keyframe: -ss, -start_number and -output_ts_offset agree (W14.10)", () => {
  // El Dorado: GOP 347 starts at 1501.709 s; a DTS track becomes E-AC-3.
  const cuts = Array.from({ length: 400 }, (_, i) => (i === 347 ? 1_501_709 : i * 4_300));
  const spec = with_({
    video: { copy: true },
    audio: { track: 1, codec: "eac3", channels: 6, bitrateKbps: 640 },
    cuts,
    startSegment: 347,
  });
  const a = buildArgv("vaapi", spec, io);
  const at = (flag: string) => a[a.indexOf(flag) + 1];
  expect(at("-ss")).toBe(String(copyStart(cuts, 347)));
  expect(a.indexOf("-ss")).toBeLessThan(a.indexOf("-i"));
  expect(at("-output_ts_offset")).toBe(at("-ss"));
  expect(at("-start_number")).toBe("347");
  expect(at("-hls_time")).toBe("0.001");
  // From 0:00 there is nothing to seek.
  const zero = buildArgv("vaapi", { ...spec, startSegment: 0 }, io);
  expect(zero).not.toContain("-ss");
  expect(zero).not.toContain("-output_ts_offset");
});

test("PLAY-14: a sidecar is burned in from its own file, seeked like the source", () => {
  const sub = "/media/Glass Harbour (2021).de.sup";
  const pgsSide = with_({ burnIn: { track: 0, image: true, source: { path: sub } }, startSegment: 42 });
  const a = buildArgv("cpu", pgsSide, { ...io, sub, subStartS: 260.5 }).join(" ");
  expect(a).toContain(`-ss 252 -i ${io.input} -itsoffset 8.5 -i ${sub}`);
  expect(a).toContain("[1:s:0]fps=24,scale=1920:1080[s]");
  const srt = "/media/Glass Harbour (2021).en.srt";
  const text = buildArgv("vaapi", with_({ burnIn: { track: 0, image: false, source: { path: srt } } }), {
    ...io,
    sub: srt,
  });
  expect(text.join(" ")).toContain(`subtitles=filename=${escapeFilterPath(srt)},`);
  expect(text.filter((x) => x === "-i")).toHaveLength(1);
  // With a shifted copied sound the sidecar is the third input.
  const shifted = with_({
    burnIn: { track: 0, image: true, source: { path: sub } },
    audio: { track: 0, copy: true },
    audioOffsetMs: 200,
  });
  expect(buildArgv("cpu", shifted, { ...io, sub }).join(" ")).toContain("[2:s:0]fps=24,scale=");
});

// A kept HDR10 carries the source's mastering display (ST 2086) and content light level, in-band as SEI on every
// segment's keyframe and as mdcv/clli in init.mp4, or a TV tone-maps it with its defaults. ffmpeg (7.0 and later)
// takes both from the decoded frames into every encoder but VideoToolbox; nothing in the argv adds them. The CPU runs
// here; GPU backends with CATODI_HDR_BACKENDS="nvenc vaapi=/dev/dri/renderD129" (in the worker image, GPU mapped).
const hdrBackends = ["cpu", ...(process.env.CATODI_HDR_BACKENDS ?? "").split(/\s+/).filter(Boolean)].map(
  (b) => b.split("=") as [Backend, string?],
);
const hasX265 = !!ffmpeg && Bun.spawnSync([ffmpeg, "-hide_banner", "-encoders"]).stdout.toString().includes("libx265");
for (const [backend, device] of hdrBackends)
  test.skipIf(!hasX265 || !ffprobe)(
    `${backend}: a kept HDR10 carries the source's mastering display and MaxCLL/MaxFALL`,
    () => {
      const dir = mkdtempSync(join(tmpdir(), "catodi-hdr-meta-"));
      const run = (argv: string[]) => {
        const r = Bun.spawnSync(argv, { stderr: "pipe" });
        expect(r.exitCode, r.stderr.toString().slice(-1500)).toBe(0);
        return r.stdout.toString() + r.stderr.toString();
      };
      try {
        const input = join(dir, "in.mkv");
        run([
          ffmpeg as string,
          ...["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=24:d=2"],
          ...["-f", "lavfi", "-i", "sine=d=2", "-c:v", "libx265", "-pix_fmt", "yuv420p10le", "-preset", "ultrafast"],
          "-x265-params",
          "keyint=24:colorprim=bt2020:colormatrix=bt2020nc:transfer=smpte2084:hdr10=1:log-level=error:" +
            "master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,50):max-cll=1000,400",
          ...["-c:a", "aac", input],
        ]);
        for (const video of [
          { codec: "hevc", width: 640, height: 360, bitrateKbps: 1500, hdr: "hdr10" },
          { copy: true },
        ]) {
          const out = join(dir, "copy" in video ? "copy" : "enc");
          mkdirSync(out);
          const spec = TranscodeSpec.parse({
            kind: "live",
            source: { path: input },
            sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "hdr10" },
            video,
            audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 96 },
            segmentS: 1,
          });
          run(
            buildArgv(backend, spec, { ffmpeg: ffmpeg as string, input, outDir: out, ...(device ? { device } : {}) }),
          );
          // Each segment as a player that starts there reads it: under init.mp4.
          for (const seg of ["seg_00000.m4s", "seg_00001.m4s"]) {
            const joined = join(out, `j-${seg}.mp4`);
            writeFileSync(joined, Buffer.concat([join(out, "init.mp4"), join(out, seg)].map((f) => readFileSync(f))));
            const trace = run([
              ffmpeg as string,
              ...["-hide_banner", "-i", joined, "-map", "0:v", "-frames:v", "1", "-c", "copy"],
              ...["-bsf:v", "trace_headers", "-f", "null", "-"],
            ])
              .split("\n")
              .filter((l) => l.includes("trace_headers"));
            const inBand = trace.slice(trace.findIndex((l) => l.includes("Packet:"))).join("\n");
            expect(inBand, `${out} ${seg}`).toContain("Mastering Display Colour Volume");
            expect(inBand, `${out} ${seg}`).toContain("Content Light Level Information");
          }
          const p = JSON.parse(
            run([
              ffprobe as string,
              ...["-v", "error", "-select_streams", "v:0", "-show_frames", "-read_intervals", "%+#1"],
              ...["-of", "json", join(out, "j-seg_00000.m4s.mp4")],
            ]),
          );
          const sd = (p.frames[0].side_data_list ?? []) as Record<string, unknown>[];
          expect(sd).toContainEqual(
            expect.objectContaining({
              side_data_type: "Mastering display metadata",
              red_x: "34000/50000",
              green_y: "34500/50000",
              white_point_x: "15635/50000",
              max_luminance: "10000000/10000",
              min_luminance: "50/10000",
            }),
          );
          expect(sd).toContainEqual({
            side_data_type: "Content light level metadata",
            max_content: 1000,
            max_average: 400,
          });
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

// A silent film has no audio stream, yet the decision's target names audio track 0: the live job and the prepared
// download still run (ffmpeg's optional map), video only. Failed with "Stream map '0:a:0' matches no streams".
test.skipIf(!ffmpeg)("a source without audio converts, live and prepared", () => {
  const dir = mkdtempSync(join(tmpdir(), "catodi-silent-"));
  const run = (argv: string[]) => {
    const r = Bun.spawnSync(argv, { stderr: "pipe" });
    expect(r.exitCode, r.stderr.toString().slice(-800)).toBe(0);
  };
  try {
    const input = join(dir, "in.mp4");
    run([
      ffmpeg as string,
      "-hide_banner",
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x240:r=24:d=2",
      input,
    ]);
    const live = TranscodeSpec.parse({
      kind: "live",
      source: { path: input },
      sourceVideo: { codec: "h264", bitDepth: 8 },
      video: { copy: true },
      audio: { track: 0, copy: true },
      segmentS: 1,
    });
    run(buildArgv("cpu", live, { ffmpeg: ffmpeg as string, input, outDir: dir }));
    expect(readdirSync(dir)).toContain("init.mp4");
    const out = join(dir, "prepared");
    mkdirSync(out);
    const prep = PrepareSpec.parse({
      kind: "prepare",
      container: "mp4",
      source: { path: input },
      sourceVideo: { codec: "h264", bitDepth: 8 },
      video: { copy: true },
      audio: [{ track: 0, codec: "aac", channels: 2, bitrateKbps: 96 }],
    });
    run(prepareArgv("cpu", prep, { ffmpeg: ffmpeg as string, input, outDir: out }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// TV-N5: ffmpeg repeats the burned-in subtitle picture once per packet read (TrueHD: 1200 a second). Scaled and
// queued one by one, they took the job to 0.05x and past the worker's 1 GB (50 GB here on 7.0.2) before a segment.
// The PGS track's only event is late (20 s), as when a film's first line comes a minute in.
test.skipIf(!ffmpeg)(
  "an image burn-in with TrueHD sound makes segments promptly in little memory, from the start and after a far seek",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "catodi-burn-truehd-"));
    try {
      writeFileSync(
        join(dir, "s.sup"),
        pgsBox({ width: 1920, height: 1080, x: 860, y: 960, w: 200, h: 40, fromS: 0, toS: 3 }),
      );
      const input = join(dir, "in.mkv");
      // ffmpeg starts every input at 0, so the event is moved to 20 s with -itsoffset.
      const gen = Bun.spawnSync([
        ffmpeg as string,
        ...["-hide_banner", "-y", "-f", "lavfi", "-i", "color=black:s=1280x536:r=24:d=30"],
        ...["-f", "lavfi", "-i", "sine=d=30:r=48000,pan=5.1|c0=c0|c1=c0|c2=c0|c3=c0|c4=c0|c5=c0"],
        ...["-itsoffset", "20", "-i", join(dir, "s.sup")],
        ...["-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-preset", "ultrafast", "-g", "48"],
        ...["-c:a", "truehd", "-strict", "-2", "-c:s", "copy", input],
      ]);
      expect(gen.exitCode, gen.stderr.toString().slice(-800)).toBe(0);
      for (const startSegment of [0, 3]) {
        const out = join(dir, `s${startSegment}`);
        mkdirSync(out);
        const spec = TranscodeSpec.parse({
          ...sdr,
          source: { path: input },
          video: { codec: "h264", width: 1280, height: 536, bitrateKbps: 1500 },
          audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 96 },
          burnIn: { track: 0, image: true },
          segmentS: 6,
          startSegment,
        });
        const t0 = performance.now();
        const r = Bun.spawnSync(buildArgv("cpu", spec, { ffmpeg: ffmpeg as string, input, outDir: out, threads: 2 }));
        expect(r.exitCode, r.stderr.toString().slice(-1500)).toBe(0);
        // Before the fix: 6 GB and a minute here; after: ~200 MB and a few seconds for the whole file.
        expect(r.resourceUsage.maxRSS).toBeLessThan(500 * 1024 * 1024);
        expect(performance.now() - t0).toBeLessThan(30_000);
        // The box shows in the segment that holds 20-23 s (segment 3: 18-24 s), from either start.
        const joined = join(dir, `j${startSegment}.mp4`);
        writeFileSync(
          joined,
          Buffer.concat([join(out, "init.mp4"), join(out, "seg_00003.m4s")].map((f) => readFileSync(f))),
        );
        const crop = Bun.spawnSync([
          ffmpeg as string,
          ...[
            "-hide_banner",
            "-i",
            joined,
            "-vf",
            "crop=132:20:573:477,signalstats,metadata=print:key=lavfi.signalstats.YAVG",
          ],
          ...["-f", "null", "-"],
        ]);
        const yavg = [...crop.stderr.toString().matchAll(/YAVG=([0-9.]+)/g)].map((m) => Number(m[1]));
        expect(Math.max(0, ...yavg)).toBeGreaterThan(200);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  120_000,
);

test("PLAY-8: a burn-in keeps GPU decode, scale and tone map, and only the output-size frames come down", () => {
  const uhd = with_({
    sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "hdr10" },
    video: { codec: "h264", width: 3840, height: 1608, bitrateKbps: 20000, tonemap: true },
    burnIn: { track: 3, image: true },
  });
  const graph = (b: Backend) => {
    const a = buildArgv(b, uhd, io);
    return { a: a.join(" "), g: a[a.indexOf("-filter_complex") + 1] ?? "" };
  };
  const vaapi = graph("vaapi");
  expect(vaapi.a).toContain("-filter_hw_device va -hwaccel vaapi");
  expect(vaapi.g).toStartWith("[0:V:0]tonemap_vaapi=");
  expect(vaapi.g).toContain("scale_vaapi=w=3840:h=1608,hwdownload,format=nv12[b]");
  expect(vaapi.g).toContain("overlay=x=(W-w)/2:y=H-h:eof_action=pass,format=nv12,hwupload,");
  expect(graph("qsv").g).toContain(",hwdownload,format=nv12[b]");
  expect(graph("qsv").a).toContain("-filter_hw_device qs -hwaccel qsv");
  // libplacebo already hands back software frames: nothing more to download.
  expect(graph("nvenc").g).toStartWith("[0:V:0]hwdownload,format=p010le,libplacebo=");
  expect(graph("nvenc").g.match(/hwdownload/g)).toHaveLength(1);
  for (const b of ["vaapi", "qsv", "nvenc", "videotoolbox"] as const) expect(graph(b).g).not.toContain("zscale");
});

test("a burn-in goes on the finished picture, also when the source was uploaded for the GPU's scaler", () => {
  const graph = (b: Backend, video: object) => {
    const a = buildArgv(b, with_({ sourceVideo: video, burnIn: { track: 0, image: true } }), io);
    return a[a.indexOf("-filter_complex") + 1] ?? "";
  };
  // Dolby Vision on VAAPI and every source on VideoToolbox upload before the scaler.
  const dv = { codec: "hevc", bitDepth: 10, hdr: "dv", dvProfile: 8, width: 3840, height: 2160 };
  expect(graph("vaapi", dv)).toMatch(
    /^\[0:V:0\]format=p010le,hwupload,.*scale_vaapi=[^[]*,hwdownload,format=nv12\[b\]/,
  );
  const vt = graph("videotoolbox", { codec: "h264", width: 1920, height: 1080 });
  expect(vt).toMatch(/^\[0:V:0\][^[]*,hwupload,scale_vt=[^[]*,hwdownload,format=nv12,setparams=[^[]*\[b\]/);
  // A 10-bit source stays 10-bit through scale_vt; asking for nv12 there fails the run (Mac mini M4, 22 Dec 2026).
  const vt10 = graph("videotoolbox", { codec: "hevc", bitDepth: 10, width: 1440, height: 1080 });
  expect(vt10).toMatch(/,hwdownload,format=p010le,setparams=[^[]*\[b\]/);
});

test("VideoToolbox takes software frames: the M4 refuses interlaced H.264 and MPEG-2, an M1 has no AV1", () => {
  const args = (codec: string, deinterlace = false) =>
    buildArgv("videotoolbox", with_({ sourceVideo: { codec }, video: { ...sdr.video, deinterlace } }), io).join(" ");
  expect(args("h264", true)).toContain("format=nv12|p010le|videotoolbox_vld,hwupload,yadif_videotoolbox,scale_vt=");
  expect(args("h264", true)).toContain("-filter_hw_device vt -hwaccel videotoolbox");
  expect(args("av1")).toContain("videotoolbox_vld,hwupload,scale_vt=");
  expect(args("mpeg2video")).not.toContain("-hwaccel");
});
