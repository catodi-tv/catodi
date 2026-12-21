import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { generate } from "./generate.ts";
import { library } from "./library.ts";
import { rleLine } from "./pgs.ts";

const base = join(import.meta.dir, ".fixtures");
afterAll(() => rmSync(base, { recursive: true, force: true }));

function hashes(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue;
    const p = join(f.parentPath, f.name);
    out[relative(dir, p)] = createHash("sha256").update(readFileSync(p)).digest("hex");
  }
  return out;
}

type Stream = {
  codec_type: string;
  codec_name: string;
  pix_fmt?: string;
  color_transfer?: string;
  channels?: number;
  tags?: { language?: string };
  disposition?: { forced: number };
};

const probe = (args: string[]) => {
  const r = Bun.spawnSync(["ffprobe", "-v", "error", "-of", "json", ...args]);
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return JSON.parse(r.stdout.toString());
};

const SUB_CODEC = { srt: "subrip", ass: "ass", mov_text: "mov_text", pgs: "hdmv_pgs_subtitle" } as const;
const AUDIO_CODEC = { aac: "aac", eac3: "eac3", opus: "opus" } as const;
const VIDEO_CODEC = { h264: "h264", "hevc-hdr10": "hevc", av1: "av1" } as const;

test("PGS run-length coding of one line", () => {
  // 2 transparent, 1 single colour, 5 of colour 2, 70 of colour 1, then the line end.
  const line = [0, 0, 3, ...Array(5).fill(2), ...Array(70).fill(1)];
  expect(rleLine(line)).toEqual([0, 2, 3, 0, 0x85, 2, 0, 0xc0, 70, 1, 0, 0]);
});

test("refuses to wipe a directory it did not make", () => {
  const dir = join(base, "foreign");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "keep.txt"), "mine");
  expect(() => generate(dir)).toThrow(/refusing|ffmpeg/);
  expect(existsSync(join(dir, "keep.txt"))).toBe(true);
});

test.skipIf(!Bun.which("ffmpeg") || !Bun.which("ffprobe"))(
  "builds the same library twice, byte for byte, with the streams the manifest promises",
  () => {
    const a = hashes(generate(join(base, "a")));
    const b = hashes(generate(join(base, "b")));
    expect(b).toEqual(a);
    expect(new Set(Object.values(a)).size).toBe(Object.keys(a).length);

    for (const f of library) {
      expect(a[f.path]).toBeDefined();
      for (const lang of f.sidecars ?? []) expect(a[f.path.replace(/\.[^.]+$/, `.${lang}.srt`)]).toBeDefined();
      const file = join(base, "a", f.path);
      const { streams, format } = probe(["-show_streams", "-show_format", file]) as {
        streams: Stream[];
        format: { duration: string };
      };
      expect(Math.abs(Number(format.duration) - f.seconds)).toBeLessThan(0.2);
      const [v, ...rest] = streams;
      expect(v?.codec_name).toBe(VIDEO_CODEC[f.video]);
      const audio = rest.filter((s) => s.codec_type === "audio");
      const subs = rest.filter((s) => s.codec_type === "subtitle");
      expect(audio.map((s) => [s.codec_name, s.channels, s.tags?.language])).toEqual(
        f.audio.map((x) => [AUDIO_CODEC[x.codec], x.channels, x.lang]),
      );
      expect(subs.map((s) => [s.codec_name, s.tags?.language, s.disposition?.forced])).toEqual(
        f.subs.map((x) => [SUB_CODEC[x.kind], x.lang, x.forced ? 1 : 0]),
      );
      if (f.video === "hevc-hdr10") {
        expect([v?.pix_fmt, v?.color_transfer]).toEqual(["yuv420p10le", "smpte2084"]);
        const { frames } = probe(["-select_streams", "v", "-read_intervals", "%+#1", "-show_frames", file]);
        const kinds = frames[0].side_data_list.map((d: { side_data_type: string }) => d.side_data_type);
        expect(kinds).toEqual(expect.arrayContaining(["Mastering display metadata", "Content light level metadata"]));
      }
      const pgs = f.subs.findIndex((s) => s.kind === "pgs");
      if (pgs >= 0) {
        // The image cue decodes: one bitmap shown at 0.5 s, cleared at 1.5 s. Within 50 ms: other ffmpeg builds than
        // .local/tools' 7.0.2 (a distro's, CI's apt one) mux the first cue about 21 ms late (0.521).
        const { frames } = probe(["-select_streams", `s:${pgs}`, "-show_frames", file]);
        const times = frames.map((x: { pts_time: string }) => Number(x.pts_time));
        expect(times).toHaveLength(2);
        expect(times[0]).toBeCloseTo(0.5, 1);
        expect(times[1]).toBeCloseTo(1.5, 1);
      }
    }
  },
  120_000,
);
