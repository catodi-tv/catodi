import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ClaimedJob, PrepareSpec, RepackSpec, TranscodeSpec, TrickplaySpec } from "@catodi/transcode";
import {
  type Attempt,
  countCues,
  inputOf,
  parseMediaMap,
  runJob,
  SIDE_MAX,
  utf8Copy,
  whyFailed,
  writtenS,
} from "./jobs.ts";
import { pgsBox } from "./pgs.ts";
import { keyframesArgv, parseKeyframes } from "./probe.ts";

const dir = mkdtempSync(join(tmpdir(), "catodi-jobs-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("the media map moves the server's path onto this worker's mount; a missing file falls back to the URL", () => {
  const map = parseMediaMap("/media=/mnt/nas,broken,/x=/y/");
  expect(map).toEqual([
    ["/media", "/mnt/nas"],
    ["/x", "/y/"],
  ]);
  expect(inputOf({ mediaMap: map }, { path: "/media/a b/c.mkv" })).toBe("/mnt/nas/a b/c.mkv");
  expect(inputOf({ mediaMap: map }, { path: "/mediathek/c.mkv" })).toBe("/mediathek/c.mkv");
  const server = "http://catodi:7787";
  expect(inputOf({ mediaMap: map, server }, { path: "/x/c.mkv", url: "/s/t/c" })).toBe("http://catodi:7787/s/t/c");
  expect(inputOf({ server }, { path: dir, url: "/s/t/c" })).toBe(dir);
});

test("progress is the newest time= on stderr", () => {
  expect(writtenS("frame= 10 time=00:00:01.50 bitrate=1\rframe= 99 time=01:02:03.25 bitrate=1")).toBe(3723.25);
  expect(writtenS("Input #0, matroska")).toBeNull();
});

test("cues are counted by their timing lines", () => {
  expect(countCues("WEBVTT\n\n00:00.500 --> 00:01.500\nhi\n\n00:02.000 --> 00:03.000\nyo\n")).toBe(2);
  expect(countCues("WEBVTT\n")).toBe(0);
});

/** A fake ffmpeg: writes init and two segments next to its last argument (the playlist), the second only after a pause. */
function fakeFfmpeg(body: string) {
  const p = join(dir, `ff-${Math.random()}`);
  writeFileSync(p, `#!/bin/sh\nfor a; do last="$a"; done\nout=$(dirname "$last")\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}

function attempt(spec: ClaimedJob["spec"], out: string, signal = new AbortController().signal) {
  mkdirSync(out, { recursive: true });
  const published: string[] = [];
  let restart: number | undefined;
  const att: Attempt & { published: string[]; restart(n: number): void } = {
    job: { jobId: "jb_1", attempt: 1, kind: spec.kind, spec, leaseMs: 10_000 },
    signal,
    dir: out,
    publish: async (name) => void published.push(name),
    attach: () => {},
    takeRestart: () => {
      const n = restart;
      restart = undefined;
      return n;
    },
    published,
    restart: (n) => {
      restart = n;
    },
  };
  return att;
}

const live = {
  kind: "live",
  source: { path: "/media/a.mkv" },
  video: { codec: "h264", width: 1280, height: 720, bitrateKbps: 3000, tonemap: false, deinterlace: false },
  audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 },
  segmentS: 6,
  startSegment: 0,
  segmentType: "fmp4",
  audioOffsetMs: 0,
} as const;

test("a live job hands over init and each finished segment once and reports the highest segment", async () => {
  const ff = fakeFfmpeg(
    `echo i > "$out/init.mp4"; echo a > "$out/seg_00000.m4s"; echo t > "$out/seg_00001.m4s.tmp"; sleep 0.7; mv "$out/seg_00001.m4s.tmp" "$out/seg_00001.m4s"; echo p > "$out/ffmpeg.m3u8"`,
  );
  const att = attempt(live, join(dir, "live"));
  const out = await runJob({ backend: "cpu", ffmpeg: ff, ffprobe: "ffprobe", scratch: dir }, att);
  expect(out).toMatchObject({ ok: true });
  expect(att.published).toEqual(["init.mp4", "seg_00000.m4s", "seg_00001.m4s"]);
  expect(att.lastSegment).toBe(1);
});

test("restartAt runs ffmpeg again from that segment in the same folder", async () => {
  const ff = fakeFfmpeg(`echo "$@" >> "$out/../argv.log"; echo x > "$out/seg_00000.m4s"`);
  const out = join(dir, "restart", "a1");
  const att = attempt(live, out);
  let first = true;
  att.attach = () => {
    if (first) att.restart(42);
    first = false;
  };
  expect(await runJob({ backend: "cpu", ffmpeg: ff, ffprobe: "ffprobe", scratch: dir }, att)).toMatchObject({
    ok: true,
  });
  const runs = (await Bun.file(join(dir, "restart", "argv.log")).text()).trim().split("\n");
  expect(runs).toHaveLength(2);
  expect(runs[1]).toContain("-ss 252");
  expect(runs[1]).toContain("-start_number 42");
});

test("an image sidecar's start is probed without blocking the event loop (other attempts' heartbeats)", async () => {
  const ff = fakeFfmpeg(`echo "$@" > "$out/../argv.log"`);
  const probe = join(dir, "slow-probe");
  writeFileSync(probe, "#!/bin/sh\nsleep 0.4\necho 2.5\n");
  chmodSync(probe, 0o755);
  const side = join(dir, "side.sup");
  writeFileSync(side, "");
  const att = attempt({ ...live, burnIn: { track: 0, image: true, source: { path: side } } }, join(dir, "side", "a1"));
  let ticks = 0;
  const t = setInterval(() => ticks++, 50);
  await runJob({ backend: "cpu", ffmpeg: ff, ffprobe: probe, scratch: dir }, att);
  clearInterval(t);
  expect(ticks).toBeGreaterThanOrEqual(4);
  expect(readFileSync(join(dir, "side", "argv.log"), "utf8")).toContain(`-itsoffset 2.5 -i ${side}`);
});

test("APP-65: after a backward restart the old run's later segments count only once the new run reaches them", async () => {
  const ff = fakeFfmpeg(
    `case "$*" in *"-start_number 335"*) for i in 5 6 7; do echo o > "$out/seg_0033$i.m4s"; done;; *) sleep 0.8; echo n > "$out/seg_00334.m4s"; sleep 0.6;; esac`,
  );
  const att = attempt({ ...live, startSegment: 335 }, join(dir, "back", "a1"));
  let runs = 0;
  let midway: number | undefined = -1;
  att.attach = () => {
    if (++runs === 1) att.restart(334);
    else setTimeout(() => (midway = att.lastSegment), 500);
  };
  expect(await runJob({ backend: "cpu", ffmpeg: ff, ffprobe: "ffprobe", scratch: dir }, att)).toMatchObject({
    ok: true,
  });
  // Before 334 is written nothing of this run counts (337 throttled ffmpeg on staging); after it, 334-337 do.
  expect(midway).toBeUndefined();
  expect(att.lastSegment).toBe(337);
});

test("an ffmpeg that breaks midway goes on from the segment it cut short, and fails once it adds none", async () => {
  // As VideoToolbox did after a pause of 193 s: the error, then the half-written segment under its final name.
  const broken = (n: number) =>
    `echo cut > "$out/seg_0000${n}.m4s"; echo "[hls @ 0x1] Opening '$out/seg_0000${n}.m4s.tmp' for writing" >&2; echo "Conversion failed!" >&2; exit 187`;
  const run = async (name: string, body: string) => {
    const att = attempt(live, join(dir, name, "a1"));
    const out = await runJob({ backend: "cpu", ffmpeg: fakeFfmpeg(body), ffprobe: "ffprobe", scratch: dir }, att);
    return { att, out };
  };
  const ok = await run(
    "broke",
    `case "$*" in *"-start_number 2"*) echo whole > "$out/seg_00002.m4s";; *) echo a > "$out/seg_00000.m4s"; echo b > "$out/seg_00001.m4s"; ${broken(2)};; esac`,
  );
  expect(ok.out).toMatchObject({ ok: true });
  expect(ok.att.lastSegment).toBe(2);
  expect(ok.att.published).toEqual(["seg_00000.m4s", "seg_00001.m4s", "seg_00002.m4s"]);
  expect(readFileSync(join(dir, "broke", "a1", "seg_00002.m4s"), "utf8")).toBe("whole\n");
  expect(ok.att.facts).toEqual({ brokeAt: 2, error: "Conversion failed!" });
  const stuck = await run("stuck", `echo a > "$out/seg_00000.m4s"; echo b > "$out/seg_00001.m4s"; ${broken(2)}`);
  expect(stuck.out).toMatchObject({ ok: false, code: "transcode.ffmpeg-failed" });
});

test("a GPU that makes no segment hands the film to the CPU, once, and only what the CPU can do", async () => {
  // The GPU run fails; `cpu` is what the CPU run does.
  const run = async (name: string, spec: Parameters<typeof attempt>[0], cpu: string, gpu = "") => {
    const ff = fakeFfmpeg(
      `echo "$@" >> "$out/../argv.log"; case "$*" in *vaapi*) ${gpu} echo "Device creation failed: -5." >&2; exit 251;; *) ${cpu};; esac`,
    );
    const att = attempt(spec, join(dir, name, "a1"));
    const env = {
      backend: "vaapi" as const,
      device: "/dev/dri/renderD128",
      ffmpeg: ff,
      ffprobe: "ffprobe",
      scratch: dir,
    };
    const out = await runJob(env, att);
    return {
      att,
      out,
      runs: readFileSync(join(dir, name, "argv.log"), "utf8")
        .trim()
        .split("\n"),
    };
  };
  const ok = await run("gpu-dead", live, `echo a > "$out/seg_00000.m4s"`);
  expect(ok.out).toMatchObject({ ok: true });
  expect(ok.att.published).toEqual(["seg_00000.m4s"]);
  expect(ok.att.facts).toEqual({ encodeOn: "cpu", gpuFailed: "Device creation failed: -5." });
  expect(ok.runs).toHaveLength(2);
  expect(ok.runs[1]).toContain("libx264");
  // A file neither can read fails after the second run.
  const bad = await run("both-dead", live, `echo "Invalid data" >&2; exit 1`);
  expect(bad.out).toMatchObject({ ok: false, code: "transcode.ffmpeg-failed", message: "Invalid data" });
  expect(bad.runs).toHaveLength(2);
  // Not at 4K (far from real time), and not once the player holds the GPU's segments.
  const tall = await run("gpu-4k", { ...live, video: { ...live.video, width: 3840, height: 2160 } }, "true");
  expect(tall.out).toMatchObject({ ok: false, message: "Device creation failed: -5." });
  expect(tall.runs).toHaveLength(1);
  const late = await run("gpu-late", live, "true", `echo a > "$out/seg_00000.m4s"; sleep 0.8;`);
  expect(late.out).toMatchObject({ ok: false });
  expect(late.runs).toHaveLength(1);
});

test("a failing ffmpeg fails the attempt with its last stderr line; a refused target is not retried", async () => {
  const ff = fakeFfmpeg(`echo "Conversion failed!" >&2; exit 1`);
  const out = await runJob(
    { backend: "cpu", ffmpeg: ff, ffprobe: "ffprobe", scratch: dir },
    attempt(live, join(dir, "f")),
  );
  expect(out).toMatchObject({
    ok: false,
    code: "transcode.ffmpeg-failed",
    message: "Conversion failed!",
    retryable: false,
  });
  const dv5 = {
    ...live,
    sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "dv", dvProfile: 5, interlaced: false },
    video: { ...live.video, tonemap: true },
  } as const;
  expect(
    await runJob({ backend: "cpu", ffmpeg: ff, ffprobe: "ffprobe", scratch: dir }, attempt(dv5, join(dir, "u"))),
  ).toMatchObject({
    ok: false,
    code: "transcode.unsupported",
    retryable: false,
  });
});

test("subtitles: each track on its own, a failed one named, the rest published with their cues", async () => {
  const ff = fakeFfmpeg(
    `case "$*" in *0:s:1*) echo "bad track" >&2; exit 1;; esac; printf 'WEBVTT\\n\\n00:00.500 --> 00:01.500\\nhi\\n' > "$last"`,
  );
  const att = attempt(
    { kind: "subtitles", source: { path: "/media/a.mkv" }, tracks: [0, 1], sidecars: [] },
    join(dir, "subs"),
  );
  const out = await runJob({ backend: "cpu", ffmpeg: ff, ffprobe: "ffprobe", scratch: dir }, att);
  expect(out).toMatchObject({
    ok: true,
    result: {
      tracks: [{ track: 0, output: "sub_0.vtt", cues: 1 }],
      failed: [{ track: 1, code: "subtitles.unreadable" }],
    },
  });
  expect(att.published).toEqual(["sub_0.vtt"]);
});

// PLAY-14 with real ffmpeg: sidecar .srt (UTF-8 and Windows-1252), .ass and .vtt files become WebVTT under their
// place among the version's subtitle tracks, umlauts intact.
test.skipIf(!Bun.which("ffmpeg"))("sidecar text subtitles are converted to WebVTT, a Latin-1 .srt too", async () => {
  const sd = join(dir, "sidecars");
  mkdirSync(sd, { recursive: true });
  const srt = "1\n00:00:01,000 --> 00:00:02,500\nGrüße aus Zürich\n\n2\n00:00:03,000 --> 00:00:04,000\n<i>Ende</i>\n";
  writeFileSync(join(sd, "Film.de.srt"), srt);
  writeFileSync(join(sd, "Film.de.forced.srt"), Buffer.from(srt, "latin1"));
  writeFileSync(
    join(sd, "Film.en.ass"),
    [
      "[Script Info]",
      "ScriptType: v4.00+",
      "",
      "[V4+ Styles]",
      "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
      "Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1",
      "",
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\b1}Hello{\\b0} there",
      "",
    ].join("\n"),
  );
  writeFileSync(join(sd, "Film.it.vtt"), "WEBVTT\n\n00:01.000 --> 00:02.000\nCiao\n");
  expect(utf8Copy(join(sd, "Film.de.srt"), join(sd, "x"))).toBe(join(sd, "Film.de.srt"));
  expect(utf8Copy(join(sd, "nope.srt"), join(sd, "x"))).toBe(join(sd, "nope.srt"));
  // UTF-16 with a BOM is ffmpeg's to read (a 1252 copy would be NUL garbage); an oversized file is never read whole.
  writeFileSync(join(sd, "u16.srt"), Buffer.from("\ufeff1\n00:00:01,000 --> 00:00:02,000\nHi\n", "utf16le"));
  expect(utf8Copy(join(sd, "u16.srt"), join(sd, "x"))).toBe(join(sd, "u16.srt"));
  writeFileSync(join(sd, "big.srt"), Buffer.alloc(SIDE_MAX + 1, 0xe9));
  expect(utf8Copy(join(sd, "big.srt"), join(sd, "x"))).toBe(join(sd, "big.srt"));
  rmSync(join(sd, "big.srt"));
  const side = (track: number, name: string) => ({ track, source: { path: join(sd, name) } });
  const att = attempt(
    {
      kind: "subtitles",
      source: { path: join(sd, "Film.mkv") },
      tracks: [],
      sidecars: [side(2, "Film.de.srt"), side(3, "Film.de.forced.srt"), side(4, "Film.en.ass"), side(5, "Film.it.vtt")],
    },
    join(sd, "out"),
  );
  const out = await runJob(
    { backend: "cpu", ffmpeg: Bun.which("ffmpeg") as string, ffprobe: "ffprobe", scratch: dir },
    att,
  );
  expect(out).toMatchObject({
    ok: true,
    result: {
      tracks: [
        { track: 2, output: "sub_2.vtt", cues: 2 },
        { track: 3, output: "sub_3.vtt", cues: 2 },
        { track: 4, output: "sub_4.vtt", cues: 1 },
        { track: 5, output: "sub_5.vtt", cues: 1 },
      ],
      failed: [],
    },
  });
  const read = (n: number) => readFileSync(join(sd, "out", `sub_${n}.vtt`), "utf8");
  for (const n of [2, 3]) {
    expect(read(n)).toStartWith("WEBVTT");
    expect(read(n)).toContain("00:01.000 --> 00:02.500");
    expect(read(n)).toContain("Grüße aus Zürich");
  }
  expect(read(4)).toContain("<b>Hello</b> there");
  expect(read(4)).not.toContain("{\\b1}");
  expect(read(5)).toContain("Ciao");
  expect(att.published).toEqual(["sub_2.vtt", "sub_3.vtt", "sub_4.vtt", "sub_5.vtt"]);
});

// PLAY-14 with real ffmpeg: a .sup next to the file burned into a live job that starts at a far seek shows its box
// exactly while the cue is on (ffmpeg starts every input at 0; a seek on the .sup input drops its pictures).
test.skipIf(!Bun.which("ffmpeg") || !Bun.which("ffprobe"))(
  "an image sidecar is burned in at its own times",
  async () => {
    const sd = join(dir, "sup");
    mkdirSync(join(sd, "out"), { recursive: true });
    const src = join(sd, "Grey.mkv");
    const sup = join(sd, "Grey.de.sup");
    const gen = Bun.spawnSync([
      ...[Bun.which("ffmpeg") as string, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=640x360:r=25:d=20"],
      ...["-f", "lavfi", "-i", "sine=d=20", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", src],
    ]);
    expect(gen.exitCode).toBe(0);
    writeFileSync(sup, pgsBox({ width: 640, height: 360, x: 100, y: 100, w: 200, h: 80, fromS: 12.5, toS: 15 }));
    const spec = TranscodeSpec.parse({
      ...live,
      source: { path: src },
      sourceVideo: { codec: "h264" },
      video: { ...live.video, width: 640, height: 360 },
      burnIn: { track: 0, image: true, source: { path: sup } },
      startSegment: 2,
    });
    const att = attempt(spec, join(sd, "out"));
    const env = {
      backend: "cpu" as const,
      ffmpeg: Bun.which("ffmpeg") as string,
      ffprobe: Bun.which("ffprobe") as string,
      scratch: dir,
    };
    expect(await runJob(env, att)).toMatchObject({ ok: true });
    // Segment 2 is 12-18 s of the file: the box (Y 235) is on from 12.5 to 15 s, grey (Y 126) otherwise.
    const joined = join(sd, "j.mp4");
    writeFileSync(
      joined,
      Buffer.concat([readFileSync(join(sd, "out", "init.mp4")), readFileSync(join(sd, "out", "seg_00002.m4s"))]),
    );
    const r = Bun.spawnSync(
      [
        env.ffmpeg,
        "-v",
        "info",
        "-copyts",
        "-i",
        joined,
        "-vf",
        "crop=200:80:100:100,signalstats,metadata=print:key=lavfi.signalstats.YAVG",
        "-f",
        "null",
        "-",
      ],
      { stderr: "pipe" },
    );
    const lit = [...r.stderr.toString().matchAll(/pts_time:([0-9.]+)[\s\S]*?YAVG=([0-9.]+)/g)]
      .filter((m) => Number(m[2]) > 200)
      .map((m) => Number(m[1]));
    expect(lit.length).toBeGreaterThan(55);
    expect(Math.min(...lit)).toBeCloseTo(12.5, 0);
    expect(Math.max(...lit)).toBeCloseTo(15, 0);
  },
);

// A Windows-1252 .srt burned in (a player without WebVTT) is read as a UTF-8 copy, like an extracted one.
test.skipIf(!Bun.which("ffmpeg") || !Bun.which("ffprobe"))(
  "a legacy text sidecar is burned in from UTF-8",
  async () => {
    const sd = join(dir, "burn-1252");
    mkdirSync(join(sd, "out"), { recursive: true });
    const src = join(sd, "Grey.mkv");
    const srt = join(sd, "Grey.de.srt");
    const gen = Bun.spawnSync([
      ...[Bun.which("ffmpeg") as string, "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=320x180:r=25:d=3"],
      ...["-f", "lavfi", "-i", "sine=d=3", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", src],
    ]);
    expect(gen.exitCode).toBe(0);
    writeFileSync(srt, Buffer.from("1\r\n00:00:01,000 --> 00:00:02,000\r\nGr\xfc\xdfe\r\n", "latin1"));
    const spec = TranscodeSpec.parse({
      ...live,
      source: { path: src },
      sourceVideo: { codec: "h264" },
      video: { ...live.video, width: 320, height: 180 },
      burnIn: { track: 0, image: false, source: { path: srt } },
    });
    const att = attempt(spec, join(sd, "out"));
    const env = {
      backend: "cpu" as const,
      ffmpeg: Bun.which("ffmpeg") as string,
      ffprobe: Bun.which("ffprobe") as string,
      scratch: dir,
    };
    expect(await runJob(env, att)).toMatchObject({ ok: true });
    expect(readFileSync(join(sd, "out", "side_burn.srt"), "utf8")).toContain("Grüße");
    expect(att.published.some((n) => n.startsWith("side"))).toBe(false);
  },
);

// The real thing (ffmpeg and ffprobe on PATH; the agent container has them in .local/tools): a 4 s clip with two audio
// tracks becomes one MP4 with both, the German one first and default, and progress reaches the end.
const ffmpeg = Bun.which("ffmpeg");
const ffprobe = Bun.which("ffprobe");
test.skipIf(!ffmpeg || !ffprobe)("a prepare job writes one MP4 with the asked audio tracks in order", async () => {
  const src = join(dir, "two-audio.mkv");
  const gen = Bun.spawnSync([
    ffmpeg as string,
    ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=4"],
    ...["-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-f", "lavfi", "-i", "sine=frequency=660:duration=4"],
    ...["-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "ac3"],
    ...["-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=ger", src],
  ]);
  expect(gen.exitCode).toBe(0);
  const spec = PrepareSpec.parse({
    kind: "prepare",
    source: { path: src },
    sourceVideo: { codec: "h264", bitDepth: 8, interlaced: false },
    video: { codec: "h264", width: 426, height: 240, bitrateKbps: 400, tonemap: false, deinterlace: false },
    audio: [
      { track: 1, codec: "aac", channels: 2, bitrateKbps: 96 },
      { track: 0, codec: "aac", channels: 2, bitrateKbps: 96 },
    ],
    container: "mp4",
  });
  const att = attempt(spec, join(dir, "prep"));
  const out = await runJob({ backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: dir }, att);
  expect(out).toMatchObject({ ok: true });
  expect(att.published).toEqual(["prepared.mp4"]);
  const probe = Bun.spawnSync([
    ffprobe as string,
    ...["-v", "error", "-show_entries", "stream=codec_name,codec_type,height:stream_tags=language"],
    ...["-show_entries", "stream_disposition=default", "-of", "json", join(dir, "prep", "prepared.mp4")],
  ]);
  const streams = JSON.parse(probe.stdout.toString()).streams;
  expect(
    streams.map((s: { codec_type: string; codec_name: string; tags?: { language?: string } }) => [
      s.codec_name,
      s.tags?.language,
    ]),
  ).toEqual([
    ["h264", "und"],
    ["aac", "ger"],
    ["aac", "eng"],
  ]);
  expect(streams[0].height).toBe(240);
  expect(streams.map((s: { disposition: { default: number } }) => s.disposition.default)).toEqual([1, 1, 0]);
});

test.skipIf(!ffmpeg || !ffprobe)("a frame job writes one JPEG at the position; a seek past the end fails", async () => {
  const src = join(dir, "frame-src.mkv");
  const gen = Bun.spawnSync([
    ffmpeg as string,
    ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=4"],
    ...["-c:v", "libx264", "-preset", "ultrafast", src],
  ]);
  expect(gen.exitCode).toBe(0);
  const env = { backend: "cpu" as const, ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: dir };
  const ok = attempt({ kind: "frame", source: { path: src }, atS: 2, width: 320 }, join(dir, "frame-ok"));
  expect(await runJob(env, ok)).toMatchObject({ ok: true });
  expect(ok.published).toEqual(["frame.jpg"]);
  const size = Bun.spawnSync([
    ffprobe as string,
    ...["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", join(dir, "frame-ok", "frame.jpg")],
  ]);
  expect(size.stdout.toString().trim()).toBe("320,180");
  const late = attempt({ kind: "frame", source: { path: src }, atS: 600, width: 320 }, join(dir, "frame-late"));
  expect(await runJob(env, late)).toMatchObject({ ok: false, code: "frame.failed" });
});

// The tools with the disc protocol swapped for a plain clip: everything but reading the image itself is the real thing.
function discTools(plain: string) {
  const wrap = (tool: string) => {
    const p = join(dir, `disc-${Math.random()}`);
    writeFileSync(
      p,
      `#!/bin/bash\nargs=(); while [ $# -gt 0 ]; do case "$1" in -playlist) shift;; bluray:*) args+=("${plain}");; *) args+=("$1");; esac; shift; done\nexec "${tool}" "\${args[@]}"\n`,
    );
    chmodSync(p, 0o755);
    return p;
  };
  return { ffmpeg: wrap(ffmpeg as string), ffprobe: wrap(ffprobe as string) };
}

test.skipIf(!ffmpeg || !ffprobe)(
  "a repack job copies every track with its language, and keeps no bad file",
  async () => {
    const iso = join(dir, "disc.iso");
    writeFileSync(iso, "");
    const src = join(dir, "disc.m2ts");
    const gen = Bun.spawnSync([
      ffmpeg as string,
      ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=24:duration=8"],
      ...["-f", "lavfi", "-i", "sine=frequency=440:duration=8", "-f", "lavfi", "-i", "sine=frequency=660:duration=8"],
      ...["-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-preset", "ultrafast", "-g", "24"],
      ...["-c:a:0", "ac3", "-c:a:1", "pcm_bluray", "-ar:a:1", "48000", "-mpegts_m2ts_mode", "1", "-f", "mpegts", src],
    ]);
    expect(gen.exitCode).toBe(0);
    const spec = RepackSpec.parse({
      kind: "repack",
      source: { path: iso },
      playlist: 800,
      durationS: 8,
      // The disc's order, not the clip's: the Italian PCM track plays first.
      tracks: [
        { pid: 0x1011, kind: "video", lang: null, pcm: false },
        { pid: 0x1101, kind: "audio", lang: "ita", pcm: true },
        { pid: 0x1100, kind: "audio", lang: "deu", pcm: false },
      ],
    });
    const env = { backend: "cpu" as const, ...discTools(src), scratch: dir };
    const att = attempt(spec, join(dir, "repack"));
    expect(await runJob(env, att)).toMatchObject({ ok: true });
    expect(att.published).toEqual(["repacked.mkv"]);
    const probe = Bun.spawnSync([
      ffprobe as string,
      ...["-v", "error", "-show_entries", "stream=codec_name:stream_tags=language:stream_disposition=default"],
      ...["-of", "json", join(dir, "repack", "repacked.mkv")],
    ]);
    expect(
      JSON.parse(probe.stdout.toString()).streams.map(
        (s: { codec_name: string; tags?: { language?: string }; disposition: { default: number } }) => [
          s.codec_name,
          s.tags?.language ?? null,
          s.disposition.default,
        ],
      ),
    ).toEqual([
      ["h264", null, 1],
      ["flac", "ita", 1],
      ["ac3", "deu", 0],
    ]);

    // Shorter than the playlist, a track the disc promised but does not have, no image at all: no file is left.
    for (const [n, bad, code] of [
      [1, { ...spec, durationS: 60 }, "disc.incomplete"],
      [
        2,
        { ...spec, tracks: [...spec.tracks, { pid: 0x1200, kind: "subtitle", lang: "deu", pcm: false }] },
        "disc.incomplete",
      ],
      [3, { ...spec, source: { path: join(dir, "gone.iso") } }, "disc.not-mounted"],
    ] as const) {
      const out = join(dir, `repack-${n}`);
      expect(await runJob(env, attempt(RepackSpec.parse(bad), out))).toMatchObject({
        ok: false,
        code,
        retryable: false,
      });
      expect(readdirSync(out)).toEqual([]);
    }
  },
);

// W6.10: the TV-safe prepared version of a DTS 5.1 film: the video copied bit for bit, DTS to E-AC-3 5.1, the AC-3
// track copied, both in the source's order (what video.playback's `preparedOf` asks for).
test.skipIf(!ffmpeg || !ffprobe)("a prepare job turns DTS into E-AC-3 and copies the video", async () => {
  const src = join(dir, "dts.mkv");
  const gen = Bun.spawnSync([
    ffmpeg as string,
    ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=3"],
    ...["-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-f", "lavfi", "-i", "sine=frequency=660:duration=3"],
    ...["-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-preset", "ultrafast"],
    ...["-filter:a:0", "aformat=channel_layouts=5.1(side)", "-c:a:0", "dca", "-strict", "-2", "-c:a:1", "ac3"],
    ...["-metadata:s:a:0", "language=ger", "-metadata:s:a:1", "language=eng", src],
  ]);
  expect(gen.exitCode).toBe(0);
  const spec = PrepareSpec.parse({
    kind: "prepare",
    source: { path: src },
    sourceVideo: { codec: "h264", bitDepth: 8, interlaced: false },
    video: { copy: true },
    audio: [
      { track: 0, codec: "eac3", channels: 6, bitrateKbps: 640 },
      { track: 1, copy: true },
    ],
    container: "mp4",
  });
  const att = attempt(spec, join(dir, "tv"));
  const out = await runJob({ backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: dir }, att);
  expect(out).toMatchObject({ ok: true });
  const probe = Bun.spawnSync([
    ffprobe as string,
    ...["-v", "error", "-show_entries", "stream=codec_name,channels:stream_tags=language:format=format_name"],
    ...["-of", "json", join(dir, "tv", "prepared.mp4")],
  ]);
  const info = JSON.parse(probe.stdout.toString());
  expect(info.format.format_name).toBe("mov,mp4,m4a,3gp,3g2,mj2");
  expect(
    info.streams.map((s: { codec_name: string; channels?: number; tags?: { language?: string } }) => [
      s.codec_name,
      s.channels ?? null,
      s.tags?.language,
    ]),
  ).toEqual([
    ["h264", null, "und"],
    ["eac3", 6, "ger"],
    ["ac3", 1, "eng"],
  ]);
});

test("whyFailed: a SIGKILL nobody sent reads as out of memory; else ffmpeg's last line or its exit code", () => {
  const tail = "frame= 300 fps= 24 q=28.0 size=N/A time=00:00:12.50 bitrate=N/A speed=0.98x";
  expect(whyFailed({ exitCode: null, signal: "SIGKILL", stderrTail: tail })).toContain("out of memory");
  expect(whyFailed({ exitCode: 1, signal: null, stderrTail: "x\nError opening output file\n" })).toBe(
    "Error opening output file",
  );
  expect(whyFailed({ exitCode: 234, signal: null, stderrTail: "" })).toBe("ffmpeg exited with 234");
});

test.skipIf(!ffmpeg || !ffprobe)(
  "trickplay from keyframes only keeps every tick, also after the last keyframe of a long GOP",
  async () => {
    for (const [keys, sheets] of [
      ["0,4.5,9,13.3,20,27.7,35,41,49,55", 1],
      ["0,30", 1],
      ["0,10,20,30,40,50.5", 1],
    ] as const) {
      const input = join(dir, "tp.mkv");
      const gen = Bun.spawnSync([
        ffmpeg as string,
        ...["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=24", "-t", "60", "-c:v", "libx264"],
        ...["-preset", "ultrafast", "-bf", "3", "-g", "1000", "-sc_threshold", "0", "-force_key_frames", keys, input],
      ]);
      expect(gen.exitCode).toBe(0);
      // 2x2 sheets of 160 px: 6 ticks fill one sheet and a half. Gaps over 12 s in the Cues: the server passes the
      // keyframes scan's list.
      const keyframesMs = parseKeyframes(Bun.spawnSync(keyframesArgv(ffprobe as string, input)).stdout.toString());
      const spec = TrickplaySpec.parse({
        kind: "trickplay",
        source: { path: input },
        width: 160,
        cols: 2,
        rows: 2,
        keyframesMs,
      });
      const out = join(dir, `tp-${keys}`);
      const att = attempt(spec, out);
      const r = await runJob(
        { backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: out },
        att,
      );
      expect(r).toMatchObject({ ok: true, result: { frames: 6, sprites: 2 * sheets, width: 160, height: 120 } });
      expect(att.published).toEqual(["sprite_00000.jpg", "sprite_00001.jpg"]);
      // The last tile (tick 50 s) holds a picture, not the black padding of a missing tick.
      const tile = Bun.spawnSync([
        ffmpeg as string,
        ...["-v", "info", "-i", join(out, "sprite_00001.jpg")],
        ...["-vf", "crop=160:120:160:0,signalstats,metadata=print:key=lavfi.signalstats.YAVG", "-f", "null", "-"],
      ]);
      expect(Number(/YAVG=([0-9.]+)/.exec(tile.stderr.toString())?.[1] ?? 0)).toBeGreaterThan(30);
    }
  },
  60_000,
);
