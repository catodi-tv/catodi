// Sound in sync after a live transcode (W8.3, the Hobbit 2 finding). Fixture: a generated clip whose sound stream
// starts 1.5 s after the picture (a container start offset, common for E-AC-3 in MKV) and beeps every 3 s. The
// segments are read back the way a browser reads them: from each fragment's decode time, ignoring init.mp4's edit
// lists (`-ignore_editlist`), since browsers drop empty edits. Real ffmpeg; skipped without it on PATH.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TranscodeSpec } from "@catodi/transcode";
import { buildArgv } from "./argv.ts";

const ffmpeg = Bun.which("ffmpeg");
const ffprobe = Bun.which("ffprobe");
const real = !!ffmpeg && !!ffprobe;
const dir = mkdtempSync(join(tmpdir(), "catodi-sync-"));
const src = join(dir, "late.mkv");
/** Beeps in the file's time: the sound starts at 1.5 s and beeps at its own 0, 3, 6 … */
const BEEPS = Array.from({ length: 12 }, (_, i) => 1.5 + 3 * i);

const run = (argv: string[]) => {
  const p = Bun.spawnSync(argv, { stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(p.stderr.toString().slice(-800));
  return p.stderr.toString();
};

beforeAll(() => {
  if (!real) return;
  const ff = ffmpeg as string;
  run([
    ff,
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x180:rate=24",
    "-t",
    "30",
    "-c:v",
    "libx264",
    "-g",
    "48",
    "-pix_fmt",
    "yuv420p",
    join(dir, "v.mkv"),
  ]);
  run([
    ff,
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "aevalsrc=sin(2*PI*440*t)*lt(mod(t\\,3)\\,0.2):s=48000",
    "-t",
    "27",
    "-ac",
    "6",
    "-c:a",
    "eac3",
    "-b:a",
    "384k",
    join(dir, "a.mka"),
  ]);
  run([
    ff,
    "-v",
    "error",
    "-i",
    join(dir, "v.mkv"),
    "-itsoffset",
    "1.5",
    "-i",
    join(dir, "a.mka"),
    "-map",
    "0:v",
    "-map",
    "1:a",
    "-c",
    "copy",
    src,
  ]);
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Transcodes with our argv, joins init and segments, and measures each beep against the first picture. */
function measure(name: string, o: { startSegment?: number; copyAudio?: boolean; audioOffsetMs?: number }) {
  const out = join(dir, name);
  mkdirSync(out);
  const spec = TranscodeSpec.parse({
    kind: "live",
    source: { path: src },
    sourceVideo: { codec: "h264" },
    video: { codec: "h264", width: 320, height: 180, bitrateKbps: 500 },
    audio: o.copyAudio ? { track: 0, copy: true } : { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 },
    startSegment: o.startSegment ?? 0,
    audioOffsetMs: o.audioOffsetMs ?? 0,
  });
  run(buildArgv("cpu", spec, { ffmpeg: ffmpeg as string, input: src, outDir: out }));
  const segs = readdirSync(out)
    .filter((f) => f.endsWith(".m4s"))
    .sort();
  const joined = join(out, "all.mp4");
  writeFileSync(joined, Buffer.concat(["init.mp4", ...segs].map((f) => readFileSync(join(out, f)))));
  // The picture with its edit list (browsers apply a single edit's media time, the B-frame delay), the sound without
  // (they drop the empty edit that used to carry a late start).
  const videoStart = Number(
    Bun.spawnSync([
      ffprobe as string,
      "-v",
      "error",
      "-select_streams",
      "v",
      "-show_entries",
      "stream=start_time",
      "-of",
      "csv=p=0",
      joined,
    ]).stdout.toString(),
  );
  const log = run([
    ffmpeg as string,
    "-ignore_editlist",
    "1",
    "-copyts",
    "-i",
    joined,
    "-map",
    "0:a",
    "-af",
    "silencedetect=n=-40dB:d=0.5",
    "-f",
    "null",
    "-",
  ]);
  const onsets = [...log.matchAll(/silence_end: ([\d.]+)/g)]
    .map((m) => Number(m[1]) - videoStart)
    .filter((m) => m < 24); // the clip's end is silent too
  const from = spec.startSegment * spec.segmentS;
  const expected = BEEPS.map((b) => b + spec.audioOffsetMs / 1000 - from);
  // Each measured beep sits on an expected one (a 1.5 s error lands between two beeps 3 s apart).
  const worst = Math.max(...onsets.map((m) => Math.min(...expected.map((e) => Math.abs(e - m)))));
  return { onsets, worst };
}

test.skipIf(!real)(
  "late sound stays in sync when it is encoded",
  () => {
    const r = measure("enc", {});
    expect(r.onsets.length).toBeGreaterThan(3);
    expect(r.onsets[0]).toBeCloseTo(1.5, 1);
    expect(r.worst).toBeLessThan(0.045);
  },
  60_000,
);

test.skipIf(!real)(
  "… and after a far seek (a run from segment 2)",
  () => {
    const r = measure("seek", { startSegment: 2 });
    expect(r.onsets.length).toBeGreaterThan(2);
    expect(r.worst).toBeLessThan(0.045);
  },
  60_000,
);

test.skipIf(!real)(
  "… and when it is copied",
  () => {
    const r = measure("copy", { copyAudio: true });
    expect(r.onsets.length).toBeGreaterThan(3);
    expect(r.worst).toBeLessThan(0.045);
  },
  60_000,
);

test.skipIf(!real)(
  "the person's offset moves the sound, encoded (+250 ms) and copied (−250 ms)",
  () => {
    const later = measure("plus", { audioOffsetMs: 250 });
    expect(later.onsets[0]).toBeCloseTo(1.75, 1);
    expect(later.worst).toBeLessThan(0.045);
    const earlier = measure("minus", { copyAudio: true, audioOffsetMs: -250 });
    expect(earlier.worst).toBeLessThan(0.045);
  },
  60_000,
);
