// Prepared versions (spec.md "Prepared versions", architecture §12): the TV-safe MP4 of a source whose sound a TV
// cannot decode. Pure: what to write and how the result looks to decide(); the queue and the cache are playback.ts'.
import { createHash } from "node:crypto";
import type { Version } from "@catodi/files";
import { videoOf } from "@catodi/playback-decision";
import type { PrepareSpec, SourceVideo } from "@catodi/transcode";

type Stream = Version["streams"][number];

/**
 * Sound every TV the household targets decodes inside MP4 (LG webOS 6.0 and Samsung 2021 format tables): copied.
 * Everything else (DTS, TrueHD, FLAC, PCM, Opus) becomes E-AC-3.
 */
const TV_AUDIO = new Set(["aac", "ac3", "eac3", "mp3"]);
/** E-AC-3 rates: 5.1 at the usual streaming rate, stereo at the usual broadcast one. */
const EAC3_SURROUND = 640;
const EAC3_STEREO = 224;
/** ffprobe's format name for MP4, as the probe of the written file would store it. */
export const MP4 = "mov,mp4,m4a,3gp,3g2,mj2";

/** The probe's video facts as the transcode protocol wants them (HDR10+ travels as its HDR10 base). */
export function sourceVideoOf(video: Stream | undefined): SourceVideo {
  const hdr = video?.hdr && video.hdr !== "sdr" ? (video.hdr === "hdr10plus" ? "hdr10" : video.hdr) : undefined;
  return {
    codec: video?.codec ?? "h264",
    bitDepth: video?.bitDepth ?? 8,
    ...(hdr ? { hdr } : {}),
    ...(video?.dvProfile ? { dvProfile: video.dvProfile } : {}),
    ...(video?.dvCompat !== undefined && video.dvCompat !== null ? { dvCompat: video.dvCompat } : {}),
    interlaced: video?.interlaced ?? false,
    ...(video?.width && video.height ? { width: video.width, height: video.height } : {}),
  };
}

/**
 * Whether an MP4's first bytes (`moov` is up front) hold an empty `hvcC`: a copy of mkvmerge's draft HEVC made by a
 * worker that did not rewrite it yet. Players fail on it.
 */
export function emptyHvcC(head: Buffer): boolean {
  const at = head.indexOf("hvcC");
  return at >= 4 && head.readUInt32BE(at - 4) <= 8;
}

export type Prepared = {
  /** The `derived_file` ID, also the prepared version's ID in decide() and the job's dedupe key. */
  id: string;
  /** The spec without its source path (the server adds it when it queues the job). */
  spec: Omit<PrepareSpec, "source">;
  /** The prepared file as decide() sees it: the source's first video, every sound track as written, MP4. */
  version: Version;
};

/**
 * The audio-only prepared version of a source for sound track `chosen` (its position among the source's audio):
 * video copied, every track a TV lacks to E-AC-3 (at most 5.1), the rest copied, as MP4. The chosen track is written
 * first and is the only default one, because a TV plays a file's own track and has no choice (El Dorado on the C1
 * played its Greek first track under an English menu); the others follow in the source's order. Each chosen track is
 * its own prepared file. Null when every track is TV-safe already, or the file has no video or no sound: nothing a
 * prepared version would change.
 */
export function preparedOf(v: Version, chosen = 0): Prepared | null {
  const video = videoOf(v);
  const audio = v.streams.filter((s) => s.kind === "audio" && !s.external);
  if (!video || !audio.length || audio.length > 16 || audio.every((a) => TV_AUDIO.has(a.codec))) return null;
  const first = audio[chosen] ? chosen : 0;
  const tracks: PrepareSpec["audio"] = audio.map((a, track) => {
    if (TV_AUDIO.has(a.codec)) return { track, copy: true as const };
    const channels = Math.min(6, a.channels ?? 2);
    return { track, codec: "eac3" as const, channels, bitrateKbps: channels > 2 ? EAC3_SURROUND : EAC3_STEREO };
  });
  const order = [first, ...audio.keys()].filter((t, i, all) => all.indexOf(t) === i);
  const spec = {
    kind: "prepare" as const,
    sourceVideo: sourceVideoOf(video),
    video: { copy: true as const },
    audio: order.map((t) => tracks[t] as PrepareSpec["audio"][number]),
    container: "mp4" as const,
  };
  const id = createHash("sha256")
    .update(JSON.stringify([v.id, v.size, spec]))
    .digest("hex");
  // decide() counts tracks by their position in the source (Limits.audioTrack), so the version lists them in the
  // source's order; only the default flag says which one the file plays.
  const written = audio.map((a, i) => {
    const t = tracks[i];
    const flagged = { ...a, default: i === first };
    return t && "codec" in t ? { ...flagged, codec: t.codec, channels: t.channels, profile: null } : flagged;
  });
  // The source's bitrate stays an upper bound: E-AC-3 is never larger than the DTS or TrueHD it replaces.
  return { id, spec, version: { ...v, id, container: MP4, streams: [video, ...written] } };
}
