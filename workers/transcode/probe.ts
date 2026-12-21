// The `probe` job: ffprobe's JSON (https://ffmpeg.org/ffprobe.html) turned into the protocol's ProbeResult, so the
// server image needs no ffmpeg (architecture §12).
import type { ProbeResult } from "@catodi/transcode";

export const probeArgv = (ffprobe: string, input: string) => [
  ffprobe,
  "-hide_banner",
  "-v",
  "error",
  "-print_format",
  "json",
  "-show_format",
  "-show_streams",
  "-show_chapters",
  "-i",
  input,
];

type Raw = Record<string, unknown> & {
  tags?: Record<string, string | undefined>;
  disposition?: Record<string, number | undefined>;
  side_data_list?: { side_data_type?: string; dv_profile?: number; dv_bl_signal_compatibility_id?: number }[];
};

const int = (v: unknown) => {
  const n = typeof v === "number" ? v : Number.parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? Math.round(n) : undefined;
};
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const INT4_MAX = 2_147_483_647;
const TYPES = new Set(["video", "audio", "subtitle", "attachment", "data"]);

/** ffprobe's field orders for interlaced video (top or bottom field first, coded either way). */
const FIELDS = new Set(["tt", "bb", "tb", "bt"]);

function hdr(s: Raw): ProbeResult["streams"][number]["hdr"] {
  if (s.side_data_list?.some((d) => d.side_data_type?.startsWith("DOVI"))) return "dv";
  if (s.color_transfer === "smpte2084") return "hdr10";
  if (s.color_transfer === "arib-std-b67") return "hlg";
  return undefined;
}

export function parseProbe(input: object): ProbeResult {
  const json = input as { format?: Raw; streams?: Raw[]; chapters?: Raw[] };
  const f = json.format ?? {};
  const seconds = Number.parseFloat(String(f.duration ?? ""));
  const durationMs = Number.isFinite(seconds) ? Math.round(seconds * 1000) : null;
  return {
    container: str(f.format_name) ?? "unknown",
    durationMs,
    sizeBytes: int(f.size) ?? null,
    bitrate: int(f.bit_rate) ?? null,
    chapters: (json.chapters ?? [])
      .flatMap((c) => {
        const from = Number.parseFloat(String(c.start_time ?? ""));
        const to = Number.parseFloat(String(c.end_time ?? ""));
        // Untrusted file: clamp the start at 0 (edit lists give negative starts), cap an end past the duration (an unset NOPTS end reads as ~9.2e12 ms),
        // drop what still does not fit the int4 columns.
        const startMs = Math.max(0, Math.round(from * 1000));
        const endMs = Math.min(Math.round(to * 1000), durationMs ?? Number.POSITIVE_INFINITY);
        return startMs <= INT4_MAX && endMs <= INT4_MAX && endMs > startMs
          ? [{ startMs, endMs, title: (c.tags?.title ?? "").trim().slice(0, 200) }]
          : [];
      })
      .slice(0, 1000),
    streams: (json.streams ?? []).map((s) => {
      const type = (TYPES.has(String(s.codec_type)) ? s.codec_type : "data") as ProbeResult["streams"][number]["type"];
      const depth = int(s.bits_per_raw_sample) ?? int(/p(\d+)(le|be)?$/.exec(String(s.pix_fmt ?? ""))?.[1]);
      const lang = s.tags?.language;
      const level = int(s.level);
      const dv = s.side_data_list?.find((d) => d.side_data_type?.startsWith("DOVI"));
      return {
        index: int(s.index) ?? 0,
        type,
        codec: str(s.codec_name) ?? null,
        ...(str(s.profile) ? { profile: str(s.profile) } : {}),
        ...(type === "video" && level !== undefined && level > 0 ? { level } : {}),
        ...(type === "video" ? { bitDepth: depth ?? 8, width: int(s.width), height: int(s.height), hdr: hdr(s) } : {}),
        ...(type === "video" && FIELDS.has(String(s.field_order)) ? { interlaced: true } : {}),
        ...(dv?.dv_profile !== undefined ? { dvProfile: dv.dv_profile } : {}),
        ...(dv?.dv_bl_signal_compatibility_id !== undefined ? { dvCompat: dv.dv_bl_signal_compatibility_id } : {}),
        // A FourCC only (`hvc1`, `hev1`): Matroska shows `[0][0][0][0]`.
        ...(type === "video" && /^[a-z0-9]{4}$/i.test(String(s.codec_tag_string))
          ? { codecTag: String(s.codec_tag_string) }
          : {}),
        ...(type === "audio" ? { channels: int(s.channels) } : {}),
        // Untagged stays unknown, never guessed (Matroska's default would say English).
        ...(lang && lang !== "und" ? { language: lang } : {}),
        ...(s.tags?.title ? { title: s.tags.title } : {}),
        default: s.disposition?.default === 1,
        forced: s.disposition?.forced === 1,
        hearingImpaired: s.disposition?.hearing_impaired === 1,
      };
    }),
  };
}

/**
 * The `keyframes` job (D19): every packet of the first video stream with its key flag, as CSV, and the container's
 * start time. Packets, not frames: no decoding, so a 2 h remux takes about as long as reading it.
 */
export const keyframesArgv = (ffprobe: string, input: string) => [
  ffprobe,
  "-hide_banner",
  "-v",
  "error",
  "-select_streams",
  "V:0",
  "-show_entries",
  "packet=pts_time,dts_time,flags:format=start_time",
  "-of",
  "csv=p=0",
  "-i",
  input,
];

/**
 * The packet scan of `seconds` only (from the start, or from the keyframe before `atS`), with the duration: what the
 * index is checked against (`trustIndex`). Reads about `seconds` of the file instead of all of it.
 */
export const keyframesWindowArgv = (ffprobe: string, input: string, atS = 0, seconds = WINDOW_S) => [
  ffprobe,
  ...["-hide_banner", "-v", "error", "-select_streams", "V:0", "-read_intervals", `${atS || ""}%+${seconds}`],
  ...["-show_entries", "packet=pts_time,dts_time,flags:format=start_time,duration", "-of", "csv=p=0", "-i", input],
];
export const WINDOW_S = 10;

/** `pts,dts,flags` lines and one `start[,duration]` line → keyframe times in ms from the start, ascending, unique. */
export function parseKeyframes(csv: string): number[] {
  const keys: number[] = [];
  let start = 0;
  for (const line of csv.split("\n")) {
    const f = line.trim().split(",");
    if (f.length < 3 && f[0]) start = Number.parseFloat(f[0]) || 0;
    else if (f.length >= 3 && f[2]?.startsWith("K")) {
      const t = Number.parseFloat(f[0] === "N/A" ? (f[1] ?? "") : (f[0] ?? ""));
      if (Number.isFinite(t)) keys.push(t);
    }
  }
  const ms = keys.map((t) => Math.max(0, Math.round((t - start) * 1000))).sort((a, b) => a - b);
  return ms.filter((t, i) => i === 0 || t !== ms[i - 1]);
}

/** The `start,duration` line of `keyframesWindowArgv`'s output: the duration in ms, null when unknown. */
export function windowDurationMs(csv: string): number | null {
  for (const line of csv.split("\n")) {
    const f = line.trim().split(",");
    if (f.length === 2) {
      const d = Number.parseFloat(f[1] ?? "");
      return Number.isFinite(d) ? Math.round(d * 1000) : null;
    }
  }
  return null;
}

/** Index times in seconds → ms from the container's start, as `parseKeyframes` gives them. */
export const indexMs = (times: number[], startS: number) => {
  const ms = times.map((t) => Math.max(0, Math.round((t - startS) * 1000)));
  return ms.filter((t, i) => i === 0 || t !== ms[i - 1]);
};

/** The longest stretch without a keyframe the index may have; a longer one is read as a sparse index (§4.1). */
export const MAX_GAP_MS = 12_000;

/**
 * Whether the index's list can stand in for the packet scan. A copied video is cut at every keyframe (D19), so a
 * time that is not a keyframe breaks playback: in doubt, the scan. The list must be complete, every gap at most
 * `MAX_GAP_MS` to the known end, and between the first and last keyframe of each scanned window (the start, and one
 * in the middle) equal the scan exactly: a muxer that indexes only some keyframes, or blocks that are not, shows there.
 * A `complete` index (MP4 sample tables list every sync sample) may have longer gaps: those are long GOPs.
 */
export function trustIndex(index: number[], windows: number[][], durationMs: number | null, complete = false): boolean {
  if (!windows.length || !index.length || (!complete && !dense(index, durationMs))) return false;
  return windows.every((w) => {
    const first = w[0];
    const last = w.at(-1);
    if (first === undefined || last === undefined) return false;
    const part = index.filter((t) => t >= first && t <= last);
    return part.length === w.length && part.every((t, i) => t === w[i]);
  });
}
/** A non-empty list with no gap over `MAX_GAP_MS` from the start to the known end. */
export function dense(index: number[], durationMs: number | null): boolean {
  if (!index.length || durationMs === null) return false;
  let prev = 0;
  for (const t of [...index, durationMs]) {
    if (t - prev > MAX_GAP_MS) return false;
    prev = Math.max(prev, t);
  }
  return true;
}

/** Files at least this long get the second window, in the middle. */
export const MID_WINDOW_FROM_MS = 60_000;
