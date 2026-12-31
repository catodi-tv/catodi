// The self-test golden set (architecture §12): what every worker runs at start, after an ffmpeg or driver change and
// nightly, and what the release matrix runs on every real backend. Each case says what to feed in and what the
// output must be; the worker decides how (W3.3), the matrix compares outcomes with EXPECTED (W3.9).
import { z } from "zod";
import type { Backend, TranscodeSpec } from "./index.ts";

export const GoldenCaseId = z.enum([
  "h264-sdr",
  "encode-hevc",
  "encode-av1",
  "hdr10-4k",
  "hlg",
  "dv-8.1",
  "dv-5",
  "av1-10bit",
  "h264-interlaced",
  "pgs-burn-in",
  "text-subtitles",
  "truehd",
  "dts",
  "trickplay",
]);
export type GoldenCaseId = z.infer<typeof GoldenCaseId>;

/** A clip the worker generates itself (lavfi test pattern and tone, no media). */
export type GeneratedInput = {
  durationS: number;
  video: {
    codec: "h264" | "hevc" | "av1";
    width: number;
    height: number;
    bitDepth: 8 | 10;
    /** HDR10: PQ, BT.2020, static mastering metadata. HLG: ARIB STD-B67, BT.2020. */
    hdr?: "hdr10" | "hlg";
    /** Encoded as interlaced fields (top field first). */
    interlaced?: true;
  };
  audio: { codec: "aac" | "truehd" | "dts"; channels: number };
  /** Embedded subtitle tracks in this order, each with one cue from 0.5 s to 1.5 s. */
  subtitles?: ("srt" | "ass" | "pgs")[];
};

type Target = Pick<z.input<typeof TranscodeSpec>, "video" | "audio" | "burnIn">;

export type GoldenCase = {
  id: GoldenCaseId;
  what: string;
  /**
   * null: the case needs a real file (Dolby Vision cannot be generated with ffmpeg). The worker's runtime self-test
   * then reports `skipped`; the matrix and W3.10 pass a test-media file as the case's `source`.
   */
  input: GeneratedInput | null;
  run:
    | { kind: "live"; target: Target }
    | { kind: "subtitles"; tracks: number[] }
    | { kind: "trickplay"; intervalS: number; cols: number; rows: number };
  /** Every check also needs ffmpeg to exit 0 and the output to last the input's duration within one segment. */
  check: {
    videoCodec?: "h264" | "hevc" | "av1";
    /** Output is SDR: BT.709 primaries, transfer and matrix, 8-bit 4:2:0. */
    sdr?: true;
    /** Slower than this (1 = real time) is `unsupported`: a stream that stutters is worse than a clear no. */
    speedMin?: number;
    /** SSIM (All) against the CPU reference of the same target; tone-mapped cases compare with the CPU tone map. */
    ssimMin?: number;
    audioCodec?: "aac" | "eac3";
    /** WebVTT outputs with at least one cue each. */
    vtt?: number;
    sprites?: number;
  };
};

const sdr1080 = (codec: "h264" | "av1", bitDepth: 8 | 10 = 8): GeneratedInput => ({
  durationS: 4,
  video: { codec, width: 1920, height: 1080, bitDepth },
  audio: { codec: "aac", channels: 2 },
});
const aac = { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 } as const;
const enc = (codec: "h264" | "hevc" | "av1", width: number, height: number, more: object = {}) => ({
  codec,
  width,
  height,
  bitrateKbps: width > 1280 ? 6000 : 2500,
  ...more,
});
// Floors from the first real runs (W3.3, 24 Nov 2026: CPU, Arrow Lake VAAPI and QSV, RTX 5090 NVENC). The generated
// pattern tops out near 0.972 for every encoder (deinterlaced: 0.963 to 0.972), and tone maps against the CPU's hable
// land at 0.91 to 0.95.
const SSIM = 0.95;
const SSIM_TONEMAP = 0.85;
// No CPU filter reads the RPU, so the reference has other colours and this floor proves a whole picture only: right ones
// land at 0.79 to 0.98, one with dead colour planes (Intel's YUV Vulkan frames, all green) cannot pass 0.67.
const SSIM_DV5 = 0.7;

export const GOLDEN: GoldenCase[] = [
  {
    id: "h264-sdr",
    what: "Plain 1080p H.264 down to 720p H.264: the case every client needs",
    input: sdr1080("h264"),
    run: { kind: "live", target: { video: enc("h264", 1280, 720), audio: aac } },
    check: { videoCodec: "h264", sdr: true, ssimMin: SSIM, audioCodec: "aac" },
  },
  {
    id: "encode-hevc",
    what: "HEVC encode, for clients that take it at a lower bitrate",
    input: sdr1080("h264"),
    run: { kind: "live", target: { video: enc("hevc", 1280, 720), audio: aac } },
    check: { videoCodec: "hevc", sdr: true, ssimMin: SSIM },
  },
  {
    id: "encode-av1",
    what: "AV1 encode",
    input: sdr1080("h264"),
    run: { kind: "live", target: { video: enc("av1", 1280, 720), audio: aac } },
    check: { videoCodec: "av1", sdr: true, ssimMin: SSIM },
  },
  {
    id: "hdr10-4k",
    what: "HEVC Main 10 HDR10 at 4K, tone-mapped to 1080p SDR H.264",
    input: {
      durationS: 4,
      video: { codec: "hevc", width: 3840, height: 2160, bitDepth: 10, hdr: "hdr10" },
      audio: { codec: "aac", channels: 2 },
    },
    run: { kind: "live", target: { video: enc("h264", 1920, 1080, { tonemap: true }), audio: aac } },
    check: { videoCodec: "h264", sdr: true, ssimMin: SSIM_TONEMAP },
  },
  {
    id: "hlg",
    what: "HEVC Main 10 HLG tone-mapped to SDR",
    input: {
      durationS: 4,
      video: { codec: "hevc", width: 1920, height: 1080, bitDepth: 10, hdr: "hlg" },
      audio: { codec: "aac", channels: 2 },
    },
    run: { kind: "live", target: { video: enc("h264", 1280, 720, { tonemap: true }), audio: aac } },
    check: { videoCodec: "h264", sdr: true, ssimMin: SSIM_TONEMAP },
  },
  {
    id: "dv-8.1",
    what: "Dolby Vision profile 8.1 (HDR10 base layer): the base layer tone-mapped, the RPU ignored",
    input: null,
    run: { kind: "live", target: { video: enc("h264", 1920, 1080, { tonemap: true }), audio: aac } },
    check: { videoCodec: "h264", sdr: true },
  },
  {
    id: "dv-5",
    what: "Dolby Vision profile 5 (no compatible base layer): needs the RPU applied, else the colours are wrong",
    input: null,
    run: { kind: "live", target: { video: enc("h264", 1920, 1080, { tonemap: true }), audio: aac } },
    check: { videoCodec: "h264", sdr: true, ssimMin: SSIM_DV5, speedMin: 1 },
  },
  {
    id: "av1-10bit",
    what: "AV1 10-bit SDR decode, H.264 out",
    input: sdr1080("av1", 10),
    run: { kind: "live", target: { video: enc("h264", 1280, 720), audio: aac } },
    check: { videoCodec: "h264", sdr: true, ssimMin: SSIM },
  },
  {
    id: "h264-interlaced",
    what: "Interlaced 1080i H.264 (TV recordings), deinterlaced",
    input: {
      durationS: 4,
      video: { codec: "h264", width: 1920, height: 1080, bitDepth: 8, interlaced: true },
      audio: { codec: "aac", channels: 2 },
    },
    run: { kind: "live", target: { video: enc("h264", 1280, 720, { deinterlace: true }), audio: aac } },
    check: { videoCodec: "h264", sdr: true, ssimMin: SSIM },
  },
  {
    id: "pgs-burn-in",
    what: "A PGS (image) subtitle burned in, as for every client that cannot draw it",
    input: { ...sdr1080("h264"), subtitles: ["pgs"] },
    run: {
      kind: "live",
      target: { video: enc("h264", 1280, 720), audio: aac, burnIn: { track: 0, image: true } },
    },
    check: { videoCodec: "h264", sdr: true, ssimMin: SSIM },
  },
  {
    id: "text-subtitles",
    what: "SRT and ASS tracks extracted to WebVTT ahead of playback",
    input: { ...sdr1080("h264"), subtitles: ["srt", "ass"] },
    run: { kind: "subtitles", tracks: [0, 1] },
    check: { vtt: 2 },
  },
  {
    id: "truehd",
    what: "TrueHD 5.1 to E-AC-3 5.1 with the video copied (direct stream)",
    input: { ...sdr1080("h264"), audio: { codec: "truehd", channels: 6 } },
    run: {
      kind: "live",
      target: { video: { copy: true }, audio: { track: 0, codec: "eac3", channels: 6, bitrateKbps: 640 } },
    },
    check: { videoCodec: "h264", audioCodec: "eac3" },
  },
  {
    id: "dts",
    what: "DTS 5.1 to stereo AAC with the video copied",
    input: { ...sdr1080("h264"), audio: { codec: "dts", channels: 6 } },
    run: { kind: "live", target: { video: { copy: true }, audio: aac } },
    check: { videoCodec: "h264", audioCodec: "aac" },
  },
  {
    id: "trickplay",
    what: "Scrubbing previews: one frame a second, 2 × 2 per sheet",
    input: sdr1080("h264"),
    run: { kind: "trickplay", intervalS: 1, cols: 2, rows: 2 },
    check: { sprites: 1 },
  },
];

type Expect = "pass" | "unsupported";
const all = (o: Expect): Record<Backend, Expect> => ({
  cpu: o,
  vaapi: o,
  qsv: o,
  nvenc: o,
  videotoolbox: o,
});

/**
 * What each backend must do with each case on its reference GPU (vaapi and qsv: the Arc A750; nvenc: an RTX 40 or
 * newer; videotoolbox: the M4). First written from the vendors' encode and decode tables and the filters' upstream
 * docs; a real run that disagrees changes this table in the same commit as the fix, with the reason.
 */
export const EXPECTED: Record<GoldenCaseId, Record<Backend, Expect>> = {
  "h264-sdr": all("pass"),
  "encode-hevc": all("pass"),
  // Apple's VideoToolbox has no AV1 encoder.
  "encode-av1": { ...all("pass"), videotoolbox: "unsupported" },
  "hdr10-4k": all("pass"),
  hlg: all("pass"),
  "dv-8.1": all("pass"),
  // Profile 5 needs the RPU applied: only libplacebo does that, on a GPU (Vulkan; software Vulkan makes 360p at 0.6x).
  "dv-5": { ...all("pass"), cpu: "unsupported" },
  "av1-10bit": all("pass"),
  "h264-interlaced": all("pass"),
  "pgs-burn-in": all("pass"),
  "text-subtitles": all("pass"),
  truehd: all("pass"),
  dts: all("pass"),
  trickplay: all("pass"),
};
