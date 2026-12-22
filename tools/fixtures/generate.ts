// Builds the video fixture library with ffmpeg: `bun run fixtures [outDir]` (default ./.fixtures, gitignored).
// Needs ffmpeg 7 on PATH. The same ffmpeg build gives the same bytes on every run: bitexact flags, single-threaded
// encoders, no metadata, fixed inputs. Another ffmpeg build may give other bytes (see README.md).
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type Audio, type Fixture, library, type VideoCodec } from "./library.ts";
import { pgsCue } from "./pgs.ts";

const MARKER = ".catodi-fixtures";
const [W, H, FPS] = [320, 180, 24];
const BITEXACT = ["-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact", "-flags:s", "+bitexact"];

const video: Record<VideoCodec, string[]> = {
  h264: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "32", "-pix_fmt", "yuv420p", "-threads", "1"],
  // HDR10: PQ transfer, BT.2020 primaries, static mastering display and content light level in the bitstream.
  "hevc-hdr10": [
    "-c:v",
    "libx265",
    "-preset",
    "ultrafast",
    "-crf",
    "32",
    "-pix_fmt",
    "yuv420p10le",
    // A filter tags the frames: ffmpeg 8 ignores the encoder options (-color_trc and so on).
    "-vf",
    "setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc",
    "-x265-params",
    [
      "log-level=error",
      "pools=none",
      "frame-threads=1",
      "info=0",
      "hdr10=1",
      "repeat-headers=1",
      "colorprim=bt2020",
      "transfer=smpte2084",
      "colormatrix=bt2020nc",
      "master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1)",
      "max-cll=1000,400",
    ].join(":"),
  ],
  av1: ["-c:v", "libaom-av1", "-cpu-used", "8", "-crf", "45", "-b:v", "0", "-threads", "1", "-row-mt", "0"],
};

const audioCodec: Record<Audio["codec"], string[]> = {
  aac: ["aac", "-b:a:{i}", "96k"],
  eac3: ["eac3", "-b:a:{i}", "192k"],
  opus: ["libopus", "-b:a:{i}", "64k"],
};

const LINES: Record<string, string> = {
  eng: "The lanterns are lit.",
  ger: "Die Laternen brennen.",
  ita: "Le lanterne sono accese.",
  fre: "Les lanternes sont allumées.",
};
const line = (lang: string, forced?: boolean) => (forced ? "[Sign] Harbour" : (LINES[lang] ?? lang));

const srt = (text: string) => `1\n00:00:00,500 --> 00:00:01,500\n${text}\n`;
const ass = (text: string) =>
  [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, Bold, Italic, Alignment, MarginL, MarginR, MarginV",
    "Style: Default,Sans,16,&H00FFFFFF,0,0,2,10,10,10",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Text",
    `Dialogue: 0,0:00:00.50,0:00:01.50,Default,{\\i1}${text}{\\i0}`,
    "",
  ].join("\n");

/** ffmpeg argv for one fixture; subtitle inputs are written into `work` first. */
export function fixtureArgs(f: Fixture, out: string, work: string): string[] {
  const d = f.seconds;
  // -copyts keeps the subtitle cues at their written times; every lavfi input starts at 0 anyway.
  const args = ["-copyts", "-f", "lavfi", "-i", `testsrc2=s=${W}x${H}:r=${FPS}:d=${d}`];
  for (const a of f.audio) {
    const layout = a.channels === 6 ? "5.1" : "stereo";
    args.push("-f", "lavfi", "-i", `aevalsrc=0.3*sin(2*PI*${a.hz}*t):c=${layout}:s=48000:d=${d}`);
  }
  f.subs.forEach((s, i) => {
    const file = join(work, `sub${i}.${s.kind === "pgs" ? "sup" : s.kind === "ass" ? "ass" : "srt"}`);
    if (s.kind === "pgs") writeFileSync(file, pgsCue(W, H, 0.5, 1.5));
    else writeFileSync(file, s.kind === "ass" ? ass(line(s.lang)) : srt(line(s.lang, s.forced)));
    args.push("-i", file);
  });
  args.push("-map", "0:v", ...f.audio.flatMap((_, i) => ["-map", `${i + 1}:a`]));
  args.push(...f.subs.flatMap((_, i) => ["-map", `${i + 1 + f.audio.length}:s`]));
  args.push("-map_metadata", "-1", "-map_chapters", "-1", ...video[f.video]);
  f.audio.forEach((a, i) => {
    const [name, ...rest] = audioCodec[a.codec];
    args.push(`-c:a:${i}`, name as string, ...rest.map((r) => r.replace("{i}", String(i))));
    if (a.lang) args.push(`-metadata:s:a:${i}`, `language=${a.lang}`);
  });
  f.subs.forEach((s, i) => {
    args.push(`-c:s:${i}`, s.kind === "pgs" ? "copy" : s.kind, `-metadata:s:s:${i}`, `language=${s.lang}`);
    args.push(`-disposition:s:${i}`, s.forced ? "forced" : "0");
  });
  if (f.path.endsWith(".mp4")) args.push("-movflags", "+faststart");
  return [...args, ...BITEXACT, join(out, f.path)];
}

/** Refuses to wipe a directory it did not create. */
function prepare(out: string) {
  if (existsSync(out) && readdirSync(out).length > 0 && !existsSync(join(out, MARKER))) {
    throw new Error(`${out} is not empty and was not made by the fixture generator; refusing to overwrite it`);
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, MARKER), "Generated by tools/fixtures. Safe to delete.\n");
  for (const f of library) mkdirSync(dirname(join(out, f.path)), { recursive: true });
}

export function generate(outDir = ".fixtures"): string {
  const out = resolve(outDir);
  if (!Bun.which("ffmpeg")) throw new Error("tools/fixtures needs ffmpeg on PATH");
  prepare(out);
  const work = join(out, ".work");
  for (const f of library) {
    mkdirSync(work, { recursive: true });
    const argv = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...fixtureArgs(f, out, work)];
    const run = Bun.spawnSync(argv, { stdout: "inherit", stderr: "inherit" });
    if (run.exitCode !== 0) throw new Error(`ffmpeg failed for ${f.path} (exit ${run.exitCode})`);
    rmSync(work, { recursive: true });
    for (const lang of f.sidecars ?? []) {
      writeFileSync(join(out, f.path.replace(/\.[^.]+$/, `.${lang}.srt`)), srt(line(lang)));
    }
  }
  return out;
}

if (import.meta.main) {
  const out = generate(process.argv[2]);
  console.log(`Fixture library (${library.length} videos) in ${out}`);
}
