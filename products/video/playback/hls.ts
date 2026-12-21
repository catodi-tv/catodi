// HLS playlists (RFC 8216, Apple's HLS authoring spec): pure functions of the session, so "written up front" means
// the whole VOD playlist is known before the worker wrote a single segment and a seek is just a segment request.
import type { Target } from "@catodi/playback-decision";

export const SEGMENT_S = 6;

/** `seg_00042.m4s` (fMP4/CMAF) or `seg_00042.ts`, as the worker names its outputs (protocols/transcode). */
export const segmentName = (n: number, type: Target["segmentType"]) =>
  `seg_${String(n).padStart(5, "0")}.${type === "ts" ? "ts" : "m4s"}`;

export const SEGMENT = /^seg_(\d{5})\.(m4s|ts)$/;

/**
 * Where each segment starts, in ms, and where the last one ends. A transcode is cut every `SEGMENT_S` (its keyframes
 * are forced there); a copied video at the source's keyframes (D19), one GOP per segment.
 */
export type Timeline = { starts: number[]; durationMs: number };

export function gridTimeline(durationMs: number): Timeline {
  const n = Math.max(1, Math.ceil(durationMs / (SEGMENT_S * 1000)));
  return { starts: Array.from({ length: n }, (_, i) => i * SEGMENT_S * 1000), durationMs };
}

/** Segment n is GOP n: from keyframe n (0 for the first) to the next. `cuts` as the `keyframes` job lists them. */
export function gopTimeline(cuts: number[], durationMs: number): Timeline {
  const inside = cuts.filter((c, i) => i > 0 && c < durationMs);
  return { starts: [0, ...inside], durationMs };
}

/** The segment that holds `ms` (the last one for anything past the end). */
export function segmentAt(t: Timeline, ms: number): number {
  let lo = 0;
  let hi = t.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((t.starts[mid] ?? 0) <= ms) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Where segment n starts; the end of the timeline past the last one. */
export const startOf = (t: Timeline, n: number) => t.starts[Math.max(0, n)] ?? t.durationMs;

/**
 * The media playlist: every segment of the version, ENDLIST (a VOD, never live). `startMs` (the session's start, a
 * resume point) becomes EXT-X-START (RFC 8216 4.3.5.2), so a native player begins there instead of loading the first
 * segment and only then seeking: that first request restarted the conversion at 0:00 (W14.10, El Dorado on the C1).
 */
export function mediaPlaylist(t: Timeline, type: Target["segmentType"], startMs = 0): string {
  const ms = t.starts.map((s, i) => Math.max(1, (t.starts[i + 1] ?? t.durationMs) - s));
  const lines = [
    "#EXTM3U",
    // fMP4 needs version 7 (Apple authoring spec); EXT-X-MAP alone needs 6. TS needs 3 for float EXTINF.
    `#EXT-X-VERSION:${type === "fmp4" ? 7 : 3}`,
    // RFC 8216 4.3.3.1: every EXTINF rounded to the nearest integer is at most this.
    `#EXT-X-TARGETDURATION:${Math.max(1, ...ms.map((m) => Math.round(m / 1000)))}`,
    "#EXT-X-MEDIA-SEQUENCE:0",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    "#EXT-X-INDEPENDENT-SEGMENTS",
  ];
  if (startMs > 0) lines.push(`#EXT-X-START:TIME-OFFSET=${(startMs / 1000).toFixed(3)},PRECISE=YES`);
  if (type === "fmp4") lines.push('#EXT-X-MAP:URI="init.mp4"');
  ms.forEach((m, i) => {
    lines.push(`#EXTINF:${(m / 1000).toFixed(3)},`, segmentName(i, type));
  });
  lines.push("#EXT-X-ENDLIST", "");
  return lines.join("\n");
}

/** What the master playlist says about the source when the video is copied. */
export type SourceFacts = {
  codec: string;
  profile: string | null;
  level: number | null;
  width: number | null;
  height: number | null;
  bitDepth: number | null;
  audioCodec: string | null;
  bitrateKbps: number | null;
  /** The video's dynamic range and Dolby Vision base-layer id, for VIDEO-RANGE on a copied stream. */
  hdr?: "sdr" | "hdr10" | "hdr10plus" | "hlg" | "dv" | null;
  dvCompat?: number | null;
};

/** VIDEO-RANGE of a copied stream: Dolby Vision by its base layer (8.4 HLG, 8.2 SDR; 5, 7 and 8.1 PQ). */
function copiedRange(src: SourceFacts): "PQ" | "HLG" | null {
  if (src.hdr === "hlg" || (src.hdr === "dv" && src.dvCompat === 4)) return "HLG";
  if (src.hdr === "dv" && src.dvCompat === 2) return null;
  return src.hdr && src.hdr !== "sdr" ? "PQ" : null;
}

const hex = (n: number) => n.toString(16).padStart(2, "0");
const AVC_PROFILE: Record<string, number> = {
  baseline: 66,
  "constrained baseline": 66,
  main: 77,
  high: 100,
  "high 10": 110,
};

/**
 * The HEVC level an encoder picks for a picture and bitrate (H.265 table A.8, Main tier: luma picture size and peak
 * bitrate), so CODECS says what the stream holds. Saying more refuses the variant on a device that stops below it:
 * Mayday's 3840x1606 transcode is coded at 5.0 and was announced as 5.1, which the A10 iPad refuses
 * (isPlayableExtendedMIMEType L153 no, L150 yes: "no alternates with valid codecs", 6 Dec).
 * Up to 1080p it says 4.1, enough for 60 fps there (every HEVC decoder takes it).
 * ponytail: 4K assumes at most 30 fps (the frame rate is not stored); a 4K50/60 transcode would need 5.1.
 */
const HEVC_LEVELS: [number, number, number][] = [
  [123, 2_228_224, 20_000],
  [150, 8_912_896, 25_000],
  [153, 8_912_896, 40_000],
  [156, 8_912_896, 60_000],
];
export function hevcLevel(width: number, height: number, kbps = 0): number {
  return HEVC_LEVELS.find(([, ps, br]) => width * height <= ps && kbps <= br)?.[0] ?? 180;
}

/** RFC 6381 codec strings. null when unknown: a missing CODECS beats a wrong one (players then probe). */
export function videoCodecString(
  codec: string,
  profile: string | null,
  level: number | null,
  height: number,
  bitDepth: number,
  width?: number | null,
  kbps?: number,
): string | null {
  if (codec === "h264") {
    const p = AVC_PROFILE[(profile ?? "high").toLowerCase()];
    if (!p) return null;
    const l = level ?? (height <= 720 ? 31 : height <= 1080 ? 41 : 51);
    return `avc1.${hex(p)}00${hex(l)}`;
  }
  if (codec === "hevc") {
    // Level as coded (general_level_idc = level × 30); tier Main, no constraint flags beyond B0.
    const l = level ?? hevcLevel(width ?? Math.round((height * 16) / 9), height, kbps);
    return bitDepth > 8 || (profile ?? "").toLowerCase().includes("10") ? `hvc1.2.4.L${l}.B0` : `hvc1.1.6.L${l}.B0`;
  }
  if (codec === "av1") return `av01.0.${height <= 1080 ? "08" : "12"}M.${bitDepth > 8 ? "10" : "08"}`;
  return null;
}

const AUDIO: Record<string, string> = {
  aac: "mp4a.40.2",
  ac3: "ac-3",
  eac3: "ec-3",
  mp3: "mp4a.40.34",
  flac: "fLaC",
  opus: "Opus",
  alac: "alac",
};

/** The one-variant master playlist: BANDWIDTH (peak, bits/s), RESOLUTION and CODECS from the target, or the source when copied. */
export function masterPlaylist(target: Target, src: SourceFacts): string {
  const v = target.video;
  const width = "copy" in v ? src.width : v.width;
  const height = "copy" in v ? src.height : v.height;
  const vCodec =
    "copy" in v
      ? videoCodecString(src.codec, src.profile, src.level, src.height ?? 1080, src.bitDepth ?? 8)
      : videoCodecString(
          v.codec,
          v.codec === "h264" ? "high" : "main",
          null,
          v.height,
          v.hdr ? 10 : 8,
          v.width,
          v.bitrateKbps,
        );
  const a = target.audio;
  const aCodec = "copy" in a ? (src.audioCodec ? AUDIO[src.audioCodec] : undefined) : AUDIO[a.codec];
  const aKbps = "copy" in a ? 0 : a.bitrateKbps;
  // ponytail: a copied stream's peak is unknown without a packet scan; the average plus 50 % stands in for it.
  const kbps = "copy" in v ? Math.round((src.bitrateKbps ?? 8000) * 1.5) : Math.round((v.bitrateKbps + aKbps) * 1.1);
  const attrs = [`BANDWIDTH=${kbps * 1000}`];
  if (width && height) attrs.push(`RESOLUTION=${width}x${height}`);
  if (vCodec && aCodec) attrs.push(`CODECS="${vCodec},${aCodec}"`);
  // A kept HDR (PLAY-9) says its transfer (RFC 8216bis VIDEO-RANGE; Apple's HLS authoring spec wants it for HDR).
  // A copied HDR stream too: without it AVPlayer takes the variant for SDR, and the Apple TV's range matching
  // leaves the TV in SDR.
  const range = "copy" in v ? copiedRange(src) : v.hdr ? (v.hdr === "hlg" ? "HLG" : "PQ") : null;
  if (range) attrs.push(`VIDEO-RANGE=${range}`);
  return ["#EXTM3U", "#EXT-X-INDEPENDENT-SEGMENTS", `#EXT-X-STREAM-INF:${attrs.join(",")}`, "media.m3u8", ""].join(
    "\n",
  );
}
