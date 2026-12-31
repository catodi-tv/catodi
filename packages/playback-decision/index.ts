// The playback decision (spec.md, architecture §12): a pure `decide(versions, deviceProfile, limits)`. W3.1 wrote the
// shapes; `decide` is in decide.ts, the quirks table in quirks.ts, the reason texts in packages/i18n. The contract (packages/contract/video/playback.ts)
// reuses these schemas, so a client sends exactly what `decide` reads.
import { z } from "zod";

// --- What the client can play -------------------------------------------------------------------------------------

/** The same values as the contract's `Platform` (core/common.ts); kept here because packages may not import upward. */
export const DevicePlatform = z.enum(["web", "ios", "tvos", "android", "android-tv", "webos", "tizen", "other"]);
export type DevicePlatform = z.infer<typeof DevicePlatform>;

export const DynamicRange = z.enum(["sdr", "hdr10", "hdr10plus", "hlg", "dv"]);
export type DynamicRange = z.infer<typeof DynamicRange>;

/** One video codec the device decodes, as far as it goes. Codec names as the probe writes them (`h264`, `hevc`, `av1`, `vp9`…). */
export const VideoSupport = z.object({
  codec: z.string().max(40),
  /** Largest frame the decoder takes. */
  maxWidth: z.int().min(16),
  maxHeight: z.int().min(16),
  /** Profiles as the probe writes them (`High`, `Main 10`); absent: any. */
  profiles: z.array(z.string().max(40)).max(20).optional(),
  /** Highest level ×10 as in the bitstream (H.264 5.1 = 51, HEVC 5.1 = 153); absent: any. */
  maxLevel: z.number().optional(),
  bitDepths: z.array(z.int()).min(1).default([8]),
  /** Ranges the device shows correctly; `sdr` only means HDR sources must be tone-mapped. */
  ranges: z.array(DynamicRange).min(1).default(["sdr"]),
  /** Dolby Vision profiles it decodes, with `dv` in ranges. */
  dvProfiles: z.array(z.int()).max(10).optional(),
  /** Interlaced streams play without judder (most TVs; browsers do not). */
  interlaced: z.boolean().default(false),
  /** Played directly only from these containers (a vendor's per-container limit, mostly set by quirks); absent: any. */
  containers: z.array(z.string().max(40)).max(20).optional(),
  /** Sample entries a directly played file may carry (Apple: `hvc1`, not `hev1`); absent: any. */
  tags: z.array(z.string().max(8)).max(10).optional(),
});
export type VideoSupport = z.infer<typeof VideoSupport>;

export const AudioSupport = z.object({
  /** `aac`, `ac3`, `eac3`, `truehd`, `dts`, `flac`, `opus`, `mp3`… as the probe writes them. */
  codec: z.string().max(40),
  maxChannels: z.int().min(1).max(16).default(2),
});
export type AudioSupport = z.infer<typeof AudioSupport>;

/**
 * What a client plays: its runtime probes (Media Capabilities, MSE, ExoPlayer, AVPlayer) as it measured them. The
 * server applies the quirks table for `platform`, `model` and `modelYear` on top before deciding (W3.2), so a client
 * reports what it saw and never patches its own bugs into the profile.
 */
export const DeviceProfile = z.object({
  platform: DevicePlatform,
  /** Vendor model, e.g. `OLED55C1PUB`, `iPhone15,2`; drives the quirks table. */
  model: z.string().max(80).optional(),
  /** webOS and Tizen: the TV's model year (2021 for the C1). */
  modelYear: z.int().min(2010).max(2100).optional(),
  /** OS or browser with version, e.g. `webOS 6.0`, `Chrome 131`. */
  os: z.string().max(80).optional(),
  /** The app's version, as this start runs it (the sign-in's may be older), e.g. `0.0.1`. */
  appVersion: z.string().max(40).optional(),
  /** The exact build: the native build number (TestFlight's, Android's versionCode) or the web bundle's commit. */
  appBuild: z.string().max(80).optional(),
  /** Files it plays directly by range request (`mp4`, `matroska`, `webm`, `mpegts`, `mov`). */
  containers: z.array(z.string().max(40)).max(20),
  /** How it plays HLS: natively (`<video>`, AVPlayer, ExoPlayer) or through MSE (hls.js), and whether fMP4 segments work. */
  hls: z.object({ native: z.boolean(), mse: z.boolean(), fmp4: z.boolean().default(true) }),
  video: z.array(VideoSupport).max(20),
  audio: z.array(AudioSupport).max(20),
  /** The player draws WebVTT side tracks. Image subtitles (PGS, VobSub) are always burned in. */
  webvtt: z.boolean().default(true),
  /** The player draws ASS styling itself (a libass port); else ASS becomes WebVTT and loses its styling. */
  ass: z.boolean().default(false),
  /** The client's own bandwidth estimate; the decision keeps the bitrate under it. */
  bandwidthKbps: z.int().min(0).optional(),
  network: z.enum(["ethernet", "wifi", "cellular", "unknown"]).default("unknown"),
  /** The person's Quality pick (W12.0), a quality class (720: fits 1280 × 720); a higher class is transcoded down. Absent: Auto. */
  maxHeight: z.int().min(144).optional(),
  /**
   * The player refused this playback's file or copied stream on load (before its first frame): the server converts
   * instead (reason `load-failed`), so a retry never hands out the same stream again.
   */
  loadFailed: z.boolean().optional(),
});
export type DeviceProfile = z.infer<typeof DeviceProfile>;

// --- What the server can do ---------------------------------------------------------------------------------------

/** Facts about the household's workers right now (from registrations and self-tests), plus the session's choices. */
export type Limits = {
  /** Video codecs at least one live worker encodes. Empty: no worker, so nothing can be transcoded. */
  encode: ("h264" | "hevc" | "av1")[];
  /** HDR kinds at least one worker tone-maps (a passed self-test case, never assumed). */
  tonemap: ("hdr10" | "hlg" | "dv")[];
  /** Dolby Vision profile 5 tone-mapping passed somewhere (it needs the RPU applied). */
  dv5: boolean;
  /** A worker encodes 10-bit HEVC keeping HDR10 and HLG (PLAY-9, its probe's Main 10 trial); absent: none. */
  hdr?: boolean;
  /** The subtitle the person chose, by index among the version's subtitle streams; null: none. */
  subtitle: { track: number; image: boolean; ass: boolean } | null;
  /** The audio stream the person chose, by index among the version's audio streams. */
  audioTrack: number;
  /**
   * The tallest output the workers encode in real time; absent: no limit. 1080 when only CPU workers run (libx265
   * at 4K is far from real time, W3.10).
   */
  maxHeight?: number;
};

// --- The answer ---------------------------------------------------------------------------------------------------

/**
 * Why a version cannot play as it is. Codes are stable; clients and MCP `playback_diagnose` turn code plus params
 * into plain words (packages/i18n, `playback.reason.<code>`).
 */
export const ReasonCode = z.enum([
  "container", // { container }
  "video-codec", // { codec }
  "video-profile", // { codec, profile }
  "video-level", // { codec, level, max }
  "video-bit-depth", // { bitDepth }
  "video-size", // { width, height, maxWidth, maxHeight }
  "video-range", // { range }: HDR the device cannot show; tone-mapped
  "dv-profile", // { profile }
  "interlaced", // {}: deinterlaced
  "audio-codec", // { codec }
  "audio-channels", // { channels, max }
  "audio-track", // { language }: the chosen sound is not the track a player picks in the file itself
  "bitrate", // { bitrateKbps, maxKbps }
  "quality-cap", // { width, height, max }: the person chose a lower quality class
  "subtitle-burn-in", // { codec }: an image subtitle, or styling the player cannot draw
  "hls-unavailable", // {}: the device plays no HLS, only direct files
  "quirk", // { quirk }: an entry of the quirks table, by its id
  "no-worker", // { need }: no worker can do what is needed (encode or tone-map)
  "dv5-no-worker", // {}: Dolby Vision 5, which neither this device shows nor any worker converts
  "load-failed", // {}: the player refused the direct file or copied stream on load, so it is converted
]);
export type ReasonCode = z.infer<typeof ReasonCode>;

export const Reason = z.object({
  code: ReasonCode,
  params: z.record(z.string(), z.union([z.string(), z.number()])).default({}),
});
export type Reason = z.infer<typeof Reason>;

/**
 * What the worker is asked to make: the video, audio and burn-in parts of the transcode protocol's `TranscodeSpec`
 * (protocols/transcode), field for field. The server adds source, segments and kind.
 */
export const Target = z.object({
  video: z.union([
    z.object({ copy: z.literal(true) }),
    z.object({
      codec: z.enum(["h264", "hevc", "av1"]),
      width: z.int().min(16),
      height: z.int().min(16),
      bitrateKbps: z.int().min(100),
      tonemap: z.boolean(),
      deinterlace: z.boolean(),
      /** The HDR kept (10-bit HEVC, BT.2020, PQ or HLG; PLAY-9); absent: 8-bit SDR. */
      hdr: z.enum(["hdr10", "hlg"]).optional(),
    }),
  ]),
  audio: z.union([
    z.object({ track: z.int().min(0), copy: z.literal(true) }),
    z.object({
      track: z.int().min(0),
      codec: z.enum(["aac", "eac3"]),
      channels: z.int().min(1).max(8),
      bitrateKbps: z.int().min(32),
    }),
  ]),
  burnIn: z.object({ track: z.int().min(0), image: z.boolean() }).optional(),
  segmentType: z.enum(["fmp4", "ts"]),
});
export type Target = z.infer<typeof Target>;

/**
 * `direct-play`: the file by range request. `direct-stream`: HLS with the video copied (only the container and maybe
 * the audio change). `transcode`: the video is encoded. `unsupported`: nothing the household's workers can make plays
 * on this device; `reasons` say why.
 */
export const Mode = z.enum(["direct-play", "direct-stream", "transcode", "unsupported"]);
export type Mode = z.infer<typeof Mode>;

export const Decision = z.object({
  mode: Mode,
  /** The version (`mf_…`) chosen among the copy's versions; null only when `unsupported` and none came close. */
  versionId: z.string().nullable(),
  reasons: z.array(Reason),
  /** With direct-stream and transcode. */
  target: Target.optional(),
});
export type Decision = z.infer<typeof Decision>;

/** What `decide` reads about one version: the stored probe, as core/files keeps it (contract `MediaVersion`). */
export type VersionInput = {
  id: string;
  container: string | null;
  bitrateKbps: number | null;
  /** The chosen sound's position among this version's audio, when it differs from `Limits.audioTrack` (counted on
   *  the first version): another version of a copy may list its tracks in another order. */
  audioTrack?: number;
  /** false: the server has no keyframe index for this file yet, so its video cannot be copied (D19). */
  keyframes?: boolean;
  streams: {
    index: number;
    kind: "video" | "audio" | "subtitle";
    codec: string;
    profile?: string | null;
    level?: number | null;
    width: number | null;
    height: number | null;
    bitDepth: number | null;
    hdr: "sdr" | "hdr10" | "hdr10plus" | "hlg" | "dv" | null;
    dvProfile: number | null;
    /** Dolby Vision base-layer compatibility id: 1 HDR10 (8.1), 2 SDR (8.2), 4 HLG (8.4), 6 HDR10 (7). */
    dvCompat?: number | null;
    /** The video's sample entry (`hvc1`, `hev1`); null or absent when the container has none. */
    codecTag?: string | null;
    channels: number | null;
    interlaced?: boolean;
    external: boolean;
    /** The file's default flag: a player that plays the file itself picks this audio track (else the first). */
    default?: boolean;
    language?: string | null;
  }[];
};

export { decide, dvBase, PICTURES, PLACEBO_MAX_HEIGHT, qualitySteps, videoOf } from "./decide.ts";
export { applyQuirks, QUIRKS, type Quirk } from "./quirks.ts";
