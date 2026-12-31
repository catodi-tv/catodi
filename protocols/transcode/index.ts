// The transcode worker protocol (architecture §12), version 2: what a worker and the server send each other under
// /api/v1/workers/*. Both sides parse every body with these schemas. See spec.md for the calls and their order.
import { z } from "zod";
import { GoldenCaseId } from "./golden.ts";

export { EXPECTED, GOLDEN, type GoldenCase, GoldenCaseId } from "./golden.ts";

/** Raised only by a breaking change. Server and worker must match exactly (no ranges before v1, principle 5). */
export const PROTOCOL = 3;

/**
 * Job kinds a worker can claim. The server queues them as `transcode.<kind>`. `subtitles` extracts text subtitle
 * tracks to WebVTT ahead of playback; `keyframes` lists the video's keyframe times from the container index (D19),
 * `keyframes-scan` from a scan of the whole file when the index is not usable; `fingerprint` hashes the
 * audio at the start and end of an episode for its intro and credits markers (W6.11).
 */
export const JobKind = z.enum([
  "live",
  "prepare",
  "trickplay",
  "subtitles",
  "probe",
  "keyframes",
  "keyframes-scan",
  "fingerprint",
  "frame",
  "selftest",
  "repack",
]);
export type JobKind = z.infer<typeof JobKind>;

export const Backend = z.enum(["cpu", "vaapi", "qsv", "nvenc", "videotoolbox"]);
export type Backend = z.infer<typeof Backend>;

/** Video codecs a worker may be asked to encode. */
export const VideoCodec = z.enum(["h264", "hevc", "av1"]);
export type VideoCodec = z.infer<typeof VideoCodec>;

/** HDR kinds as the probe names them; absent means SDR. */
export const HdrKind = z.enum(["hdr10", "hlg", "dv"]);
export type HdrKind = z.infer<typeof HdrKind>;

/** What a worker reports at registration; ends up in every playback report it touches. */
export const Capabilities = z.object({
  backend: Backend,
  host: z.string().max(200),
  /** `ffmpeg -version`, first line. */
  ffmpeg: z.string().max(300),
  /** `/dev/dri/renderD129`, a GPU name, or absent for CPU. */
  device: z.string().max(200).optional(),
  driver: z.string().max(200).optional(),
  kinds: z.array(JobKind).min(1),
  /** Capacity in units; a claim sends how many are free. */
  units: z.int().min(1).max(64),
  /** From the capability probe: codecs this backend encodes. Absent until the worker probes (M3, W3.3). */
  encode: z.array(VideoCodec).optional(),
  /** HDR kinds this backend tone-maps to SDR; set only from a passed self-test case, never assumed. */
  tonemap: z.array(HdrKind).optional(),
  /**
   * Codecs this backend encodes as 10-bit with the HDR10 or HLG colour kept (PLAY-9), from the probe's Main 10 trial.
   * Absent: none, so every HDR transcode on it is tone-mapped.
   */
  encodeHdr: z.array(VideoCodec).optional(),
  /** Hard cap on parallel encode sessions (NVENC), from the probe. Absent: no cap beyond `units`. */
  sessionCap: z.int().min(1).max(64).optional(),
});
export type Capabilities = z.infer<typeof Capabilities>;

/** The tallest video a CPU worker encodes: libx264 does 1080p in real time on a few cores, libx265 4K nowhere near (W3.10). */
export const CPU_MAX_HEIGHT = 1080;

// --- Enrolment (device-code style, RFC 8628 shape) and the same-host join token -----------------------------------

export const EnrolStart = z.object({ name: z.string().min(1).max(80) });
export const Enrolment = z.object({
  /** Secret, kept by the worker to poll with. */
  deviceCode: z.string(),
  /** `1234 5678`: shown in the worker's log, approved by an admin (MCP `worker_enrol`). */
  userCode: z.string(),
  expiresInS: z.int(),
  intervalS: z.int(),
});
export const EnrolPoll = z.object({ deviceCode: z.string().min(1).max(200) });
/** 200 with `token` once approved (shown once), 202 with `pending` until then. */
export const EnrolToken = z.union([z.object({ token: z.string() }), z.object({ pending: z.literal(true) })]);

// --- Registration and claims ---------------------------------------------------------------------------------------

export const Register = z.object({
  /** The worker build, e.g. `0.1.0`. */
  version: z.string().max(40),
  protocol: z.int(),
  /** Unique per worker under one token, e.g. the host name plus the render node. */
  name: z.string().min(1).max(80),
  capabilities: Capabilities,
  /** Writes outputs into the shared cache volume instead of uploading them. */
  sameHost: z.boolean().default(false),
});
export const Registered = z.object({ workerId: z.string(), protocol: z.int() });

export const ClaimRequest = z.object({
  freeUnits: z.int().min(0),
  kinds: z.array(JobKind),
  /**
   * Every job the worker runs right now: never handed to it again, even with their lease expired (an event-loop
   * stall longer than the lease while this claim waited); its heartbeats renew them when it comes back. A running job
   * claimed by it but not listed is one it lost (an aborted long poll's answer, a restart): handed back at once.
   */
  holding: z.array(z.string().max(40)).max(256).default([]),
  /**
   * How many attempts of each self-tuned kind the worker runs at once right now (workers/transcode/tune.ts): the
   * server keeps about that many queued for it (video.playback's sprite backfill) and shows it on the worker list.
   */
  parallel: z.partialRecord(JobKind, z.int().min(0).max(256)).optional(),
  /** Memory in use as a percentage of the worker's container limit (the tuner's reading); absent without a limit. */
  memoryPct: z.int().min(0).max(1000).optional(),
});

/**
 * Where the input is: the server's absolute path (the worker maps it onto its own read-only media mount), and for a
 * worker on another machine the signed path on the server (`/s/…`) it reads the file from by range without that mount.
 */
export const Source = z.object({ path: z.string().min(1), url: z.string().startsWith("/s/").optional() });
export type Source = z.infer<typeof Source>;

/** Every file a job reads, in a fixed order: the server numbers them in the URLs it signs. */
export function sourcesOf(spec: JobSpec): Source[] {
  switch (spec.kind) {
    case "live":
      return [spec.source, ...(spec.burnIn?.source ? [spec.burnIn.source] : [])];
    case "subtitles":
      return [spec.source, ...spec.sidecars.map((s) => s.source)];
    case "selftest":
      return spec.cases.flatMap((c) => c.source ?? []);
    default:
      return [spec.source];
  }
}

/** What the server's probe knows about the source's video, so the worker picks a decoder and filters without probing again. */
export const SourceVideo = z.object({
  codec: z.string().max(40),
  bitDepth: z.int().min(8).max(16).default(8),
  hdr: HdrKind.optional(),
  /** Dolby Vision profile (5, 7, 8…), only with `hdr: "dv"`. */
  dvProfile: z.int().optional(),
  /** Dolby Vision base-layer compatibility id (1 HDR10, 2 SDR, 4 HLG, 6 HDR10 Blu-ray; 0 none): 8.4 is an HLG base. */
  dvCompat: z.int().optional(),
  interlaced: z.boolean().default(false),
  /** Stored size: an image subtitle's canvas maps onto it, so a cropped film's picture subtitles keep their shape. */
  width: z.int().min(1).optional(),
  height: z.int().min(1).optional(),
});
export type SourceVideo = z.infer<typeof SourceVideo>;

export const ProbeSpec = z.object({ kind: z.literal("probe"), source: Source });

/** The first video stream's keyframe times (container index, else packet flags), so a copied video gets a keyframe-exact playlist (D19). */
export const KeyframesSpec = z.object({ kind: z.literal("keyframes"), source: Source });

/**
 * Specs say what, workers decide how (`buildArgv`). `live` serves a playback session as HLS segments; a whole
 * version written ahead for a download is `PrepareSpec`. The video, audio and burn-in parts are exactly what `decide()` returns as its target
 * (`packages/playback-decision`); the server adds source, segments and kind.
 */
export const TranscodeSpec = z.object({
  kind: z.literal("live"),
  source: Source,
  /** Absent: the worker decodes in software and treats the source as 8-bit SDR. The server always sends it. */
  sourceVideo: SourceVideo.optional(),
  video: z.union([
    /** Direct stream: the video is copied, only the container (and maybe the audio) changes. */
    z.object({ copy: z.literal(true) }),
    z.object({
      codec: VideoCodec,
      width: z.int().min(16),
      height: z.int().min(16),
      bitrateKbps: z.int().min(100),
      /** Tone-map HDR (the source's `sourceVideo.hdr`) to SDR BT.709. */
      tonemap: z.boolean().default(false),
      /**
       * Keep the source's HDR (PLAY-9): 10-bit HEVC Main 10, BT.2020 with the PQ (`hdr10`) or HLG transfer. Only with
       * `codec: "hevc"` and `tonemap: false`; absent: 8-bit SDR BT.709.
       */
      hdr: z.enum(["hdr10", "hlg"]).optional(),
      deinterlace: z.boolean().default(false),
    }),
  ]),
  audio: z.union([
    z.object({
      /** Index among the source's audio streams. */
      track: z.int().min(0),
      copy: z.literal(true),
    }),
    z.object({
      track: z.int().min(0),
      codec: z.enum(["aac", "eac3"]),
      channels: z.int().min(1).max(8),
      bitrateKbps: z.int().min(32),
    }),
  ]),
  /**
   * A subtitle to burn in: index among the source's subtitle streams; `image` for PGS or VobSub, else text (ASS, SRT).
   * A sidecar file (`.srt`, `.sup`, PLAY-14) is `source`, with `track` 0 among its own streams.
   */
  burnIn: z
    .object({
      track: z.int().min(0),
      image: z.boolean(),
      source: Source.optional(),
      /**
       * A PGS canvas in the stored picture's pixels: the disc's 16:9 frame around it (decision 29). ffmpeg learns a
       * PGS track's size only from its first picture, often past its probe, and then drew it onto the video's size.
       */
      canvas: z.object({ width: z.int().min(1), height: z.int().min(1) }).optional(),
    })
    .optional(),
  /** HLS: `segmentS` seconds each, starting at segment `startSegment` (a far seek restarts here). */
  segmentS: z.int().min(1).max(10).default(6),
  /**
   * Copied video only (D19): the source's keyframe times (`KeyframesResult`). Segment n is the n-th GOP, from
   * `cuts[n]` (0 for the first) to `cuts[n + 1]`; `startSegment` and `restartAt` index this list, `segmentS` is unused.
   */
  cuts: z.array(z.int().min(0)).max(200_000).optional(),
  startSegment: z.int().min(0).default(0),
  /** CMAF/fMP4; MPEG-TS only as the fallback profile. */
  segmentType: z.enum(["fmp4", "ts"]).default("fmp4"),
  /** The person's audio offset for this title on this device (W8.3): positive plays the sound later. */
  audioOffsetMs: z.int().min(-2000).max(2000).default(0),
});

/** Scrubbing previews: one JPEG frame every `intervalS`, `cols` × `rows` per sprite sheet `sprite_00000.jpg`, …. */
export const TrickplaySpec = z.object({
  kind: z.literal("trickplay"),
  source: Source,
  sourceVideo: SourceVideo.optional(),
  intervalS: z.int().min(1).max(60).default(10),
  /** Frame width; the height keeps the aspect ratio, rounded to even. */
  width: z.int().min(64).max(640).default(320),
  cols: z.int().min(1).max(20).default(10),
  rows: z.int().min(1).max(20).default(10),
  /**
   * The file's keyframe times when the server has them (`KeyframesResult`, ms from the start): Matroska Cues with a
   * gap over 12 s may list only some keyframes, and this list says which are real. Without it such a file fails with
   * `trickplay.needs-keyframes`, and the server queues it again once the keyframes scan stored them.
   */
  keyframesMs: z.array(z.int().min(0)).max(200_000).optional(),
  /** The keyframes scan failed for good: such Cues are read as a whole file instead of waiting for its list. */
  fullRead: z.literal(true).optional(),
});

/**
 * Text subtitle tracks to WebVTT, ahead of playback: one output `sub_<track>.vtt` per track. `tracks` are indexes
 * among the source's subtitle streams. `sidecars` are text subtitle files next to the video (`.srt`, `.vtt`, `.ass`;
 * PLAY-14), each converted whole to `sub_<track>.vtt`, `track` being its index among the version's subtitle streams
 * (sidecars count on after the embedded ones). Image subtitles (PGS, VobSub) are never extracted; they are burned in.
 */
export const SubtitlesSpec = z
  .object({
    kind: z.literal("subtitles"),
    source: Source,
    tracks: z.array(z.int().min(0)).max(100).default([]),
    sidecars: z
      .array(z.object({ track: z.int().min(0), source: Source }))
      .max(100)
      .default([]),
  })
  .refine((s) => s.tracks.length + s.sidecars.length > 0, "at least one track or sidecar");

export const SelftestSpec = z.object({
  kind: z.literal("selftest"),
  /** Golden-set cases (`golden.ts`) to run. `source` overrides the generated input; cases that need one are skipped without it. */
  cases: z.array(z.object({ id: GoldenCaseId, source: Source.optional() })).min(1),
});

/**
 * A whole version as one progressive MP4 (`prepared.mp4`, `+faststart`): an offline download
 * (products/video/downloads/spec.md) or a TV-safe prepared version (video copied, sound to E-AC-3; video.playback).
 * Several audio tracks, the first one default; no subtitles (they travel as WebVTT from `subtitles` jobs) and no
 * burn-in. Protocol 2 (W5.5); up to 16 tracks since W6.10 (a prepared version keeps every track of the source). Heartbeats carry `progress` in seconds written
 * of the source's; the job completes without a result (the server reads the file's size).
 */
export const PrepareSpec = z.object({
  kind: z.literal("prepare"),
  source: Source,
  sourceVideo: SourceVideo.optional(),
  video: TranscodeSpec.shape.video,
  audio: z
    .array(TranscodeSpec.shape.audio)
    .min(1)
    .max(16)
    .refine((a) => new Set(a.map((t) => t.track)).size === a.length, "each source track once"),
  container: z.literal("mp4"),
});
export type PrepareSpec = z.infer<typeof PrepareSpec>;

/**
 * Audio fingerprints of an episode's start and end (products/video/markers/spec.md): the first `headS` seconds and
 * the last `tailS` of audio track `track`, decoded to mono at packages/fingerprint's rate and hashed there. Protocol
 * 2: older workers never claim the kind (they do not register it).
 */
export const FingerprintSpec = z.object({
  kind: z.literal("fingerprint"),
  source: Source,
  /** Index among the source's audio streams. */
  track: z.int().min(0).default(0),
  headS: z.int().min(30).max(1800).default(300),
  tailS: z.int().min(30).max(1800).default(180),
});
export type FingerprintSpec = z.infer<typeof FingerprintSpec>;

/**
 * The stretches a fingerprint job hashes: the head from 0 and the tail up to the end, each at most half the
 * episode, so on a short episode the head never reaches the credits and the tail never reaches the intro. With no
 * known duration the tail is empty (it would copy the start).
 */
export function fingerprintWindows(durationS: number, headS: number, tailS: number) {
  if (!(durationS > 0)) return { headS, tailFromS: 0, tailS: 0 };
  const tailFromS = Math.max(durationS - tailS, durationS / 2);
  return { headS: Math.min(headS, durationS / 2), tailFromS, tailS: durationS - tailFromS };
}

/**
 * One JPEG frame at `atS` (`frame.jpg`, `width` wide, the source's ratio): the picture a Continue watching card
 * shows. Protocol 2: older workers never claim the kind.
 */
export const FrameSpec = z.object({
  kind: z.literal("frame"),
  source: Source,
  atS: z.int().min(0),
  width: z.int().min(64).max(1280).default(480),
});
export type FrameSpec = z.infer<typeof FrameSpec>;

/**
 * One film of a Blu-ray disc image as one MKV, `repacked.mkv`, nothing re-encoded (PCM sound becomes FLAC: Matroska
 * cannot hold Blu-ray's). Only a same-host worker gets it: ffmpeg reads a disc from a local path, and the file is as
 * large as the film.
 */
export const RepackSpec = z.object({
  kind: z.literal("repack"),
  source: Source,
  /** The disc's playlist: `800` for `00800.mpls`. */
  playlist: z.int().min(0).max(99_999),
  /** How long the playlist runs; the file must come out as long. */
  durationS: z.number().positive(),
  /** The tracks to copy, in the order of the disc's own list, by their number in its streams (MPEG-TS PID). */
  tracks: z
    .array(
      z.object({
        pid: z.int().min(0).max(0x1fff),
        kind: z.enum(["video", "audio", "subtitle"]),
        /** ISO 639-2. */
        lang: z
          .string()
          .regex(/^[a-z]{3}$/)
          .nullable(),
        pcm: z.boolean(),
      }),
    )
    .min(1)
    .max(100),
});
export type RepackSpec = z.infer<typeof RepackSpec>;
/** The file a `repack` attempt leaves in its output folder. */
export const REPACKED = "repacked.mkv";

export const JobSpec = z.discriminatedUnion("kind", [
  ProbeSpec,
  KeyframesSpec,
  TranscodeSpec,
  PrepareSpec,
  TrickplaySpec,
  SubtitlesSpec,
  FingerprintSpec,
  FrameSpec,
  RepackSpec,
  SelftestSpec,
]);
export type JobSpec = z.infer<typeof JobSpec>;
export type TranscodeSpec = z.infer<typeof TranscodeSpec>;
export type TrickplaySpec = z.infer<typeof TrickplaySpec>;
export type SubtitlesSpec = z.infer<typeof SubtitlesSpec>;
export type SelftestSpec = z.infer<typeof SelftestSpec>;
export type KeyframesSpec = z.infer<typeof KeyframesSpec>;

export const ClaimedJob = z.object({
  jobId: z.string(),
  /** Fences every later call: a stale attempt gets 409. */
  attempt: z.int().min(1),
  kind: JobKind,
  spec: JobSpec,
  /** Heartbeat well inside this (every third of it). */
  leaseMs: z.int(),
});
export type ClaimedJob = z.infer<typeof ClaimedJob>;

// --- During an attempt ---------------------------------------------------------------------------------------------

export const STDERR_LINES = 200;
export const STDERR_BYTES = 64 * 1024;

/** What ffmpeg did: the exact argv, how it ended, the end of its stderr. The server masks tokens before storing. */
export const Capture = z.object({
  argv: z.array(z.string().max(4096)).max(400),
  /** null while the tool still runs (a capture sent with a heartbeat) or when it was killed by a signal. */
  exitCode: z.int().nullable(),
  signal: z.string().max(20).nullable(),
  stderrTail: z.string().max(STDERR_BYTES),
  durationMs: z.int().min(0),
});
export type Capture = z.infer<typeof Capture>;

export const Heartbeat = z.object({
  progress: z.object({ done: z.number(), total: z.number() }).optional(),
  /** Live: the highest segment number written so far (same-host workers write without uploading). */
  lastSegment: z.int().min(0).optional(),
  /** Sent once, with the first heartbeat after an answer asked for `capture`; the tool keeps running. */
  capture: Capture.optional(),
  /** The worst event-loop stall of the worker since its last heartbeat, when one reached 500 ms (the server logs it). */
  stalledMs: z.int().min(0).optional(),
});
export const HeartbeatAnswer = z.object({
  leaseUntil: z.string(),
  cancel: z.boolean(),
  /**
   * Send a capture: with the next heartbeat while the tool runs (live jobs rarely complete), else with `complete`.
   * Set when a stall, a player error or a "report a problem" tap happened.
   */
  capture: z.boolean().optional(),
  /** Live jobs: true pauses ffmpeg (SIGSTOP) while far ahead of the player, false resumes it; absent keeps the state. */
  throttle: z.boolean().optional(),
  /**
   * Live jobs: stop ffmpeg and start it again at this segment, in the same attempt and output folder (a far seek).
   * Segments already written stay. Sent once; the next answers omit it.
   */
  restartAt: z.int().min(0).optional(),
});

export const Complete = z.object({ result: z.unknown().optional(), capture: Capture.optional() });
export const Fail = z.object({
  /** `<area>.<kebab>`, e.g. `probe.unreadable`. */
  code: z.string().max(80),
  message: z.string().max(2000),
  retryable: z.boolean(),
  capture: Capture.optional(),
});

/** Output names: `init.mp4`, `seg_00042.m4s` (or `.ts`), `prepared.mp4`, `sprite_00000.jpg`, `sub_2.vtt`. No paths. */
export const OUTPUT_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/;

// --- Results ---------------------------------------------------------------------------------------------------------

export const Stream = z.object({
  index: z.int(),
  type: z.enum(["video", "audio", "subtitle", "attachment", "data"]),
  codec: z.string().nullable(),
  profile: z.string().optional(),
  level: z.number().optional(),
  bitDepth: z.int().optional(),
  width: z.int().optional(),
  height: z.int().optional(),
  /** `hdr10`, `hlg`, `dv` or absent for SDR. */
  hdr: z.enum(["hdr10", "hlg", "dv"]).optional(),
  /** Dolby Vision profile (5, 7, 8…) from the DOVI configuration record. */
  dvProfile: z.int().optional(),
  /** Its base-layer compatibility id (`dv_bl_signal_compatibility_id`): 8.1 is 1 (HDR10), 8.4 is 4 (HLG). */
  dvCompat: z.int().optional(),
  /** The sample entry / FourCC (`hvc1`, `hev1`, `avc1`); absent when the container has none (Matroska). */
  codecTag: z.string().max(8).optional(),
  channels: z.int().optional(),
  /** As tagged in the file; absent when untagged (never guessed). */
  language: z.string().optional(),
  title: z.string().optional(),
  default: z.boolean(),
  forced: z.boolean(),
  /** Video coded as fields (ffprobe's field order tt, bb, tb or bt); absent for progressive or unknown. */
  interlaced: z.boolean().optional(),
  /** SDH: the hearing-impaired disposition. */
  hearingImpaired: z.boolean().default(false),
});
/** One of the file's own chapters (W10.5): where it starts and ends, and its name (empty when it has none). */
export const Chapter = z.object({
  startMs: z.int().min(0).max(2_147_483_647),
  endMs: z.int().min(0).max(2_147_483_647),
  title: z.string().max(200),
});
export const ProbeResult = z.object({
  container: z.string(),
  durationMs: z.int().nullable(),
  sizeBytes: z.int().nullable(),
  bitrate: z.int().nullable(),
  streams: z.array(Stream),
  /** Older cache entries and results have none. */
  chapters: z.array(Chapter).max(1000).default([]),
});
export type ProbeResult = z.infer<typeof ProbeResult>;

/**
 * A `keyframes` or `keyframes-scan` job completes with this: the first video stream's keyframe times in ms from the
 * container's start (as `-ss` counts), ascending; empty when the file has no video. `needsScan`: the container index
 * is missing or incomplete, so the server queues `keyframes-scan` (the whole file, one at a time per worker).
 */
export const KeyframesResult = z.object({
  timesMs: z.array(z.int().min(0)).max(200_000),
  needsScan: z.literal(true).optional(),
});
export type KeyframesResult = z.infer<typeof KeyframesResult>;

const Hash = z
  .int()
  .min(-(2 ** 31))
  .max(2 ** 31 - 1);
/**
 * A `fingerprint` job completes with this: one hash per frame (packages/fingerprint) of the head and of the tail,
 * the tail's first frame `tailStartMs` into the file. A file shorter than head plus tail has overlapping parts.
 */
export const FingerprintResult = z.object({
  head: z.array(Hash).max(100_000),
  tail: z.array(Hash).max(100_000),
  tailStartMs: z.int().min(0),
  durationMs: z.int().min(0),
});
export type FingerprintResult = z.infer<typeof FingerprintResult>;

/** A `trickplay` job completes with this; the sprites are its outputs `sprite_00000.jpg` … in order. */
export const TrickplayResult = z.object({
  intervalMs: z.int().min(1),
  width: z.int().min(1),
  height: z.int().min(1),
  cols: z.int().min(1),
  rows: z.int().min(1),
  /** Frames in all; the last sheet may be partly filled. */
  frames: z.int().min(0),
  sprites: z.int().min(0),
});
export type TrickplayResult = z.infer<typeof TrickplayResult>;

/** A `subtitles` job completes with one entry per asked track; a track that failed is left out and named in `failed`. */
export const SubtitlesResult = z.object({
  tracks: z.array(z.object({ track: z.int().min(0), output: z.string().regex(OUTPUT_NAME), cues: z.int().min(0) })),
  failed: z.array(z.object({ track: z.int().min(0), code: z.string().max(80) })).default([]),
});
export type SubtitlesResult = z.infer<typeof SubtitlesResult>;

/**
 * `pass`: output checked (codec, colour, duration, SSIM). `fail`: ran but the check or ffmpeg failed. `unsupported`:
 * this backend refuses the case on purpose (`buildArgv` threw `transcode.unsupported`). `skipped`: the case needs a
 * real source and none was given.
 */
export const CaseOutcome = z.enum(["pass", "fail", "unsupported", "skipped"]);
export type CaseOutcome = z.infer<typeof CaseOutcome>;

export const SelftestResult = z.object({
  backend: Backend,
  ffmpeg: z.string().max(300),
  cases: z.array(
    z.object({
      id: GoldenCaseId,
      outcome: CaseOutcome,
      /** SSIM (All) of the output against the reference, when the case checks it. */
      ssim: z.number().min(0).max(1).optional(),
      /** Encode speed as a multiple of real time; the server derives capacity units from it. */
      speed: z.number().min(0).optional(),
      durationMs: z.int().min(0),
      /** Why it failed or is unsupported: `<area>.<kebab>`. */
      code: z.string().max(80).optional(),
      capture: Capture.optional(),
    }),
  ),
});
export type SelftestResult = z.infer<typeof SelftestResult>;

/**
 * Where an attempt's outputs live in the cache volume, one folder per attempt so a stale attempt never mixes in. The
 * server writes uploads here; a same-host worker writes here directly.
 */
export const outputDir = (cache: string, jobId: string, attempt: number) =>
  `${cache.replace(/\/+$/, "")}/jobs/${jobId}/a${attempt}`;
