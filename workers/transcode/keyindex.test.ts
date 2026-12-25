// The container index gives the same keyframe list as the packet scan on generated files, reads a small part of
// them, and says null where it cannot (no Cues, fragmented MP4, not a container it knows).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type KeyframesSpec, PrepareSpec, TranscodeSpec } from "@catodi/transcode";
import { type Attempt, copiesDraftHevc, runJob } from "./jobs.ts";
import { draftHevc, indexTimes, openReader } from "./keyindex.ts";
import { keyframesArgv, parseKeyframes, trustIndex } from "./probe.ts";

const ffmpeg = Bun.which("ffmpeg");
const ffprobe = Bun.which("ffprobe");
const dir = mkdtempSync(join(tmpdir(), "catodi-keyindex-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ff = (...args: string[]) => {
  const r = Bun.spawnSync([ffmpeg as string, "-hide_banner", "-v", "error", "-y", ...args]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString().slice(-800));
};
/** 60 s of 24 fps test picture with B-frames and irregular keyframes (2 to 9 s apart), plus sound. */
const SRC = [
  ...["-f", "lavfi", "-i", "testsrc2=s=320x240:r=24", "-f", "lavfi", "-i", "sine", "-t", "60"],
  ...["-c:v", "libx264", "-preset", "ultrafast", "-bf", "3", "-g", "1000", "-sc_threshold", "0"],
  ...["-force_key_frames", "0,2,4.5,9,13.3,20,22,27.7,35,40,41,49,55", "-c:a", "aac"],
];
const files: Record<string, string> = {};

beforeAll(() => {
  if (!ffmpeg || !ffprobe) return;
  const f = (name: string) => (files[name] = join(dir, name));
  // One encode, the other containers remuxed from it (five encodes outlasted the 120 s on four busy cores, 28 Nov).
  ff(...SRC, f("bframes.mp4"));
  const copy = ["-i", f("bframes.mp4"), "-map", "0", "-c", "copy"];
  ff(...copy, f("cues.mkv"));
  // Written to a pipe the muxer cannot seek back, so the file has no Cues.
  const pipe = Bun.spawnSync([ffmpeg as string, "-hide_banner", "-v", "error", ...copy, "-f", "matroska", "pipe:1"], {
    stdout: "pipe",
  });
  writeFileSync(f("nocues.mkv"), pipe.stdout);
  ff(...copy, "-movflags", "+faststart", f("faststart.mp4"));
  ff(...copy, "-movflags", "frag_keyframe+empty_moov", f("frag.mp4"));
  // A cut that starts inside a GOP: the edit list starts the track after its first keyframe.
  ff("-ss", "10.5", "-i", f("bframes.mp4"), "-c", "copy", f("edit.mp4"));
  // A delayed video track: an empty edit before the real one.
  ff("-itsoffset", "1.5", "-i", f("bframes.mp4"), "-c", "copy", f("delay.mp4"));
  ff(
    ...SRC.slice(0, 12),
    "-c:v",
    "libx265",
    "-preset",
    "ultrafast",
    "-x265-params",
    "log-level=error:keyint=48",
    f("hevc.mkv"),
  );
  ff(...SRC.slice(0, 12), "-c:v", "libvpx-vp9", "-deadline", "realtime", "-g", "60", f("vp9.webm"));
  writeFileSync(f("junk.ts"), new Uint8Array(4096).fill(0x47));
}, 120_000);

const scan = (input: string) =>
  parseKeyframes(Bun.spawnSync(keyframesArgv(ffprobe as string, input)).stdout.toString());
const startOf = (input: string) =>
  Number.parseFloat(
    Bun.spawnSync([ffprobe as string, "-v", "error", "-show_entries", "format=start_time", "-of", "csv=p=0", input])
      .stdout.toString()
      .trim(),
  ) || 0;
async function fromIndex(input: string, st = startOf(input)) {
  const r = await openReader(input);
  try {
    const t = await indexTimes(r);
    const ms = t?.map((s) => Math.max(0, Math.round((s - st) * 1000)));
    return { ms: ms ? [...new Set(ms)] : null, bytes: r.bytes };
  } finally {
    await r.close();
  }
}

for (const name of ["cues.mkv", "bframes.mp4", "faststart.mp4", "edit.mp4", "delay.mp4", "hevc.mkv", "vp9.webm"])
  test.skipIf(!ffmpeg || !ffprobe)(`${name}: the index lists exactly the packet scan's keyframes`, async () => {
    const want = scan(files[name] as string);
    expect(want.length).toBeGreaterThan(3);
    const got = await fromIndex(files[name] as string);
    expect(got.ms).toEqual(want);
    console.log(`${name}: ${got.bytes} of ${statSync(files[name] as string).size} bytes`);
    // A small part of the file: the index and the element headers, not the clusters or mdat.
    expect(got.bytes).toBeLessThan(Math.max(300_000, statSync(files[name] as string).size / 4));
  });

for (const name of ["nocues.mkv", "frag.mp4", "junk.ts"])
  test.skipIf(!ffmpeg || !ffprobe)(`${name}: no usable index, so null (the packet scan takes over)`, async () => {
    expect((await fromIndex(files[name] as string)).ms).toBeNull();
  });

test.skipIf(!ffmpeg || !ffprobe)("over HTTP the index comes from range requests", async () => {
  const path = files["cues.mkv"] as string;
  const server = Bun.serve({ port: 0, fetch: () => new Response(Bun.file(path)) });
  try {
    const got = await fromIndex(`http://127.0.0.1:${server.port}/f.mkv`, startOf(path));
    expect(got.ms).toEqual(scan(path));
    expect(got.bytes).toBeLessThan(300_000);
  } finally {
    server.stop(true);
  }
});

test("a server without range support is refused", async () => {
  const server = Bun.serve({ port: 0, fetch: () => new Response("x".repeat(100)) });
  try {
    await expect(openReader(`http://127.0.0.1:${server.port}/f`)).rejects.toThrow();
  } finally {
    server.stop(true);
  }
});

test.skipIf(!ffmpeg || !ffprobe)("a server that stalls mid-index is given up on, not waited for", async () => {
  const path = files["cues.mkv"] as string;
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    // The size probe and the first chunk answer; then the server stops answering.
    fetch: (req) =>
      ++calls <= 2
        ? new Response(Bun.file(path).slice(...range(req)), {
            status: 206,
            headers: { "content-range": cr(req, path) },
          })
        : new Promise<Response>(() => {}),
  });
  try {
    const t0 = Date.now();
    const r = await openReader(`http://127.0.0.1:${server.port}/f.mkv`, AbortSignal.timeout(300));
    await expect(indexTimes(r)).rejects.toThrow();
    expect(Date.now() - t0).toBeLessThan(5000);
  } finally {
    server.stop(true);
  }
});
const range = (req: Request) => {
  const [a, b] = (/bytes=(\d+)-(\d+)/.exec(req.headers.get("range") ?? "") ?? []).slice(1).map(Number);
  return [a ?? 0, (b ?? 0) + 1] as const;
};
const cr = (req: Request, path: string) => {
  const [a, b] = range(req);
  return `bytes ${a}-${b - 1}/${statSync(path).size}`;
};

test.skipIf(!ffmpeg || !ffprobe)("broken files never hang the index: cut short or with bytes changed", async () => {
  let seed = 7;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed % n;
  };
  for (const name of ["cues.mkv", "bframes.mp4", "faststart.mp4"]) {
    const good = new Uint8Array(await Bun.file(files[name] as string).arrayBuffer());
    for (let k = 0; k < 150; k++) {
      const bad = good.slice(0, k % 3 === 0 ? rnd(good.length) : good.length);
      // Headers and index sit at both ends: hit there more often than in the picture data.
      for (let j = 0; j < 1 + rnd(8); j++) {
        const at = rnd(2) ? rnd(Math.min(bad.length, 4096)) : bad.length - 1 - rnd(Math.min(bad.length, 65_536));
        if (at >= 0) bad[at] = rnd(3) ? rnd(256) : 0xff;
      }
      const p = join(dir, `fuzz-${name}`);
      writeFileSync(p, bad);
      const t0 = Date.now();
      const r = await openReader(p);
      const t = await indexTimes(r).catch(() => null);
      await r.close();
      expect(Date.now() - t0).toBeLessThan(2000);
      if (t) expect(t.every(Number.isFinite)).toBe(true);
    }
  }
});

test("the index is trusted only when complete: small gaps to the end, the scanned windows identical", () => {
  const idx = [0, 2000, 4500, 9000, 13_333, 20_000, 30_000];
  expect(trustIndex(idx, [[0, 2000, 4500, 9000, 13_333]], 35_000)).toBe(true);
  // A keyframe the index lacks, or one it has extra, inside the window.
  expect(trustIndex(idx, [[0, 2000, 3000, 4500, 9000, 13_333]], 35_000)).toBe(false);
  expect(trustIndex(idx, [[0, 4500, 9000, 13_333]], 35_000)).toBe(false);
  // Sparse later on (12 s without a keyframe), or ending early (an index cut short).
  expect(trustIndex([0, 2000, 4500, 9000, 13_333, 30_000], [[0, 2000, 4500, 9000, 13_333]], 35_000)).toBe(false);
  expect(trustIndex(idx, [[0, 2000, 4500, 9000, 13_333]], 60_000)).toBe(false);
  // No known end: the gap after the last entry cannot be checked, so the scan.
  expect(trustIndex(idx, [[0, 2000]], null)).toBe(false);
  expect(trustIndex([], [[0]], 35_000)).toBe(false);
  expect(trustIndex(idx, [[]], 35_000)).toBe(false);
  expect(trustIndex(idx, [], 35_000)).toBe(false);
  // The middle window: the index has a time there the packets do not mark as a keyframe (or lacks one).
  const head = [0, 2000, 4500, 9000];
  expect(trustIndex(idx, [head, [20_000, 30_000]], 35_000)).toBe(true);
  expect(
    trustIndex(
      [...idx, 25_000].sort((a, b) => a - b),
      [head, [20_000, 30_000]],
      35_000,
    ),
  ).toBe(false);
  expect(trustIndex(idx, [head, [20_000, 26_000, 30_000]], 35_000)).toBe(false);
  // MP4 sample tables list every sync sample: a gap there is a long GOP, the windows still have to match.
  const long = [0, 15_000, 30_000, 45_000];
  expect(trustIndex(long, [[0, 15_000]], 60_000)).toBe(false);
  expect(trustIndex(long, [[0, 15_000]], 60_000, true)).toBe(true);
  expect(trustIndex(long, [[0, 7000, 15_000]], 60_000, true)).toBe(false);
  expect(trustIndex([], [[0]], 60_000, true)).toBe(false);
});

/** ffprobe that refuses the whole-file scan (no -read_intervals): proves the job took the index. */
function windowOnly() {
  const p = join(dir, "ffprobe-window-only");
  writeFileSync(
    p,
    `#!/bin/sh\ncase "$*" in *-read_intervals*) exec "${ffprobe}" "$@";; esac\necho "full scan" >&2\nexit 3\n`,
  );
  chmodSync(p, 0o755);
  return p;
}
const job = (input: string, probe: string, kind: "keyframes" | "keyframes-scan" = "keyframes") => {
  const spec: KeyframesSpec = { kind: "keyframes", source: { path: input } };
  const out = join(dir, `out-${Math.random()}`);
  mkdirSync(out);
  const att: Attempt = {
    job: { jobId: "jb_1", attempt: 1, kind, spec, leaseMs: 60_000 },
    signal: new AbortController().signal,
    dir: out,
    publish: async () => {},
    attach: () => {},
    takeRestart: () => undefined,
  };
  return runJob({ backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: probe, scratch: out }, att);
};

test.skipIf(!ffmpeg || !ffprobe)("the keyframes job answers from the index without the whole-file scan", async () => {
  for (const name of ["cues.mkv", "bframes.mp4", "edit.mp4"]) {
    const input = files[name] as string;
    expect(await job(input, windowOnly())).toEqual({ ok: true, result: { timesMs: scan(input) } });
  }
});

test.skipIf(!ffmpeg || !ffprobe)(
  "without an index the job asks for a scan, and the scan job lists the packets",
  async () => {
    for (const name of ["nocues.mkv", "frag.mp4"]) {
      const input = files[name] as string;
      expect(await job(input, windowOnly())).toEqual({ ok: true, result: { timesMs: [], needsScan: true } });
      expect(await job(input, ffprobe as string, "keyframes-scan")).toEqual({
        ok: true,
        result: { timesMs: scan(input) },
      });
    }
  },
);

test.skipIf(!ffmpeg || !ffprobe)("a file ffprobe cannot read fails as unreadable", async () => {
  for (const kind of ["keyframes", "keyframes-scan"] as const)
    expect(await job(files["junk.ts"] as string, ffprobe as string, kind)).toMatchObject({
      ok: false,
      code: "keyframes.unreadable",
    });
});

test.skipIf(!ffmpeg || !ffprobe)("a copied HEVC film with mkvmerge's draft setup gets a whole hvcC", async () => {
  const input = files["hevc.mkv"] as string;
  const bytes = readFileSync(input);
  // CodecPrivate (63 A2), an eight- to one-byte size, then hvcC's version byte 1 and Main's profile byte.
  const at = bytes.indexOf(Buffer.from([0x01, 0x01, 0x60]), bytes.indexOf(Buffer.from([0x63, 0xa2])));
  bytes[at] = 0;
  const draft = join(dir, "draft.mkv");
  writeFileSync(draft, bytes);
  const isDraft = async (f: string) => {
    const r = await openReader(f);
    return draftHevc(r).finally(() => r.close());
  };
  expect(await isDraft(draft)).toBe(true);
  expect(await isDraft(input)).toBe(false);
  expect(await isDraft(files["cues.mkv"] as string)).toBe(false);
  expect(await isDraft(files["junk.ts"] as string)).toBe(false);

  const common = { source: { path: draft }, sourceVideo: { codec: "hevc" }, video: { copy: true } } as const;
  const audio = { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 } as const;
  const specs = {
    "init.mp4": TranscodeSpec.parse({
      kind: "live",
      ...common,
      audio,
      segmentS: 6,
      startSegment: 0,
      cuts: scan(input),
    }),
    "prepared.mp4": PrepareSpec.parse({ kind: "prepare", ...common, audio: [audio], container: "mp4" }),
  };
  for (const [name, spec] of Object.entries(specs)) {
    const out = join(dir, `draft-${name}`);
    mkdirSync(out);
    const att: Attempt = {
      job: { jobId: "jb_draft", attempt: 1, kind: spec.kind, spec, leaseMs: 10_000 },
      signal: new AbortController().signal,
      dir: out,
      publish: async () => {},
      attach: () => {},
      takeRestart: () => undefined,
    };
    const env = { backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: dir } as const;
    expect(await runJob(env, att)).toMatchObject({ ok: true });
    const mp4 = readFileSync(join(out, name));
    const box = mp4.indexOf("hvcC");
    expect(mp4.readUInt32BE(box - 4), name).toBeGreaterThan(8);
    expect(mp4[box + 4], name).toBe(1);
  }
});

test("a prepare whose source cannot be read fails for another try and starts no ffmpeg", async () => {
  const server = Bun.serve({ port: 0, fetch: () => new Response("busy", { status: 503 }) });
  const out = join(dir, "unread");
  mkdirSync(out);
  try {
    const spec = PrepareSpec.parse({
      kind: "prepare",
      source: { path: "/not/mounted/film.mkv", url: "/s/film" },
      sourceVideo: { codec: "hevc" },
      video: { copy: true },
      audio: [{ track: 0, codec: "aac", channels: 2, bitrateKbps: 128 }],
      container: "mp4",
    });
    const att: Attempt = {
      job: { jobId: "jb_unread", attempt: 1, kind: spec.kind, spec, leaseMs: 10_000 },
      signal: new AbortController().signal,
      dir: out,
      publish: async () => {},
      attach: () => {},
      takeRestart: () => undefined,
    };
    const env = {
      backend: "cpu",
      ffmpeg: "/no/ffmpeg",
      ffprobe: "/no/ffprobe",
      scratch: dir,
      server: `http://127.0.0.1:${server.port}`,
    } as const;
    expect(await runJob(env, att)).toMatchObject({ ok: false, code: "transcode.source-unreadable", retryable: true });
  } finally {
    server.stop(true);
  }
});

test("the head's reads share one deadline: a server slow on each of them holds a live start no longer", async () => {
  // Every range answers in 150 ms, inside a limit of its own; the size probe and the first chunk together are not.
  const size = 1 << 30;
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const [a, b] = range(req);
      await Bun.sleep(150);
      const n = Math.min(b, size) - a;
      return new Response(new Uint8Array(n), {
        status: 206,
        headers: { "content-range": `bytes ${a}-${a + n - 1}/${size}` },
      });
    },
  });
  try {
    const t0 = Date.now();
    const spec = {
      sourceVideo: { codec: "hevc" as const, bitDepth: 8, interlaced: false },
      video: { copy: true as const },
    };
    const url = `http://127.0.0.1:${server.port}/film`;
    await expect(copiesDraftHevc(spec, url, new AbortController().signal, 250)).rejects.toMatchObject({
      name: "TimeoutError",
    });
    expect(Date.now() - t0).toBeLessThan(1000);
  } finally {
    server.stop(true);
  }
});
