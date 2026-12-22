// Trickplay from the keyframes alone: which keyframes, their bytes per container, what each codec needs to come out
// of the decoder in time order, and the job end to end: the same sheets as the whole-file read, from a small part of
// the file, the full read when there is no usable index or the index lies, and a quick stop when cancelled.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TrickplaySpec } from "@catodi/transcode";
import { cpuChain, trickplayArgv } from "./argv.ts";
import { type Attempt, runJob, videoFacts } from "./jobs.ts";
import { CLUSTER, children, header, type Key, type KeyIndex, keyIndex, openReader, type Reader } from "./keyindex.ts";
import { blaFromCra, el, keyAt, nals, pickKeys, readSample, track } from "./keyread.ts";
import { keyframesArgv, parseKeyframes } from "./probe.ts";
import { runTool } from "./tool.ts";

const ffmpeg = Bun.which("ffmpeg");
const ffprobe = Bun.which("ffprobe");
const dir = mkdtempSync(join(tmpdir(), "catodi-keyread-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("each tick takes the last keyframe before it plus half an interval; a keyframe two ticks share is read once", () => {
  // Keyframes every 4 s, ticks every 10 s: 0 → 4 s (< 5), 1 → 12 s (< 15), 2 → 24 s (< 25), 3 → 32 s (< 35).
  expect(pickKeys([0, 4000, 8000, 12_000, 16_000, 20_000, 24_000, 28_000, 32_000], 4, 10_000)).toEqual([1, 3, 6, 8]);
  // Sparser than the ticks (20 s apart): ticks 0 and 1 share the first, 2 and 3 the second.
  expect(pickKeys([0, 20_000, 40_000], 4, 10_000)).toEqual([0, 1]);
  // A keyframe exactly half an interval past a tick rounds to the next tick (fps rounds halves up).
  expect(pickKeys([0, 5000], 2, 10_000)).toEqual([0, 1]);
  // The picture starts late: no tick before it gets its own; `fps` (start_time=0) fills them with the first one.
  expect(pickKeys([16_000, 22_000, 30_000], 3, 10_000)).toEqual([1]);
  expect(pickKeys([], 3, 10_000)).toEqual([]);
});

test("the track: MP4 sample entries map to Matroska codec IDs; codecs keyread does not take are left to the full read", () => {
  const avcC = new Uint8Array([1, 100, 0, 40, 0xff, 0xe0, 0]);
  expect(track({ container: "mp4", codec: "avc1", init: avcC })?.codecId).toBe("V_MPEG4/ISO/AVC");
  expect(track({ container: "mp4", codec: "hev1", init: hvcC(3) })?.codecId).toBe("V_MPEGH/ISO/HEVC");
  expect(track({ container: "mp4", codec: "av01", init: new Uint8Array(4) })?.codecId).toBe("V_AV1");
  // vpcC is no Matroska CodecPrivate: left out.
  expect(track({ container: "mp4", codec: "vp09", init: new Uint8Array(8) })).toMatchObject({ init: null });
  for (const c of [
    { container: "mp4" as const, codec: "mp4v", init: null },
    { container: "mkv" as const, codec: "V_MPEG2", init: null },
    // H.264 or HEVC without a usable avcC/hvcC: no parameter sets to start from.
    { container: "mkv" as const, codec: "V_MPEG4/ISO/AVC", init: null },
    { container: "mkv" as const, codec: "V_MPEGH/ISO/HEVC", init: new Uint8Array(10) },
    { container: "mkv" as const, codec: "V_MPEG4/ISO/AVC", init: new Uint8Array([1, 100, 0, 40, 0xfe, 0xe0, 0]) },
  ])
    expect(track(c)).toBeNull();
  // H.264: an end-of-sequence NAL behind, length-prefixed with the stream's size (4 bytes; 2 here).
  const t = track({ container: "mkv", codec: "V_MPEG4/ISO/AVC", init: new Uint8Array([1, 100, 0, 40, 0xfd, 0xe0, 0]) });
  expect([...(t?.sample(new Uint8Array([0, 1, 0x65])) ?? [])]).toEqual([0, 1, 0x65, 0, 1, 0x0a]);
  // Bytes that are no length-prefixed sample (a broken or stale index) are refused, not fed to the decoder.
  expect(() => t?.sample(new Uint8Array([0, 9, 0x65, 1]))).toThrow(/past the sample/);
  expect(() => t?.sample(new Uint8Array([0]))).toThrow(/no NAL/);
});

/** An hvcC with the given NAL length size minus one and no arrays. */
function hvcC(lenMinusOne: number) {
  const c = new Uint8Array(23);
  c[0] = 1;
  c[21] = 0xfc | lenMinusOne;
  return c;
}

test("HEVC: CRA slices become BLA_N_LP, everything else stays as it was", () => {
  // Parameter set (VPS, type 32), a CRA slice (21) with layer id bit set, an SEI (39).
  const s = new Uint8Array([0, 0, 0, 2, 32 << 1, 1, 0, 0, 0, 3, (21 << 1) | 1, 1, 0xaa, 0, 0, 0, 2, 39 << 1, 1]);
  const out = blaFromCra(s, 4);
  expect(out[10]).toBe((18 << 1) | 1);
  expect([...out.subarray(0, 10)]).toEqual([...s.subarray(0, 10)]);
  expect([...out.subarray(11)]).toEqual([...s.subarray(11)]);
  expect(s[10]).toBe((21 << 1) | 1); // the read buffer is not changed
  // An IDR keyframe needs nothing: the same buffer comes back.
  const idr = new Uint8Array([0, 0, 0, 2, 19 << 1, 1]);
  expect(blaFromCra(idr, 4)).toBe(idr);
  expect(() => blaFromCra(new Uint8Array([0, 0, 0, 9, 1, 2]), 4)).toThrow();
});

/** A Reader over bytes in memory. */
const memReader = (b: Uint8Array): Reader => ({
  size: b.length,
  bytes: 0,
  read: async (off, n) => b.subarray(off, Math.min(b.length, off + n)),
});

test("MKV blocks: a BlockGroup without a reference is a keyframe; references, lacing and missing flags are refused", async () => {
  const ix: KeyIndex = {
    container: "mkv",
    codec: "V_VP9",
    init: null,
    width: 0,
    height: 0,
    track: 1,
    scale: 1_000_000,
    encoded: false,
    size: 0,
    keys: [],
  };
  const payload = new Uint8Array([9, 8, 7]);
  const cluster = (...kids: Uint8Array[]) => {
    const parts = [el(0xe7, 2000), ...kids];
    const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      body.set(p, o);
      o += p.length;
    }
    return el(CLUSTER, body);
  };
  const block = (track: number, flags: number) => new Uint8Array([0x80 | track, 0, 5, flags, ...payload]);
  const group = (...kids: Uint8Array[]) => el(0xa0, new Uint8Array(kids.flatMap((k) => [...k])));
  const read = (c: Uint8Array) => readSample(memReader(c), ix, { t: 2.005, at: 0 });
  // Found by walking the Cluster: another track's block first, then ours in a BlockGroup.
  expect([...(await read(cluster(el(0xa3, block(2, 0x80)), group(el(0xa1, block(1, 0))))))]).toEqual([...payload]);
  expect([...(await read(cluster(el(0xa3, block(1, 0x80)))))]).toEqual([...payload]);
  await expect(read(cluster(group(el(0xa1, block(1, 0)), el(0xfb, 1))))).rejects.toThrow(/reference/);
  // A frame of this track with a reference at another time comes first in the Cluster: passed, not refused.
  const earlier = new Uint8Array([0x81, 0, 0, 0, 1, 1]);
  expect([...(await read(cluster(group(el(0xa1, earlier), el(0xfb, 1)), el(0xa3, block(1, 0x80)))))]).toEqual([
    ...payload,
  ]);
  await expect(read(cluster(el(0xa3, block(1, 0))))).rejects.toThrow(/no keyframe/);
  await expect(read(cluster(el(0xa3, block(1, 0x80 | 0x02))))).rejects.toThrow(/laced/);
  // Another time than the Cues say: not this keyframe.
  await expect(readSample(memReader(cluster(el(0xa3, block(1, 0x80)))), ix, { t: 9, at: 0 })).rejects.toThrow();
  // Cues that point at no Cluster.
  await expect(readSample(memReader(new Uint8Array(64)), ix, { t: 2.005, at: 0 })).rejects.toThrow(/Cluster/);
});

const ff = (...args: string[]) => {
  const r = Bun.spawnSync([ffmpeg as string, "-hide_banner", "-v", "error", "-y", ...args]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString().slice(-800));
};
const files: Record<string, string> = {};
const f = (name: string) => (files[name] = join(dir, name));
/**
 * 130 s of numbered test picture (a frame counter in the corner) with moving grain, so the frames between keyframes
 * carry most of the bytes as in a film; keyframes every 2 s, B-frames.
 */
const PIC = [
  "-f",
  "lavfi",
  "-i",
  "testsrc=s=320x240:r=24,noise=alls=12:allf=t",
  "-f",
  "lavfi",
  "-i",
  "sine",
  "-t",
  "130",
];

beforeAll(() => {
  if (!ffmpeg || !ffprobe) return;
  ff(...PIC, "-c:v", "libx264", "-preset", "ultrafast", "-bf", "3", "-g", "48", "-c:a", "aac", f("h264.mkv"));
  ff("-i", f("h264.mkv"), "-c", "copy", f("h264.mp4"));
  // Open GOPs: H.264 keyframes that are recovery points, not IDR pictures.
  ff(
    ...PIC,
    ...["-c:v", "libx264", "-preset", "ultrafast", "-bf", "3", "-g", "48", "-x264-params", "open-gop=1:scenecut=0"],
    f("opengop.mkv"),
  );
  // HEVC 10-bit HDR10 with x265's open GOPs (CRA keyframes), in MKV and MP4.
  ff(
    ...PIC,
    ...["-pix_fmt", "yuv420p10le", "-c:v", "libx265", "-preset", "ultrafast", "-x265-params"],
    "log-level=error:keyint=60:open-gop=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc",
    f("hdr.mkv"),
  );
  ff("-i", f("hdr.mkv"), "-c", "copy", "-tag:v", "hvc1", f("hdr.mp4"));
  const plain = ["-f", "lavfi", "-i", "testsrc=s=320x240:r=24", "-t", "130"];
  ff(...plain, "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-g", "48", f("vp9.webm"));
  // No Cues (written to a pipe), and a codec keyread leaves to the full read.
  const pipe = Bun.spawnSync(
    // 4:2:0 (testsrc is RGB, so libx264 would pick 4:4:4): a GPU decoder takes it.
    [
      ffmpeg as string,
      "-v",
      "error",
      ...PIC,
      "-pix_fmt",
      "yuv420p",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-f",
      "matroska",
      "pipe:1",
    ],
    { stdout: "pipe" },
  );
  writeFileSync(f("nocues.mkv"), pipe.stdout);
  ff(...plain, "-c:v", "mpeg4", f("mpeg4.mkv"));
  // The picture starts 7 s after the sound, a new colour every 10 s of picture (red, green, blue, yellow, white).
  const colours = ["red", "green", "blue", "yellow", "white"].flatMap((c) => [
    "-f",
    "lavfi",
    "-i",
    `color=${c}:s=64x48:r=24:d=10`,
  ]);
  ff(
    ...colours,
    ...[
      "-f",
      "lavfi",
      "-i",
      "sine=d=57",
      "-filter_complex",
      "concat=n=5,setpts=PTS+7/TB[v]",
      "-map",
      "[v]",
      "-map",
      "5:a",
    ],
    ...["-c:v", "libx264", "-preset", "ultrafast", "-g", "24", "-c:a", "aac", f("late.mkv")],
  );
  // HDR tagged only by its transfer (HEVC PQ, primaries and matrix unset), and VP9 HDR10, whose transfer only the
  // container carries.
  const short = ["-f", "lavfi", "-i", "testsrc=s=320x240:r=24", "-t", "30", "-pix_fmt", "yuv420p10le"];
  const hdr10 = "setparams=color_trc=smpte2084:color_primaries=bt2020:colorspace=bt2020nc";
  ff(
    ...short,
    "-c:v",
    "libx265",
    "-preset",
    "ultrafast",
    "-x265-params",
    "log-level=error:transfer=smpte2084",
    f("pqonly.mkv"),
  );
  ff(
    ...short,
    ...["-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-g", "48"],
    ...["-vf", hdr10, f("vp9hdr.webm")],
  );
  // Cues pointing a few bytes off their Cluster: the index lies, the whole-file read must take over.
  const bad = new Uint8Array(readFileSync(files["h264.mkv"] as string));
  writeFileSync(f("badcues.mkv"), shiftCues(bad));
}, 180_000);

/** Every CueClusterPosition one byte further: no Cue points at a Cluster any more. */
function shiftCues(b: Uint8Array): Uint8Array {
  let at = -1;
  for (let i = b.length - 4; i > 0 && at < 0; i--)
    if (b[i] === 0x1c && b[i + 1] === 0x53 && b[i + 2] === 0xbb && b[i + 3] === 0x6b) at = i;
  const cues = header(b, at);
  if (!cues || cues.size === null) throw new Error("no Cues");
  for (const p of children(b, cues.data, cues.data + cues.size))
    for (const t of children(b, p.data, p.data + p.size))
      if (t.id === 0xb7)
        for (const c of children(b, t.data, t.data + t.size))
          if (c.id === 0xf1) b[c.data + c.size - 1] = ((b[c.data + c.size - 1] ?? 0) + 1) & 0xff;
  return b;
}

const md5 = (b: Uint8Array) => new Bun.CryptoHasher("md5").update(b).digest("hex");

for (const name of ["h264.mkv", "h264.mp4", "hdr.mkv", "hdr.mp4", "vp9.webm"])
  test.skipIf(!ffmpeg || !ffprobe)(`${name}: each keyframe's bytes are exactly the demuxer's packet`, async () => {
    const input = files[name] as string;
    const csv = Bun.spawnSync([
      ffprobe as string,
      ...["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=flags,data_hash"],
      ...["-show_data_hash", "MD5", "-of", "csv=p=0", input],
    ]).stdout.toString();
    const want = csv
      .split("\n")
      .filter((l) => l.startsWith("K"))
      .map((l) => l.split("MD5:")[1]);
    const r = await openReader(input);
    try {
      const ix = (await keyIndex(r)) as KeyIndex;
      expect(ix.keys.length).toBe(want.length);
      for (const [i, k] of ix.keys.entries()) expect(md5(await readSample(r, ix, k))).toBe(want[i] as string);
      // Without CueRelativePosition the block is found by walking its Cluster.
      if (ix.container === "mkv")
        for (const [i, k] of ix.keys.entries())
          expect(md5(await readSample(r, ix, { ...k, rel: undefined }))).toBe(want[i] as string);
    } finally {
      await r.close();
    }
  });

/** The address of the newest range server: what the worker puts in front of a source's `url`. */
let base = "";

/**
 * A range server over one file; `sent` counts the bytes of closed ranges (`bytes=a-b`), which only keyread's own
 * reads ask for (ffmpeg and ffprobe ask for open ones). `stall` holds the matching requests forever.
 */
function serve(path: string, stall?: (from: number, to: number | null) => boolean, grows = false) {
  let sent = 0;
  let probes = 0;
  const size = statSync(path).size;
  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    fetch(req) {
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.get("range") ?? "");
      const from = Number(m?.[1] ?? 0);
      const to = m?.[2] ? Math.min(Number(m[2]), size - 1) : null;
      if (stall?.(from, to)) return new Promise<Response>(() => {});
      // `grows`: after the first size probe (the index's reader), the file says it is longer.
      if (from === 0 && to === 0) probes++;
      const total = grows && probes > 1 ? size + 1000 : size;
      const end = to ?? size - 1;
      const body = Bun.file(path)
        .slice(from, end + 1)
        .stream()
        .pipeThrough(
          new TransformStream({
            transform(c, ctl) {
              if (to !== null) sent += c.length;
              ctl.enqueue(c);
            },
          }),
        );
      return new Response(body, { status: 206, headers: { "content-range": `bytes ${from}-${end}/${total}` } });
    },
  });
  base = `http://127.0.0.1:${server.port}`;
  return { url: `${base}/s/f`, sent: () => sent, stop: () => server.stop(true) };
}

const spec = (input: string) =>
  TrickplaySpec.parse({
    kind: "trickplay",
    source: input.startsWith("http") ? { path: "/not/here", url: new URL(input).pathname } : { path: input },
    // Small sheets, so 13 ticks fill several.
    cols: 3,
    rows: 2,
  });
const env = () => ({
  server: base,
  backend: "cpu" as const,
  ffmpeg: ffmpeg as string,
  ffprobe: ffprobe as string,
  scratch: dir,
  threads: 2,
});
function attempt(input: string, signal = new AbortController().signal) {
  const out = join(dir, `out-${Math.random()}`);
  mkdirSync(out);
  const att: Attempt = {
    job: { jobId: "jb_t", attempt: 1, kind: "trickplay", spec: spec(input), leaseMs: 60_000 },
    signal,
    dir: out,
    publish: async () => {},
    attach: () => {},
    takeRestart: () => undefined,
  };
  return att;
}
const sheets = (d: string) =>
  readdirSync(d)
    .filter((n) => /^sprite_\d{5}\.jpg$/.test(n))
    .sort()
    .map((n) => md5(readFileSync(join(d, n))));

/** The sheets as the whole-file read makes them (today's argv on the same input). */
async function fullRead(input: string) {
  const out = join(dir, `full-${Math.random()}`);
  mkdirSync(out);
  const facts = await videoFacts(env(), input);
  const r = await runTool(
    trickplayArgv(spec(input), { ffmpeg: ffmpeg as string, input, outDir: out, threads: 2 }, facts.seconds, facts.tone),
  );
  expect(r.exitCode).toBe(0);
  return sheets(out);
}

for (const name of ["h264.mkv", "h264.mp4", "opengop.mkv", "hdr.mkv", "hdr.mp4"])
  test.skipIf(!ffmpeg || !ffprobe)(
    `${name}: the job reads only the keyframes and makes the very sheets of the whole-file read`,
    async () => {
      const path = files[name] as string;
      const s = serve(path);
      try {
        const att = attempt(s.url);
        const o = await runJob(env(), att);
        expect(o).toMatchObject({
          ok: true,
          result: { intervalMs: 10_000, width: 320, height: 240, cols: 3, rows: 2, frames: 13, sprites: 3 },
        });
        const argv = o.capture?.argv ?? [];
        expect(argv).toContain("pipe:0");
        // HDR10 is tone-mapped; SDR is not.
        expect(argv.join(" ").includes("tonemap")).toBe(name.startsWith("hdr"));
        const read = s.sent();
        console.log(`${name}: ${read} of ${statSync(path).size} bytes`);
        // The index and 13 keyframes of about 65 (x265 squeezes the grain between keyframes harder than x264).
        expect(read).toBeLessThan(statSync(path).size * (name.startsWith("hdr") ? 0.35 : 0.1));
        expect(sheets(att.dir)).toEqual(await fullRead(s.url));
        // The attempt's log line: this path, its ticks and keyframes, and the bytes it read (index and keyframes; the
        // two 1-byte size probes aside).
        expect(att.facts).toMatchObject({ path: "keyread", ticks: 13, keyframes: 13, bytes: read - 2 });
      } finally {
        s.stop();
      }
    },
    60_000,
  );

for (const name of ["nocues.mkv", "mpeg4.mkv", "badcues.mkv"])
  test.skipIf(!ffmpeg || !ffprobe)(
    `${name}: no usable index (or one that lies), so the whole file, with the same result`,
    async () => {
      const path = files[name] as string;
      const att = attempt(path);
      const o = await runJob(env(), att);
      expect(o).toMatchObject({ ok: true, result: { frames: 13, sprites: 3 } });
      expect(o.capture?.argv).toContain("nokey");
      expect(sheets(att.dir)).toEqual(await fullRead(path));
      expect(att.facts).toMatchObject({ path: "full", ticks: 13, bytes: statSync(path).size });
      expect(att.facts?.fallback).toBe(
        ({ "nocues.mkv": "no-index", "mpeg4.mkv": "codec" } as Record<string, string>)[name] ?? "read-failed",
      );
    },
    60_000,
  );

/**
 * An ffmpeg whose GPU decode fails the way a driver does (exit 1 before reading a byte; keyread's pipe then breaks
 * mid-write) and that runs everything else; every argv goes to `log`.
 */
function gpuFails() {
  const p = join(dir, `ffmpeg-gpu-fails-${Math.random()}`);
  const log = `${p}.log`;
  writeFileSync(
    p,
    `#!/bin/sh\necho "$*" >> "${log}"\ncase "$*" in *-hwaccel*) echo "Device creation failed: -22." >&2; exit 1;; esac\nexec "${ffmpeg}" "$@"\n`,
  );
  chmodSync(p, 0o755);
  return {
    ffmpeg: p,
    runs: () =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .filter((l) => /sprite_/.test(l)),
  };
}

// HDR10 HEVC with CRA keyframes through the pipe; 4:2:0 H.264 without an index through the whole-file read.
for (const name of ["hdr.mkv", "nocues.mkv"])
  test.skipIf(!ffmpeg || !ffprobe)(
    `${name}: a GPU decode that fails is run once more on the CPU, in the same attempt, with the same sheets`,
    async () => {
      const path = files[name] as string;
      const ff = gpuFails();
      const att = attempt(path);
      const o = await runJob({ ...env(), backend: "vaapi", ffmpeg: ff.ffmpeg, device: "/dev/dri/renderD129" }, att);
      expect(o).toMatchObject({ ok: true, result: { frames: 13, sprites: 3 } });
      expect(sheets(att.dir)).toEqual(await fullRead(path));
      const runs = ff.runs();
      // One GPU try, then the CPU; the rest of the attempt (none here) would stay on the CPU.
      expect(runs.length).toBe(2);
      expect(runs[0]).toContain("-hwaccel vaapi -hwaccel_device /dev/dri/renderD129");
      expect(runs[1]).not.toContain("-hwaccel");
      expect(att.facts).toMatchObject({
        path: name === "hdr.mkv" ? "keyread" : "full",
        decodeOn: "cpu",
        gpuFailed: "Device creation failed: -22.",
      });
      // The tuner's sample counts both runs' reads.
      if (name === "nocues.mkv") expect(att.facts?.bytes).toBe(2 * statSync(path).size);
    },
    60_000,
  );

test.skipIf(!ffmpeg || !ffprobe)(
  "a codec the GPU cannot decode never tries it; a worker without a GPU logs nothing new",
  async () => {
    const ff = gpuFails();
    const att = attempt(files["mpeg4.mkv"] as string);
    expect(await runJob({ ...env(), backend: "vaapi", ffmpeg: ff.ffmpeg }, att)).toMatchObject({ ok: true });
    expect(ff.runs().some((r) => r.includes("-hwaccel"))).toBe(false);
    expect(att.facts).toMatchObject({ decodeOn: "cpu" });
    expect(att.facts?.gpuFailed).toBeUndefined();
    const yuv444 = attempt(files["h264.mkv"] as string);
    expect(await runJob({ ...env(), backend: "nvenc", ffmpeg: ff.ffmpeg }, yuv444)).toMatchObject({ ok: true });
    expect(ff.runs().some((r) => r.includes("-hwaccel"))).toBe(false);
    expect(yuv444.facts).toMatchObject({ path: "keyread", decodeOn: "cpu" });
    const cpu = attempt(files["h264.mkv"] as string);
    await runJob(env(), cpu);
    expect(cpu.facts?.decodeOn).toBeUndefined();
  },
  60_000,
);

for (const name of ["pqonly.mkv", "vp9hdr.webm"])
  test.skipIf(!ffmpeg || !ffprobe)(
    `${name}: HDR with half its colour tags is still tone-mapped, from the keyframes alone`,
    async () => {
      const o = await runJob(env(), attempt(files[name] as string));
      expect(o).toMatchObject({ ok: true, result: { frames: 3 } });
      expect(o.capture?.argv).toContain("pipe:0");
      expect(o.capture?.argv.join(" ")).toContain("tonemap");
    },
    60_000,
  );

test.skipIf(!ffmpeg)("pqonly.mkv: the live software chain tone-maps it too", () => {
  const vf = cpuChain(160, 120, { tone: "pq" }).join(",");
  ff("-i", files["pqonly.mkv"] as string, "-t", "2", "-vf", vf, "-f", "null", "-");
});

test.skipIf(!ffmpeg || !ffprobe)(
  "a picture that starts after the sound: tick n still shows the moment n·interval into the file, both ways",
  async () => {
    const input = files["late.mkv"] as string;
    const one = { ...spec(input), width: 64, cols: 1, rows: 1 };
    // The average colour of each one-tile sheet, as the nearest of the five.
    const colours = async (d: string) => {
      const out: string[] = [];
      for (const n of readdirSync(d)
        .filter((x) => /^sprite_\d{5}\.jpg$/.test(x))
        .sort()) {
        const px = Bun.spawnSync([
          ffmpeg as string,
          "-v",
          "error",
          "-i",
          join(d, n),
          "-vf",
          "scale=1:1,format=rgb24",
          "-f",
          "rawvideo",
          "-",
        ]).stdout;
        const [r = 0, g = 0, b = 0] = px;
        out.push(r > 200 && g > 200 ? (b > 200 ? "white" : "yellow") : r > 200 ? "red" : g > 100 ? "green" : "blue");
      }
      return out;
    };
    // 0 s and 10 s are before or in the first 10 s of picture (red), 20 s is 13 s into it (green), and so on.
    const want = ["red", "red", "green", "blue", "yellow", "white"];
    const att = {
      ...attempt(input),
      job: { jobId: "jb_t", attempt: 1, kind: "trickplay" as const, spec: one, leaseMs: 60_000 },
    };
    const o = await runJob(env(), att);
    expect(o.capture?.argv).toContain("pipe:0");
    expect(await colours(att.dir)).toEqual(want);
    const full = join(dir, `full-late`);
    mkdirSync(full);
    const facts = await videoFacts(env(), input);
    await runTool(
      trickplayArgv(one, { ffmpeg: ffmpeg as string, input, outDir: full, threads: 2 }, facts.seconds, facts.tone),
    );
    expect(await colours(full)).toEqual(want);
  },
  60_000,
);

test.skipIf(!ffmpeg || !ffprobe)(
  "a file whose size changed since it was indexed is read whole: the index points at other bytes now",
  async () => {
    const s = serve(files["h264.mkv"] as string, undefined, true);
    try {
      const o = await runJob(env(), attempt(s.url));
      expect(o).toMatchObject({ ok: true, result: { frames: 13 } });
      expect(o.capture?.argv).toContain("nokey");
    } finally {
      s.stop();
    }
  },
  60_000,
);

test.skipIf(!process.env.CATODI_LOCAL_CHECK)(
  "a server that never answers the size probe fails the open in time [local]",
  async () => {
    const server = Bun.serve({ port: 0, idleTimeout: 0, fetch: () => new Promise<Response>(() => {}) });
    try {
      const t0 = Date.now();
      await expect(openReader(`http://127.0.0.1:${server.port}/f`, undefined, 300)).rejects.toThrow();
      expect(Date.now() - t0).toBeLessThan(3000);
    } finally {
      server.stop(true);
    }
  },
);

test.skipIf(!process.env.CATODI_LOCAL_CHECK || !ffmpeg || !ffprobe)(
  "a cancelled job stops at once, even while a keyframe's range hangs [local]",
  async () => {
    const path = files["h264.mkv"] as string;
    const size = statSync(path).size;
    // The header, the index (Cues at the end) and the probes answer; the keyframes' ranges in between never do.
    const s = serve(path, (from, to) => to !== null && from > 100_000 && from < size * 0.9);
    try {
      const ac = new AbortController();
      const att = attempt(s.url, ac.signal);
      const t0 = Date.now();
      setTimeout(() => ac.abort(), 1500);
      const o = await runJob({ ...env(), graceMs: 200 }, att);
      expect(o).toMatchObject({ ok: false, aborted: true });
      expect(Date.now() - t0).toBeLessThan(6000);
    } finally {
      s.stop();
    }
  },
  30_000,
);

// Open-GOP H.264 (h264.ts): keyframes that are non-IDR I pictures. Short clips over the GOP settings that broke the
// keyframe-only decode (x264 -g 50 -bf 3 gave 3 of 10, reversed), CAVLC (ultrafast) and CABAC (veryfast), MBAFF
// interlacing with several slices per picture, in MKV and MP4.
const OPEN: Record<string, string[]> = {};
for (const g of [24, 48, 50, 250])
  for (const bf of [0, 3])
    for (const preset of ["ultrafast", "veryfast"])
      OPEN[`og-${g}-${bf}-${preset}`] = ["-preset", preset, "-bf", String(bf), "-g", String(g)];
OPEN["og-interlaced"] = ["-preset", "veryfast", "-bf", "3", "-g", "50", "-flags", "+ildct+ilme"];
const OPEN_X264: Record<string, string> = { "og-interlaced": ":tff=1:slices=4" };
const openGop = (name: string) => [
  ...["-f", "lavfi", "-i", "testsrc=s=160x120:r=25,noise=alls=12:allf=t", "-t", "62", "-c:v", "libx264"],
  ...(OPEN[name] ?? []),
  ...["-x264-params", `open-gop=1:scenecut=0${OPEN_X264[name] ?? ""}`],
];
beforeAll(() => {
  if (!ffmpeg) return;
  for (const name of Object.keys(OPEN)) {
    ff(...openGop(name), f(`${name}.mkv`));
    ff("-i", files[`${name}.mkv`] as string, "-c", "copy", f(`${name}.mp4`));
  }
  // No Cues: the whole-file read, which has to notice the open GOPs itself.
  const pipe = Bun.spawnSync([ffmpeg, "-v", "error", ...openGop("og-50-3-veryfast"), "-f", "matroska", "pipe:1"], {
    stdout: "pipe",
  });
  writeFileSync(f("og-nocues.mkv"), pipe.stdout);
}, 180_000);

/** The sheets of a whole-file read; `keys`: every frame decoded, then the keyframes picked as the full read picks. */
async function wholeRead(input: string, how: "nokey" | "every" | "keys") {
  const out = join(dir, `ref-${Math.random()}`);
  mkdirSync(out);
  const facts = await videoFacts(env(), input);
  const io = { ffmpeg: ffmpeg as string, input, outDir: out, threads: 2 };
  const argv = trickplayArgv(spec(input), io, facts.seconds, "none", how !== "nokey");
  const vf = argv.indexOf("-vf") + 1;
  if (how === "keys") argv[vf] = `select=key,${argv[vf]}`;
  expect((await runTool(argv)).exitCode).toBe(0);
  return sheets(out);
}

test.skipIf(!ffmpeg || !ffprobe)(
  "open GOP: -skip_frame nokey alone gets the ticks wrong (what the rewrite fixes)",
  async () => {
    const path = files["og-50-3-ultrafast.mkv"] as string;
    expect(await wholeRead(path, "nokey")).not.toEqual(await wholeRead(path, "keys"));
  },
  60_000,
);

test.skipIf(!ffmpeg || !ffprobe)(
  "open GOP without an index: the whole-file read sees it and decodes every frame",
  async () => {
    const path = files["og-nocues.mkv"] as string;
    const att = attempt(path);
    const o = await runJob(env(), att);
    expect(o).toMatchObject({ ok: true, result: { frames: 6 } });
    expect(o.capture?.argv).not.toContain("nokey");
    expect(o.capture?.argv).not.toContain("pipe:0");
    expect(att.facts).toMatchObject({ path: "full", fallback: "no-index", decode: "every" });
    expect(sheets(att.dir)).toEqual(await wholeRead(path, "every"));
    // A closed-GOP file without an index keeps the cheap read.
    const closed = await runJob(env(), attempt(files["nocues.mkv"] as string));
    expect(closed.capture?.argv).toContain("nokey");
  },
  60_000,
);

for (const name of Object.keys(OPEN))
  for (const ext of ["mkv", "mp4"])
    test.skipIf(!ffmpeg || !ffprobe)(
      `open GOP ${name}.${ext}: every tick shows its own keyframe, as a full decode of the same frames`,
      async () => {
        const path = files[`${name}.${ext}`] as string;
        const att = attempt(path);
        const o = await runJob(env(), att);
        expect(o).toMatchObject({ ok: true, result: { frames: 6, sprites: 1 } });
        expect(o.capture?.argv).toContain("pipe:0");
        expect(att.facts).toMatchObject({ path: "keyread", keyframes: 6 });
        expect(sheets(att.dir)).toEqual(await wholeRead(path, "keys"));
      },
      60_000,
    );

test.skipIf(!ffmpeg || !ffprobe)(
  "an open-GOP keyframe that cannot become an IDR picture: the whole file, every frame decoded",
  async () => {
    // The open keyframes' slices marked no reference picture (nal_ref_idc 0): no IDR can say that.
    const path = files["og-50-3-ultrafast.mp4"] as string;
    const b = new Uint8Array(readFileSync(path));
    const r = await openReader(path);
    const ix = (await keyIndex(r)) as KeyIndex;
    for (const k of ix.keys.slice(1)) {
      const s = await readSample(r, ix, k);
      const at = nals(s, 4).find((p) => ((s[p] ?? 0) & 0x1f) === 1) as number;
      b[k.at + at] = (b[k.at + at] ?? 0) & 0x9f;
    }
    await r.close();
    writeFileSync(f("og-noref.mp4"), b);
    const att = attempt(files["og-noref.mp4"] as string);
    const o = await runJob(env(), att);
    expect(o).toMatchObject({ ok: true, result: { frames: 6 } });
    expect(o.capture?.argv).not.toContain("pipe:0");
    expect(o.capture?.argv).not.toContain("nokey");
    expect(att.facts).toMatchObject({ path: "full", fallback: "open-gop", decode: "every" });
  },
  60_000,
);

// Gaps over 12 s in the index (staging, 28 Nov: 6 % of the sprite jobs read the whole file for it). Real long GOPs
// (MKV and MP4), and Cues that list only every eighth keyframe (ffmpeg starts a Cluster at every keyframe; one in
// the middle of a Cluster is the in-memory test below).
beforeAll(() => {
  if (!ffmpeg) return;
  const long = ["-c:v", "libx264", "-preset", "ultrafast", "-bf", "3", "-g", "360", "-x264-params", "scenecut=0"];
  ff(...PIC, ...long, "-c:a", "aac", f("long.mkv"));
  ff("-i", files["long.mkv"] as string, "-c", "copy", f("long.mp4"));
  writeFileSync(f("sparse.mkv"), thinCues(new Uint8Array(readFileSync(files["h264.mkv"] as string)), 8));
}, 180_000);

/** Only every `keep`-th CuePoint stays; the others become Void elements of the same size, so no offset moves. */
function thinCues(b: Uint8Array, keep: number): Uint8Array {
  let at = -1;
  for (let i = b.length - 4; i > 0 && at < 0; i--)
    if (b[i] === 0x1c && b[i + 1] === 0x53 && b[i + 2] === 0xbb && b[i + 3] === 0x6b) at = i;
  const cues = header(b, at);
  if (!cues || cues.size === null) throw new Error("no Cues");
  let n = 0;
  for (const p of children(b, cues.data, cues.data + cues.size)) {
    if (p.id !== 0xbb || n++ % keep === 0) continue;
    const from = p.data - 2; // CuePoint ID 0xBB and a one-byte size (ffmpeg writes them so)
    const total = p.data + p.size - from;
    if (b[from] !== 0xbb || total - 2 > 126) throw new Error("unexpected CuePoint layout");
    b[from] = 0xec;
    b[from + 1] = 0x80 | (total - 2);
  }
  return b;
}

test("a keyframe without a cue: the last Cluster at or before it, past CRC-32s and other elements, then its block", async () => {
  const ix: KeyIndex = {
    container: "mkv",
    codec: "V_VP9",
    init: null,
    width: 0,
    height: 0,
    track: 1,
    scale: 1_000_000,
    encoded: false,
    size: 0,
    keys: [{ t: 0, at: 0 }],
  };
  const join = (...p: Uint8Array[]) => new Uint8Array(p.flatMap((x) => [...x]));
  const block = (rel: number, flags: number, v: number) => el(0xa3, new Uint8Array([0x81, 0, rel, flags, v]));
  const crc = el(0xbf, new Uint8Array(4));
  // Clusters at 0 s, 10 s (a CRC-32 first) and 20 s; a Void between; the keyframe at 10.2 s is the Cluster's third block.
  const c0 = el(CLUSTER, join(el(0xe7, 0), block(0, 0x80, 1)));
  const c1 = el(CLUSTER, join(crc, el(0xe7, 10_000), block(0, 0, 2), block(100, 0, 3), block(200, 0x80, 4)));
  const c2 = el(CLUSTER, join(el(0xe7, 20_000), block(0, 0x80, 5)));
  const gap = el(0xec, new Uint8Array(3));
  const file = join(c0, gap, c1, c2);
  const r = memReader(file);
  const k = await keyAt(r, ix, 10.2);
  expect(k).toEqual({ t: 10.2, at: c0.length + gap.length });
  expect([...(await readSample(r, ix, k))]).toEqual([4]);
  expect((await keyAt(r, ix, 25)).at).toBe(file.length - c2.length);
  // On from the previous keyframe's Cluster; a time with its own cue is that cue.
  expect((await keyAt(r, ix, 25, k.at)).at).toBe(file.length - c2.length);
  expect(await keyAt(r, ix, 0)).toBe(ix.keys[0] as Key);
  // A block the Cluster does not hold at that time: refused, so the job reads the whole file.
  await expect(readSample(r, ix, await keyAt(r, ix, 10.1))).rejects.toThrow();
});

/** The packet scan's list, as the server hands it on (`KeyframesResult.timesMs`). */
const scanMs = (input: string) =>
  parseKeyframes(Bun.spawnSync(keyframesArgv(ffprobe as string, input)).stdout.toString());

function gapAttempt(input: string, keyframesMs?: number[]) {
  const att = attempt(input);
  att.job = { ...att.job, spec: { ...spec(input), ...(keyframesMs ? { keyframesMs } : {}) } };
  return att;
}

test.skipIf(!ffmpeg || !ffprobe)(
  "the generated files have the gaps they are meant to have",
  async () => {
    for (const [name, sparse] of [
      ["long.mkv", false],
      ["long.mp4", false],
      ["sparse.mkv", true],
    ] as const) {
      const path = files[name] as string;
      const r = await openReader(path);
      const ix = (await keyIndex(r)) as KeyIndex;
      await r.close();
      const all = scanMs(path);
      const gaps = ix.keys.slice(1).map((k, i) => k.t - (ix.keys[i]?.t ?? 0));
      expect(Math.max(...gaps)).toBeGreaterThan(12);
      expect(ix.keys.length < all.length).toBe(sparse);
    }
  },
  60_000,
);

for (const name of ["long.mkv", "sparse.mkv"])
  test.skipIf(!ffmpeg || !ffprobe)(
    `${name}: Cues with gaps and the scan's list: only the keyframes, the very sheets of the whole-file read`,
    async () => {
      const path = files[name] as string;
      const s = serve(path);
      try {
        const att = gapAttempt(s.url, scanMs(path));
        const o = await runJob(env(), att);
        expect(o).toMatchObject({ ok: true, result: { frames: 13, sprites: 3 } });
        expect(o.capture?.argv).toContain("pipe:0");
        const read = s.sent();
        const size = statSync(path).size;
        console.log(`${name}: ${read} of ${size} bytes (the whole-file read: ${size})`);
        expect(read).toBeLessThan(size * (name === "long.mkv" ? 0.25 : 0.12));
        expect(sheets(att.dir)).toEqual(await fullRead(s.url));
        expect(att.facts).toMatchObject({
          path: "keyread",
          gap: true,
          keys: "scan",
          keyframes: name === "long.mkv" ? 9 : 13,
          bytes: read - 2,
        });
      } finally {
        s.stop();
      }
    },
    60_000,
  );

test.skipIf(!ffmpeg || !ffprobe)(
  "long.mp4: the sample tables list every sync sample, so a gap is a long GOP and keyread goes on without a list",
  async () => {
    const path = files["long.mp4"] as string;
    const s = serve(path);
    try {
      const att = gapAttempt(s.url);
      const o = await runJob(env(), att);
      expect(o).toMatchObject({ ok: true, result: { frames: 13, sprites: 3 } });
      const read = s.sent();
      console.log(`long.mp4: ${read} of ${statSync(path).size} bytes`);
      expect(read).toBeLessThan(statSync(path).size * 0.25);
      expect(sheets(att.dir)).toEqual(await fullRead(s.url));
      expect(att.facts).toMatchObject({ path: "keyread", gap: true, keyframes: 9 });
    } finally {
      s.stop();
    }
  },
  60_000,
);

test.skipIf(!ffmpeg || !ffprobe)(
  "Cues with gaps and no list yet: the job waits for the keyframes scan instead of reading the whole file",
  async () => {
    const path = files["sparse.mkv"] as string;
    const s = serve(path);
    try {
      const att = gapAttempt(s.url);
      const o = await runJob(env(), att);
      expect(o).toMatchObject({ ok: false, code: "trickplay.needs-keyframes", retryable: false });
      expect(att.facts).toMatchObject({ path: "wait", fallback: "gap", gap: true });
      // The index only.
      expect(s.sent()).toBeLessThan(64 * 1024 * 4);
    } finally {
      s.stop();
    }
  },
  60_000,
);

test.skipIf(!ffmpeg || !ffprobe)(
  "a list the Clusters do not hold (another file's): the whole file, never wrong sheets",
  async () => {
    const path = files["sparse.mkv"] as string;
    const att = gapAttempt(
      path,
      scanMs(files["long.mkv"] as string).map((t) => t + 700),
    );
    const o = await runJob(env(), att);
    expect(o).toMatchObject({ ok: true, result: { frames: 13 } });
    expect(att.facts).toMatchObject({ path: "full", fallback: "read-failed" });
    expect(sheets(att.dir)).toEqual(await fullRead(path));
  },
  60_000,
);

test.skipIf(!ffmpeg || !ffprobe)(
  "the keyframes scan failed for good: Cues with gaps are read whole, as before, instead of waiting again",
  async () => {
    const path = files["sparse.mkv"] as string;
    const att = gapAttempt(path);
    att.job = { ...att.job, spec: { ...spec(path), fullRead: true } };
    const o = await runJob(env(), att);
    expect(o).toMatchObject({ ok: true, result: { frames: 13, sprites: 3 } });
    expect(att.facts).toMatchObject({ path: "full", fallback: "gap", bytes: statSync(path).size });
    expect(sheets(att.dir)).toEqual(await fullRead(path));
  },
  60_000,
);

for (const [name, from] of [
  ["long.mp4", "index"],
  ["long.mkv", "scan"],
] as const)
  test.skipIf(!ffmpeg || !ffprobe)(
    `the keyframes job on ${name}: ${from === "index" ? "MP4 gaps are long GOPs, so the index" : "Cues with gaps need the scan"}`,
    async () => {
      const path = files[name] as string;
      const att = attempt(path);
      att.job = {
        jobId: "jb_k",
        attempt: 1,
        kind: "keyframes",
        spec: { kind: "keyframes", source: { path } },
        leaseMs: 60_000,
      };
      const o = await runJob(env(), att);
      expect(att.facts).toMatchObject({ source: from });
      if (from === "index") expect(o).toMatchObject({ ok: true, result: { timesMs: scanMs(path) } });
      else expect(o).toMatchObject({ ok: true, result: { needsScan: true } });
    },
    60_000,
  );
