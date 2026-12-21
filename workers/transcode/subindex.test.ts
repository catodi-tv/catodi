// PLAY-4 with real ffmpeg: text subtitles read from the Matroska index come out byte for byte as the whole-file read
// writes them, from a small part of the file, for a film that does not start at 0 and for compressed tracks too; a
// track the index does not cover or is not shown to cover whole, and a file without one (MP4), are read whole, all
// tracks in one read.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { subtitleArgv } from "./argv.ts";
import { type Attempt, runJob } from "./jobs.ts";
import { CLUSTER, openReader } from "./keyindex.ts";
import { el } from "./keyread.ts";
import { complete, subtitlesFromIndex } from "./subindex.ts";
import { runTool } from "./tool.ts";

const ffmpeg = Bun.which("ffmpeg");
const ffprobe = Bun.which("ffprobe");
const dir = mkdtempSync(join(tmpdir(), "catodi-subindex-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ts = (s: number) =>
  `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")},500`;
/** A cue every 4 s for `s` seconds; tags and odd characters on some. */
const srt = (name: string, s: number) =>
  Array.from(
    { length: s / 4 },
    (_, i) =>
      `${i + 1}\n${ts(i * 4)} --> ${ts(i * 4 + 2)}\n${i % 7 ? `${name} ${i}` : `<i>${name}</i> & Grüße ${i}`}\n`,
  ).join("\n");
const ass = [
  "[Script Info]",
  "ScriptType: v4.00+",
  "",
  "[V4+ Styles]",
  "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
  "Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1",
  "",
  "[Events]",
  "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  "Dialogue: 0,0:00:03.00,0:00:05.00,Default,,0,0,0,,{\\b1}Hello{\\b0} there",
  "Dialogue: 0,0:01:00.00,0:01:02.50,Default,,0,0,0,,Later",
  "",
].join("\n");

const S = 120;
const mkv = join(dir, "film.mkv");
const mp4 = join(dir, "film.mp4");
const late = join(dir, "late.mkv");
beforeAll(async () => {
  if (!ffmpeg) return;
  writeFileSync(join(dir, "en.srt"), srt("English", S));
  writeFileSync(join(dir, "de.srt"), srt("Deutsch", S));
  writeFileSync(join(dir, "en.ass"), ass);
  const run = (args: string[]) => runTool([ffmpeg, "-v", "error", "-y", ...args]);
  // Track 1 claims more blocks than its cues (mkvmerge's statistics tag): the index does not cover it.
  const subs = ["en.srt", "de.srt", "en.ass"].flatMap((f) => ["-i", join(dir, f)]);
  const video = ["-f", "lavfi", "-i", `testsrc2=size=320x180:rate=10:duration=${S}`];
  const maps = [
    "-map",
    "0:v",
    "-map",
    "1:s",
    "-map",
    "2:s",
    "-map",
    "3:s",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-qp",
    "0",
  ];
  await run([...video, ...subs, ...maps, "-c:s", "copy", "-metadata:s:s:1", "NUMBER_OF_FRAMES=9999", mkv]);
  await run([
    ...video,
    "-i",
    join(dir, "en.srt"),
    "-i",
    join(dir, "de.srt"),
    ...maps.slice(0, 6),
    "-c:v",
    "libx264",
    "-c:s",
    "mov_text",
    mp4,
  ]);
  // A film whose timestamps start at 12.345 s (start_time), what the whole-file read takes off every cue.
  await run(
    [...video, "-i", join(dir, "en.srt"), ...maps.slice(0, 4), ...maps.slice(8), "-c:s", "copy"].concat([
      "-output_ts_offset",
      "12.345",
      late,
    ]),
  );
}, 120_000);

const attempt = (input: string, tracks: number[], out: string) =>
  ({
    job: {
      jobId: "jb_1",
      attempt: 1,
      kind: "subtitles",
      leaseMs: 60_000,
      spec: { kind: "subtitles", source: { path: input }, tracks, sidecars: [] },
    },
    dir: out,
    signal: new AbortController().signal,
    publish: async () => {},
    attach() {},
    takeRestart: () => undefined,
  }) as unknown as Attempt;

/** What the whole-file read of one track writes (the job before PLAY-4). */
async function reference(input: string, track: number) {
  const outDir = join(dir, `ref_${track}`);
  rmSync(outDir, { recursive: true, force: true });
  await runTool(["mkdir", "-p", outDir]);
  await runTool(subtitleArgv(track, { ffmpeg: ffmpeg as string, input, outDir }));
  return readFileSync(join(outDir, `sub_${track}.vtt`), "utf8");
}

test.skipIf(!ffmpeg || !ffprobe)(
  "index-read tracks match the whole-file read; the uncovered one is read whole",
  async () => {
    const r = await openReader(mkv);
    const covered = await subtitlesFromIndex(r, [0, 1, 2]).finally(() => r.close());
    // A small part of the file: the index and the blocks, not the picture.
    expect(r.bytes).toBeLessThan(readFileSync(mkv).length / 4);
    expect([...covered.keys()]).toEqual([0, 2]);

    const out = join(dir, "out");
    await runTool(["mkdir", "-p", out]);
    const att = attempt(mkv, [0, 1, 2], out);
    const res = await runJob(
      { backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: dir },
      att,
    );
    expect(res).toMatchObject({
      ok: true,
      result: {
        tracks: [
          { track: 0, output: "sub_0.vtt", cues: S / 4 },
          { track: 1, output: "sub_1.vtt", cues: S / 4 },
          { track: 2, output: "sub_2.vtt", cues: 2 },
        ],
        failed: [],
      },
    });
    expect(att.facts).toEqual({ indexed: 2, read: 1 });
    for (const t of [0, 1, 2]) expect(readFileSync(join(out, `sub_${t}.vtt`), "utf8")).toBe(await reference(mkv, t));
    expect(readFileSync(join(out, "sub_2.vtt"), "utf8")).toContain("<b>Hello</b> there");
  },
  60_000,
);

test.skipIf(!ffmpeg || !ffprobe)(
  "a file without a Matroska index: every track in one whole-file read",
  async () => {
    const out = join(dir, "out4");
    await runTool(["mkdir", "-p", out]);
    const att = attempt(mp4, [0, 1], out);
    const res = await runJob(
      { backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: dir },
      att,
    );
    expect(res).toMatchObject({ ok: true, result: { tracks: [{ track: 0 }, { track: 1 }], failed: [] } });
    expect(att.facts).toEqual({ indexed: 0, read: 2 });
    for (const t of [0, 1]) expect(readFileSync(join(out, `sub_${t}.vtt`), "utf8")).toBe(await reference(mp4, t));
  },
  60_000,
);

test.skipIf(!ffmpeg || !ffprobe)(
  "a film that does not start at 0: the same cue times as the whole-file read",
  async () => {
    const out = join(dir, "out_late");
    await runTool(["mkdir", "-p", out]);
    const att = attempt(late, [0], out);
    const res = await runJob(
      { backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: dir },
      att,
    );
    expect(res).toMatchObject({ ok: true, result: { tracks: [{ track: 0, cues: S / 4 }], failed: [] } });
    expect(att.facts).toEqual({ indexed: 1, read: 0 });
    const vtt = readFileSync(join(out, "sub_0.vtt"), "utf8");
    expect(vtt).toBe(await reference(late, 0));
    expect(vtt).toContain("\n00:04.500 --> 00:06.500\nEnglish 1\n"); // as in the .srt: the start taken off
  },
  60_000,
);

// --- Hand-written Matroska: what ffmpeg cannot write (compressed tracks, cues for only some blocks) ---------------

/** A fixed eight-byte number, so an element's size does not depend on the value (SeekHead positions). */
const u64 = (n: number) => {
  const b = new Uint8Array(8);
  for (let i = 7, v = n; i >= 0; i--, v = Math.floor(v / 256)) b[i] = v % 256;
  return b;
};
const cat = (...p: Uint8Array[]) => new Uint8Array(Buffer.concat(p));
const LINES = 40;
const text = (i: number) => `Line ${i}${i % 5 ? "" : " – Grüße <i>und</i> & mehr"}`;

/**
 * A subtitle-only Matroska file as mkvmerge lays it out: SeekHead, Info, Tracks, Tags, a Cluster per 8 cues (cue i
 * at i × 2 s + 0.5 s, 1.5 s long), Cues at the end. `encoding`: the track's blocks zlib-compressed or with the prefix
 * "Line " stripped (ContentEncodings); `cued`: which blocks get a CuePoint; `frames`: a NUMBER_OF_FRAMES tag.
 */
function handMkv(o: { encoding?: "zlib" | "strip"; cued?: (i: number) => boolean; frames?: number; app?: string }) {
  const PREFIX = new TextEncoder().encode("Line ");
  const frame = (i: number) => {
    const t = new TextEncoder().encode(text(i));
    if (o.encoding === "zlib") return new Uint8Array(deflateSync(t));
    return o.encoding === "strip" ? t.subarray(PREFIX.length) : t;
  };
  const comp =
    o.encoding &&
    el(0x5034, cat(el(0x4254, o.encoding === "zlib" ? 0 : 3), ...(o.encoding === "strip" ? [el(0x4255, PREFIX)] : [])));
  const entry = cat(
    el(0xd7, 1),
    el(0x73c5, 42),
    el(0x83, 0x11),
    el(0x86, "S_TEXT/UTF8"),
    ...(comp ? [el(0x6d80, el(0x6240, cat(el(0x5031, 0), el(0x5032, 1), el(0x5033, 0), comp)))] : []),
  );
  const ebml = el(
    0x1a45dfa3,
    cat(
      el(0x4286, 1),
      el(0x42f7, 1),
      el(0x42f2, 4),
      el(0x42f3, 8),
      el(0x4282, "matroska"),
      el(0x4287, 4),
      el(0x4285, 2),
    ),
  );
  const segHead = new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  const info = el(0x1549a966, cat(el(0x2ad7b1, 1_000_000), el(0x4d80, o.app ?? "handmade"), el(0x5741, "handmade")));
  const tracks = el(0x1654ae6b, el(0xae, entry));
  const tags =
    o.frames === undefined
      ? new Uint8Array()
      : el(
          0x1254c367,
          el(
            0x7373,
            cat(
              el(0x63c0, el(0x63c5, 42)),
              el(0x67c8, cat(el(0x45a3, "NUMBER_OF_FRAMES"), el(0x4487, String(o.frames)))),
            ),
          ),
        );
  const seekHead = (pos: number[]) =>
    el(
      0x114d9b74,
      cat(
        ...[0x1549a966, 0x1654ae6b, 0x1c53bb6b].map((id, k) =>
          el(0x4dbb, cat(el(0x53ab, id), el(0x53ac, u64(pos[k] ?? 0)))),
        ),
      ),
    );
  const head = seekHead([0, 0, 0]).length + info.length + tracks.length + tags.length;
  // Clusters: each block's place, relative to its Cluster's body (CueRelativePosition) and the Cluster's to the Segment.
  const clusters: Uint8Array[] = [];
  const cues: Uint8Array[] = [];
  let at = head;
  for (let c = 0; c < LINES / 8; c++) {
    const t0 = c * 16_000;
    let body = el(0xe7, u64(t0));
    for (let i = c * 8; i < c * 8 + 8; i++) {
      const ms = i * 2000 + 500;
      const block = el(
        0xa0,
        cat(el(0xa1, cat(new Uint8Array([0x81, (ms - t0) >> 8, (ms - t0) & 0xff, 0]), frame(i))), el(0x9b, 1500)),
      );
      if (o.cued?.(i) ?? true)
        cues.push(
          el(
            0xbb,
            cat(el(0xb3, ms), el(0xb7, cat(el(0xf7, 1), el(0xf1, u64(at)), el(0xf0, body.length), el(0xb2, 1500)))),
          ),
        );
      body = cat(body, block);
    }
    const cluster = el(CLUSTER, body);
    clusters.push(cluster);
    at += cluster.length;
  }
  const cuesEl = el(0x1c53bb6b, cat(...cues));
  const sh = seekHead([seekHead([0, 0, 0]).length, seekHead([0, 0, 0]).length + info.length, at]);
  return cat(ebml, segHead, sh, info, tracks, tags, ...clusters, cuesEl);
}

/** The subtitles job on a hand-written file: its result, its facts, and the whole-file read of the same file. */
async function handRun(name: string, file: Uint8Array) {
  const input = join(dir, `${name}.mkv`);
  writeFileSync(input, file);
  const out = join(dir, `out_${name}`);
  await runTool(["mkdir", "-p", out]);
  const att = attempt(input, [0], out);
  const res = await runJob({ backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: dir }, att);
  return { res, facts: att.facts, vtt: readFileSync(join(out, "sub_0.vtt"), "utf8"), whole: await reference(input, 0) };
}

test("the index is trusted only when shown complete: its statistics tag agrees, or libavformat wrote it", () => {
  expect(complete(40, 40, "")).toBe(true);
  expect(complete(20, 40, "Lavf61.1.100")).toBe(false); // the tag wins
  expect(complete(40, undefined, "Lavf61.1.100")).toBe(true);
  expect(complete(40, undefined, "libmakemkv v1.17.7")).toBe(false);
  expect(complete(40, undefined, "")).toBe(false);
});

test.skipIf(!ffmpeg || !ffprobe)(
  "a track cued only in part, without a count: read whole, no cue lost",
  async () => {
    const plain = await handRun("plain", handMkv({ frames: LINES }));
    // Every second block cued, no NUMBER_OF_FRAMES, not libavformat: nothing shows the index is whole.
    const part = await handRun("part", handMkv({ cued: (i) => i % 2 === 0 }));
    expect(part.facts).toEqual({ indexed: 0, read: 1 });
    expect(part.res).toMatchObject({ ok: true, result: { tracks: [{ track: 0, cues: LINES }] } });
    expect(part.vtt).toBe(part.whole);
    expect(part.vtt).toBe(plain.vtt);
    // The same partial index claiming the full count is not believed either.
    const lying = await handRun("lying", handMkv({ cued: (i) => i % 2 === 0, frames: LINES }));
    expect(lying.facts).toEqual({ indexed: 0, read: 1 });
    expect(lying.vtt).toBe(plain.vtt);
    // Fully cued with the tag: from the index, the same bytes.
    expect(plain.facts).toEqual({ indexed: 1, read: 0 });
    expect(plain.vtt).toBe(plain.whole);
    expect(plain.vtt).toContain("\n00:10.500 --> 00:12.000\nLine 5 – Grüße <i>und</i> & mehr\n");
  },
  60_000,
);

test.skipIf(!ffmpeg || !ffprobe)(
  "compressed tracks (zlib, header stripping): from the index, as ffmpeg reads the original",
  async () => {
    const plain = await handRun("plain2", handMkv({ frames: LINES }));
    for (const encoding of ["zlib", "strip"] as const) {
      const r = await handRun(encoding, handMkv({ encoding, frames: LINES }));
      expect(r.facts).toEqual({ indexed: 1, read: 0 });
      expect(r.res).toMatchObject({ ok: true, result: { tracks: [{ track: 0, cues: LINES }] } });
      expect(r.vtt).toBe(r.whole);
      expect(r.vtt).toBe(plain.vtt);
    }
  },
  60_000,
);
