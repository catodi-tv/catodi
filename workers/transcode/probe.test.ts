import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProbeResult } from "@catodi/transcode";
import { parseKeyframes, parseProbe, probeArgv } from "./probe.ts";

// The shape ffprobe -print_format json prints (ffprobe docs), trimmed to what parseProbe reads.
const raw = {
  format: { format_name: "matroska,webm", duration: "2.021000", size: "183512", bit_rate: "726410" },
  streams: [
    {
      index: 0,
      codec_type: "video",
      codec_name: "hevc",
      profile: "Main 10",
      level: 120,
      pix_fmt: "yuv420p10le",
      width: 1920,
      height: 1080,
      color_transfer: "smpte2084",
      disposition: { default: 1, forced: 0 },
    },
    {
      index: 1,
      codec_type: "audio",
      codec_name: "eac3",
      channels: 6,
      tags: { language: "ger", title: "Deutsch 5.1" },
      disposition: { default: 1 },
    },
    { index: 2, codec_type: "audio", codec_name: "aac", channels: 2, disposition: { default: 0 } },
    { index: 3, codec_type: "audio", codec_name: "aac", channels: 2, tags: { language: "und" } },
    {
      index: 4,
      codec_type: "subtitle",
      codec_name: "hdmv_pgs_subtitle",
      tags: { language: "ita" },
      disposition: { forced: 1, hearing_impaired: 1 },
    },
    {
      index: 5,
      codec_type: "video",
      codec_name: "hevc",
      pix_fmt: "yuv420p10le",
      side_data_list: [
        { side_data_type: "DOVI configuration record", dv_profile: 8, dv_bl_signal_compatibility_id: 4 },
      ],
      codec_tag_string: "hvc1",
    },
  ],
};

test("ffprobe JSON becomes a ProbeResult the protocol accepts", () => {
  const r = parseProbe(raw);
  expect(ProbeResult.parse(r)).toEqual(r);
  expect(r).toMatchObject({ container: "matroska,webm", durationMs: 2021, sizeBytes: 183512, bitrate: 726410 });
  expect(r.streams[0]).toMatchObject({
    type: "video",
    codec: "hevc",
    bitDepth: 10,
    hdr: "hdr10",
    level: 120,
    default: true,
  });
  expect(r.streams[1]).toMatchObject({ channels: 6, language: "ger", title: "Deutsch 5.1" });
  expect(r.streams[4]).toMatchObject({ type: "subtitle", forced: true, hearingImpaired: true, language: "ita" });
  expect(r.streams[5]).toMatchObject({ hdr: "dv", dvProfile: 8, dvCompat: 4, codecTag: "hvc1" });
});

test("PLAY-10/11: the DV base-layer id and a FourCC are kept; Matroska's empty tag is not", () => {
  const r = parseProbe(raw);
  expect(r.streams[0]).not.toHaveProperty("dvCompat");
  const mkv = parseProbe({ streams: [{ codec_type: "video", codec_name: "hevc", codec_tag_string: "[0][0][0][0]" }] });
  expect(mkv.streams[0]).not.toHaveProperty("codecTag");
});

test("untagged and und audio stay without a language", () => {
  const r = parseProbe(raw);
  expect(r.streams[2]).not.toHaveProperty("language");
  expect(r.streams[3]).not.toHaveProperty("language");
});

test("an empty answer still parses", () => {
  expect(ProbeResult.parse(parseProbe({}))).toMatchObject({ container: "unknown", durationMs: null, streams: [] });
  expect(probeArgv("ffprobe", "/m/a.mkv").slice(-2)).toEqual(["-i", "/m/a.mkv"]);
});

test("coded fields mark a video stream interlaced; progressive and unknown do not", () => {
  const v = (field_order?: string) =>
    parseProbe({ streams: [{ index: 0, codec_type: "video", codec_name: "h264", field_order }] }).streams[0];
  expect(v("tt")?.interlaced).toBe(true);
  expect(v("bt")?.interlaced).toBe(true);
  expect(v("progressive")?.interlaced).toBeUndefined();
  expect(v()?.interlaced).toBeUndefined();
});

test("parseKeyframes: key packets only, from the container's start, ascending, pts or else dts", () => {
  const csv = [
    "0.023000,N/A,K__",
    "0.064000,0.023000,___",
    "N/A,10.100000,K__",
    "3.356000,3.300000,K_",
    "0.023000",
  ].join("\n");
  expect(parseKeyframes(csv)).toEqual([0, 3333, 10077]);
  expect(parseKeyframes("")).toEqual([]);
});

test("chapters: start, end and title in ms; one without a usable range is dropped, a missing title is empty", () => {
  const r = parseProbe({
    chapters: [
      { start_time: "0.000000", end_time: "90.500000", tags: { title: " Opening " } },
      { start_time: "90.500000", end_time: "1400.000000" },
      { start_time: "1400.000000", end_time: "1400.000000", tags: { title: "Empty" } },
    ],
  });
  expect(ProbeResult.parse(r).chapters).toEqual([
    { startMs: 0, endMs: 90_500, title: "Opening" },
    { startMs: 90_500, endMs: 1_400_000, title: "" },
  ]);
  expect(parseProbe({}).chapters).toEqual([]);
  expect(probeArgv("ffprobe", "/m/a.mkv")).toContain("-show_chapters");
});

// The real tools (ffmpeg and ffprobe on PATH): a generated file whose chapters come from ffmpeg metadata.
test.skipIf(!Bun.which("ffmpeg") || !Bun.which("ffprobe"))(
  "a generated MKV's chapters come out of the real ffprobe",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "catodi-chap-"));
    try {
      writeFileSync(
        join(dir, "meta.txt"),
        ";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=Opening\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=3000\ntitle=Episode\n",
      );
      const file = join(dir, "c.mkv");
      const make = Bun.spawnSync(
        [
          "ffmpeg",
          "-nostdin",
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          "testsrc2=s=64x64:r=10:d=3",
          "-i",
          join(dir, "meta.txt"),
          "-map_metadata",
          "1",
          "-map_chapters",
          "1",
          "-c:v",
          "mpeg4",
          file,
        ],
        { stderr: "inherit" },
      );
      expect(make.exitCode).toBe(0);
      const out = Bun.spawnSync(probeArgv("ffprobe", file));
      expect(parseProbe(JSON.parse(out.stdout.toString())).chapters).toEqual([
        { startMs: 0, endMs: 1000, title: "Opening" },
        { startMs: 1000, endMs: 3000, title: "Episode" },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("chapters from an untrusted file stay inside the protocol limits: titles cut to 200, at most 1000 chapters", () => {
  const many = Array.from({ length: 1001 }, (_, i) => ({
    start_time: `${i}`,
    end_time: `${i + 1}`,
    tags: { title: "x".repeat(250) },
  }));
  const r = parseProbe({ chapters: many });
  expect(r.chapters).toHaveLength(1000);
  expect(r.chapters[0]?.title).toHaveLength(200);
  expect(ProbeResult.safeParse(r).success).toBe(true);
});

test("chapters: a negative start is clamped to 0, an out-of-range end is dropped, the result stays valid", () => {
  const r = parseProbe({
    chapters: [
      { start_time: "-0.021333", end_time: "10" },
      { start_time: "10", end_time: "1e300" },
    ],
  });
  expect(r.chapters).toEqual([{ startMs: 0, endMs: 10000, title: "" }]);
  expect(ProbeResult.safeParse(r).success).toBe(true);
});

test("chapters: an unset (NOPTS) end is capped at the duration, one past int4 without a duration is dropped", () => {
  const nopts = { start_time: "10", end_time: "9223372036.854775" };
  const capped = parseProbe({ format: { duration: "3600" }, chapters: [nopts] });
  expect(capped.chapters).toEqual([{ startMs: 10_000, endMs: 3_600_000, title: "" }]);
  expect(ProbeResult.safeParse(capped).success).toBe(true);
  // No duration to cap at: 2147484 s is 2147484000 ms, past the int4 columns.
  const dropped = parseProbe({ chapters: [nopts, { start_time: "0", end_time: "2147484" }] });
  expect(dropped.chapters).toEqual([]);
  expect(ProbeResult.safeParse(dropped).success).toBe(true);
});
