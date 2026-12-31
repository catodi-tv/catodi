// video.playback (spec.md): playback sessions around decide(), the HLS origin over the transcode cache, direct play
// by range, steering of live jobs (wait, restartAt, throttle, capture) and now playing.
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { exists } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Audit } from "@catodi/audit";
import { defineActivity } from "@catodi/audit";
import { refused as formatRefused } from "@catodi/client/playback";
import type { playback as contract } from "@catodi/contract";
import { CUT_OFF, cutOff, type Library, mediaFile, mediaStream, type Version } from "@catodi/files";
import { newId } from "@catodi/ids";
import type { Jobs } from "@catodi/jobs";
import { BACKGROUND, job as jobTable } from "@catodi/jobs";
import type { SteerAnswer } from "@catodi/jobs/workers";
import { defineError, type Logger, Problem, problemResponse, rangeResponse } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events } from "@catodi/kernel/events";
import { baseCode, isUntagged } from "@catodi/lang";
import {
  type Decision,
  type DevicePlatform,
  type DeviceProfile,
  dvBase,
  type Limits,
  PICTURES,
  PLACEBO_MAX_HEIGHT,
  qualitySteps,
  decide as realDecide,
  type Target,
  videoOf,
} from "@catodi/playback-decision";
import type { Share } from "@catodi/share";
import {
  CPU_MAX_HEIGHT,
  KeyframesResult,
  outputDir,
  type PrepareSpec,
  ProbeResult,
  type SubtitlesResult,
  type TranscodeSpec,
  type TrickplayResult,
} from "@catodi/transcode";
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { catalogErrors, type Viewer } from "../catalog/index.ts";
import { ANALYSIS_KINDS, createAnalysisCache } from "./analysis.ts";
import { type DiskFacts, evict, freeUp, mimeOf, missingBytes } from "./disk.ts";
import {
  gopTimeline,
  gridTimeline,
  masterPlaylist,
  mediaPlaylist,
  SEGMENT,
  SEGMENT_S,
  type SourceFacts,
  segmentAt,
  segmentName,
  startOf,
  type Timeline,
} from "./hls.ts";
import { backfillOrder, TIER, TRICKPLAY_MIN_MS } from "./order.ts";
import { emptyHvcC, type Prepared, preparedOf, sourceVideoOf } from "./prepared.ts";
import { derivedFile, playbackExtract, playbackKeyframes, playbackSession } from "./schema.ts";

type Session = z.infer<typeof contract.PlaybackSession>;
type SessionInput = z.infer<typeof contract.SessionInput>;
type SubtitleChoice = z.infer<typeof contract.SubtitleChoice>;
type Marker = z.infer<typeof contract.Marker>;
type Chapter = z.infer<typeof contract.Chapter>;
type Row = typeof playbackSession.$inferSelect;
type Stream = Version["streams"][number];

/** Continue watching frames (spec.md "Resume frames"): one per item, named by the position rounded to 10 s. */
const FRAME_BUCKET_MS = 10_000;
/** A frame within this of the resume point still shows it (the play state and the last heartbeat differ by seconds). */
const FRAME_NEAR_MS = 30_000;
const SAFE_ID = /^[\w-]+$/;

export const HEARTBEAT_S = 10;
/** A session without a heartbeat this long is closed as ended. */
export const IDLE_MS = 60_000;
/**
 * A paused session stays valid this long (the player says so in its heartbeat). Only one that played once: players
 * say paused until their first frame, so a play abandoned on "Preparing the stream" would stay open this long.
 */
export const PAUSED_IDLE_MS = 30 * 60_000;
/**
 * A live job paused this long is cancelled, so a TV paused overnight frees its worker slot (owner, 11 Dec 2026). The
 * session stays; the first segment the player asks for that is not written runs the job again from there (`again`).
 */
export const PARK_MS = 15 * 60_000;
/**
 * A segment starting at most this far past the newest one written is waited for; further away is a far seek. In
 * time, not segments: a copied video's segments are its GOPs, from under a second to over ten (D19).
 */
export const NEAR_MS = 12_000;
/** How long an ended session's report waits for a capture it asked for (two live heartbeats and some). */
export const CAPTURE_WAIT_MS = 5_000;
export const WAIT_NEAR_MS = 10_000;
export const WAIT_FAR_MS = 15_000;
/** Throttle on when the newest segment starts this far past the player's, off again under `THROTTLE_OFF_MS`. */
export const THROTTLE_ON_MS = 60_000;
/**
 * A live heartbeat with nothing to say waits this long for news (PLAY-13): a far seek's `restartAt`, the session's
 * end or a fetch that lifts the throttle answer at once instead of with the next beat. The worker beats every second
 * and gives a beat a third of the 10 s lease, and its lease is renewed before steer is asked.
 */
export const STEER_HOLD_MS = 800;
export const THROTTLE_OFF_MS = 30_000;
/** A cut-off file (no seek index) starts this far in at most: what lies before is read first, in a second or two. */
export const CUT_OFF_FROM_MS = 60_000;
/** The look at a file's header holds a start up this long at most; a disk slower than that decides nothing. */
const CUT_OFF_WAIT_MS = 2000;
/** Direct-play URLs keep working this long after their session ended (a paused tab, a TV waking up). */
export const DIRECT_GRACE_MS = 6 * 3600_000;
/** A cast session's URLs expire this long after the rest of the item would have played (pauses, a slow start). */
export const CAST_SLACK_MS = 2 * 3600_000;
/**
 * Sprite jobs of the backfill queued or running at once (`backfill`): the workers' current trickplay parallelism
 * (self-tuned, sent with every claim) plus `BACKFILL_MARGIN`, at least `BACKFILL_DEPTH`, at most `BACKFILL_MAX`: a
 * queue that keeps them fed, not 16,000 rows. The margin also covers a worker's whole-file read and the one waiting
 * behind it, which take none of its parallelism (workers/transcode/spec.md "Trickplay's full read is heavy").
 */
export const BACKFILL_DEPTH = 2;
export const BACKFILL_MARGIN = 2;
export const BACKFILL_MAX = 64;
/** A worker's parallelism counts while it was seen this recently (it claims every 25 s at most). */
const FRESH_MS = 120_000;

/** How many backfill sprite jobs to keep queued or running for these workers (`BACKFILL_DEPTH`). */
export function backfillDepth(workers: Pick<WorkerFacts, "lastSeenAt" | "parallel">[], now: number) {
  const fresh = workers.filter((w) => Date.parse(w.lastSeenAt) > now - FRESH_MS);
  // A worker that has not claimed since the server started counts as the old two; one without sprites as none.
  const sum = fresh.reduce((n, w) => n + (w.parallel ? (w.parallel.trickplay ?? 0) : BACKFILL_DEPTH), 0);
  return Math.min(BACKFILL_MAX, Math.max(BACKFILL_DEPTH, sum + BACKFILL_MARGIN));
}
/** Files one `backfill` call looks at, so files the analysis cache answers at once do not stall it. */
const BACKFILL_SCAN = 200;
/** How long a file stays hot after Play: its analysis jobs queued meanwhile go first. */
const HOT_MS = 3600_000;
/** Play on a file not probed yet waits this long for its probe (run first in the queue: seconds) behind the spinner. */
export const PROBE_WAIT_MS = 20_000;
const PROBE_POLL_MS = 500;
const IMAGE_SUBS = new Set(["hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "xsub"]);

export const playbackErrors = {
  unsupported: defineError({
    code: "playback.unsupported",
    status: 422,
    title: "This device cannot play any version of this copy; the reasons say why, and whether a worker could help.",
  }),
  analysing: defineError({
    code: "playback.analysing",
    status: 503,
    title: "This file is still being analysed (its probe is queued or running). Try again in a minute.",
  }),
  unreadable: defineError({
    code: "playback.unreadable",
    status: 422,
    title: "This file could not be analysed, so it cannot play. `params.code` is the probe's failure.",
    next: "library_health",
  }),
  noWorker: defineError({
    code: "playback.no-worker",
    status: 503,
    title: "This needs a transcode worker and none is running. Start the worker container.",
  }),
  noSpace: defineError({
    code: "playback.no-space",
    status: 503,
    title:
      "This needs a conversion, and the disk with the transcode cache is almost full. Free some space on it, then try again.",
  }),
  sessionNotFound: defineError({
    code: "playback.session-not-found",
    status: 404,
    title: "There is no such playback session.",
  }),
  stopped: defineError({ code: "playback.stopped", status: 410, title: "This playback session has ended." }),
  failed: defineError({
    code: "playback.failed",
    status: 410,
    title:
      "The conversion for this playback failed and the session ended. A report with the details is kept for an admin.",
  }),
  interrupted: defineError({
    code: "playback.interrupted",
    status: 410,
    title:
      "The conversion stopped because its worker restarted or went away, not because of the file, and the session ended. Open a new session at the position: it plays on.",
  }),
};

/**
 * Fail codes of a live job that say nothing about the file: the worker restarted or vanished (core.jobs `job.lost`,
 * `job.lease-expired`, `job.interrupted`), stopped or broke itself (workers/transcode `worker.stopping`,
 * `worker.error`) on the last attempt. The session ends with `playback.interrupted` and the player goes on.
 */
export const NOT_THE_FILE = new Set([
  "job.lost",
  "job.lease-expired",
  "job.interrupted",
  "worker.stopping",
  "worker.error",
]);
/** A new session of the same device and item this soon after an interrupted one is its recovery (the report says so). */
const RECOVER_WITHIN_MS = 2 * 60_000;

export const playbackActivity = { stopped: defineActivity("playback.stopped", z.object({})) };

// --- Handles of the modules built after this one (W3.5, W3.6); spec.md "Handles used" --------------------------------

export type ProgressInput = {
  positionMs: number;
  durationMs: number | null;
  versionId: string;
  edition: string | null;
  audioLang: string | null;
  subtitle: SubtitleChoice | null;
};
export type StateHandle = {
  defaults(
    profileId: string,
    itemId: string,
    copies: CopyLike[],
    copyId?: string,
    /** The person picked `copyId` (`copyPick`): the memory has no say. */
    chosen?: boolean,
  ): Promise<{
    copyId: string;
    subtitle: SubtitleChoice | null;
    /** The person's remembered sound for the title when the copy has it (state spec "Track memory"); else the copy's. */
    audioLang?: string | null;
  }>;
  /** `via`: a heartbeat (throttled event) and the playing device, whose own streams skip the event. */
  progress(
    profileId: string,
    itemId: string,
    p: ProgressInput,
    via?: { heartbeat?: boolean; session?: boolean; origin?: string },
  ): Promise<unknown>;
  remember(
    profileId: string,
    itemId: string,
    /** false when only the subtitle changed (video.state "Track memory"). */
    p: { audioLang: string | null; subtitle: SubtitleChoice | null; soundPicked?: boolean },
  ): Promise<void>;
  /** The version's intro and credits. */
  markers(versionId: string): Promise<Marker[]>;
  /** The next episode's item ID, or null (a film, the last episode). */
  next?(itemId: string): Promise<string | null>;
  /** The version's own chapters (W10.5); absent in tests that have none. */
  chapters?(versionId: string): Promise<Chapter[]>;
};
export type SegmentWait = { segment: number; ms: number; outcome: "served" | "timeout" };
export type SessionFacts = {
  sessionId: string;
  personId: string;
  personName: string;
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  deviceProfile: DeviceProfile;
  itemId: string;
  copyId: string;
  version: Version;
  decision: Decision;
  jobId: string | null;
  /** A refused start: what the workers could do (`limits`). */
  workers?: { fresh: number; encode: string[]; tonemap: string[]; maxHeight: number | null };
};
export type ReportEvents = {
  events: z.infer<typeof contract.PlayerEvent>[];
  error?: { code: string; message: string; domain?: string; nativeCode?: string };
  waits?: SegmentWait[];
  firstSegmentMs?: number;
  restarts?: number;
  throttles?: number;
  fallback?: boolean;
  /** The player waited in vain until the session ended: no picture ever came. */
  neverStarted?: boolean;
  /** A track switch started a new live job: its captures belong in the report too. */
  jobId?: string;
};
export type ReportsHandle = {
  open(s: SessionFacts): Promise<void>;
  events(ps: string, e: ReportEvents): Promise<{ kept: boolean }>;
  close(ps: string, clean: boolean): Promise<void>;
  /** The interrupted session `ps` went on by itself in session `by`, which plays now. */
  recovered?(ps: string, by: string): Promise<void>;
  /** Set once by video.playback: a report was kept outside a heartbeat (a tap), so ask the live job for a capture. */
  onKept?(fn: (ps: string) => void): void;
};

/** Tests pass `noState` and `noReports` for a state without track memory and no reports. */
export const noState: StateHandle = {
  defaults: async (_p, _i, _c, copyId) => ({ copyId: copyId ?? "", subtitle: null }),
  progress: async () => {},
  remember: async () => {},
  markers: async () => [],
};
export const noReports: ReportsHandle = {
  open: async () => {},
  events: async () => ({ kept: false }),
  close: async () => {},
};

// --- Steering one live job (in memory; the job row is the truth after a restart of the server) ----------------------

type Live = {
  /** Where each segment starts: a 6 s grid, or the source's GOPs for a copied video. */
  t: Timeline;
  attempt: number;
  /** The spec's start segment: where every new attempt's worker begins. */
  startSegment: number;
  /** Where the current ffmpeg run started; segments from here to `head` are written. */
  runStart: number;
  head: number;
  restartAt?: number;
  throttled: boolean;
  capture: boolean;
  /** A capture was asked for and has not come yet; `captured` wakes an end that waits for it, set while it waits (PLAY-5). */
  asked?: boolean;
  captured?: () => void;
  /** Answers a heartbeat held in `steerHeld` now (PLAY-13). */
  wake?: () => void;
  ended: boolean;
  playerSegment: number;
  /**
   * The newest segment the player asked for. Players buffer ahead, also while paused, so they ask past the heartbeat
   * position: the throttle counts from whichever is further, or a paused worker never wakes for the segment a
   * player waits on (W8.3: 503 after pause → play on staging).
   */
  fetched: number;
  waits: SegmentWait[];
  restarts: number;
  throttles: number;
  firstSegmentMs?: number;
  /** A request was answered 503 after its wait. */
  timedOut?: boolean;
  startedAt: number;
};

/** What the household's workers can do now: from registrations seen in the last two minutes. */
export type WorkerFacts = {
  id: string;
  name: string;
  capabilities: { backend: string; encode?: string[]; encodeHdr?: string[]; tonemap?: string[] };
  lastSeenAt: string;
  /** Attempts of each self-tuned kind it runs at once (core.workers, from its newest claim). */
  parallel?: Partial<Record<string, number>>;
};

export type PlaybackDeps = {
  db: Db;
  events: Pick<Events, "emit">;
  jobs: Pick<Jobs, "enqueue" | "cancel" | "row" | "runNow" | "hurry" | "requeue">;
  audit: Pick<Audit, "record">;
  catalog: { copies(v: Viewer, itemId: string): Promise<CopyLike[]> };
  library(id: string): Promise<Pick<Library, "paths"> | undefined>;
  /** A version by ID (core.files); the session's owner was checked before. */
  version(id: string): Promise<Version | undefined>;
  /** A file's probe (core.files' `media_file`): its absolute path, whether probed, the failure code; undefined: gone. */
  probeOf(fileId: string): Promise<{ path: string; probed: boolean; error: string | null } | undefined>;
  /** A file's claim tier for its bulk analysis (order.ts `analysisPriority`); undefined: the kind's own. */
  priority?(fileId: string): Promise<number | undefined>;
  /** Item and title names for now playing, in the admin's view. */
  itemNames?(itemIds: string[]): Promise<Map<string, { name: string; titleName: string }>>;
  workers(): Promise<WorkerFacts[]>;
  state: StateHandle;
  reports: ReportsHandle;
  share: Share;
  cache: string;
  /** The cache size in bytes (the `playback.cacheSize` setting). */
  cacheLimit(): number;
  /** The size and free space of the cache's disk; tests fake it. */
  statfs?: (path: string) => DiskFacts;
  decide?: typeof realDecide;
  log: Logger;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};
export type CopyLike = {
  id: string;
  itemId: string;
  edition: string | null;
  audioLanguage: string | null;
  versions: Version[];
};

/** Who is asking: the person, the active profile and the device, resolved by the route. A guest (video.guest) is
 *  the sharer with no profile (no play state, no track memory), the link as device and the link's expiry as `until`. */
export type Caller = {
  personId: string;
  personName: string;
  profile: { id: string; name: string } | null;
  deviceId: string;
  viewer: Viewer;
  until?: number;
  /** A Chromecast (W6.12): `until` becomes the item's remaining length plus `CAST_SLACK_MS`, so its URLs are
   *  short-lived and, like a guest's, close with the session. */
  cast?: boolean;
};

export const audioStreams = (v: Version) => v.streams.filter((s) => s.kind === "audio");
export const subtitleStreams = (v: Version) => v.streams.filter((s) => s.kind === "subtitle");
export const isImage = (s: Stream) => IMAGE_SUBS.has(s.codec);

/** The audio stream in the language (the remembered one), else in `alt` (the copy's), else the default one, else the first. */
export function pickAudio(
  v: Version,
  lang: string | null,
  index?: number,
  alt: string | null = null,
): Stream | undefined {
  const a = audioStreams(v);
  if (index !== undefined) return a.find((s) => s.index === index);
  const of = (l: string | null) => (l === null ? undefined : a.find((s) => s.language === l));
  return of(lang) ?? of(alt) ?? a.find((s) => s.default) ?? a[0];
}

/**
 * The subtitle for a choice; with none (off), a forced track still plays: one in the audio's language, else an
 * untagged one (the same rule as video.state's `forcedOf`). A text track before a picture one of the same kind.
 */
export function pickSubtitle(v: Version, choice: SubtitleChoice | null, audioLang: string | null): Stream | undefined {
  // Text before picture within a language and kind (C1-5): a PGS twin of an SRT would force a burn-in for nothing.
  const all = subtitleStreams(v);
  const subs = [...all.filter((s) => !isImage(s)), ...all.filter(isImage)];
  if (!choice) {
    const forced = subs.filter((s) => s.forced);
    const heard = baseCode(audioLang);
    return (
      (heard ? forced.find((s) => baseCode(s.language) === heard) : undefined) ??
      forced.find((s) => isUntagged(s.language))
    );
  }
  const same = subs.filter((s) => s.language === choice.lang && s.forced === choice.forced);
  return same.find((s) => s.hearingImpaired === choice.hearingImpaired) ?? same[0];
}

/** What the master playlist needs of the source when its video or audio is copied. */
/** The stored target carries the session's audio offset (W8.3); a direct play has none. */
const withOffset = (t: Target | undefined, ms = 0) => (t ? (ms ? { ...t, audioOffsetMs: ms } : t) : null);
const offsetOf = (row: { target: unknown }) => (row.target as { audioOffsetMs?: number } | null)?.audioOffsetMs ?? 0;

/** The Quality menu's facts (W12.0): what plays now, the cap, and the lower steps. */
function qualityOf(
  row: { target: unknown; deviceProfile: unknown; original: boolean },
  v: Version,
  encodeMax: number | undefined,
): z.infer<typeof contract.Quality> {
  const video = videoOf(v);
  const out = (row.target as Target | null)?.video;
  const encoded = out && "height" in out ? out : null;
  const sourceWidth = video?.width ?? null;
  const sourceHeight = video?.height ?? null;
  const base = video?.hdr === "dv" ? (dvBase(video) ?? "dv5") : video?.hdr;
  const placebo = base === "dv5" || (base === "hlg" && encoded?.tonemap);
  const max = placebo ? Math.min(encodeMax ?? Infinity, PLACEBO_MAX_HEIGHT) : encodeMax;
  return {
    width: encoded?.width ?? sourceWidth,
    height: encoded?.height ?? sourceHeight,
    bitrateKbps: encoded?.bitrateKbps ?? v.bitrateKbps,
    cap: (row.deviceProfile as DeviceProfile).maxHeight ?? null,
    sourceWidth,
    sourceHeight,
    original: row.original,
    steps:
      sourceWidth && sourceHeight
        ? qualitySteps(sourceWidth, sourceHeight, row.original, row.deviceProfile as DeviceProfile, max)
        : [],
  };
}

function sourceFacts(v: Version, audio: Stream | undefined): SourceFacts {
  const video = videoOf(v);
  return {
    codec: video?.codec ?? "",
    profile: video?.profile ?? null,
    level: video?.level ?? null,
    width: video?.width ?? null,
    height: video?.height ?? null,
    bitDepth: video?.bitDepth ?? null,
    audioCodec: audio?.codec ?? null,
    bitrateKbps: v.bitrateKbps,
    hdr: video?.hdr ?? null,
    dvCompat: video?.dvCompat ?? null,
  };
}

/** Position among the version's streams of the same kind, as the transcode protocol counts. */
export const ordinal = (v: Version, s: Stream) => v.streams.filter((x) => x.kind === s.kind).indexOf(s);

/** A burned-in sidecar (PLAY-14) is read from its own file in the video's folder, as its track 0. */
function burnInOf(v: Version, path: string, b: NonNullable<Target["burnIn"]>): NonNullable<TranscodeSpec["burnIn"]> {
  const s = subtitleStreams(v)[b.track];
  const canvas = s?.codec === "hdmv_pgs_subtitle" ? pgsCanvas(videoOf(v)) : undefined;
  const own = s?.external && s.sidecar ? { ...b, track: 0, source: { path: join(dirname(path), s.sidecar) } } : b;
  return canvas ? { ...own, canvas } : own;
}

/** A Blu-ray's subtitles cover its 16:9 frame: the one around the stored picture (a cropped 1920x804 is in 1920x1080). */
export function pgsCanvas(video: { width: number | null; height: number | null } | undefined) {
  const { width: w, height: h } = video ?? {};
  if (!w || !h) return undefined;
  return w * 9 >= h * 16
    ? { width: w, height: Math.round((w * 9) / 16) }
    : { width: Math.round((h * 16) / 9), height: h };
}

/** What the workers seen in the last two minutes can do (decide's `limits` without the track choices). */
export function limitsOf(
  workers: WorkerFacts[],
  now: number,
): Omit<Limits, "subtitle" | "audioTrack"> & { workers: number } {
  const fresh = workers.filter((w) => Date.parse(w.lastSeenAt) > now - FRESH_MS);
  // CPU workers encode at most CPU_MAX_HEIGHT; any GPU worker lifts the cap, and then only a GPU worker claims a
  // taller job (core/jobs/workers `canEncode`, PLAY-15).
  const cpuOnly = fresh.length > 0 && fresh.every((w) => w.capabilities.backend === "cpu");
  const encode = new Set<string>();
  const tonemap = new Set<string>();
  let hdr = false;
  for (const w of fresh) {
    // An unprobed worker still has the image's libx264 (architecture §12: every worker has the CPU fallback).
    const own = w.capabilities.encode ?? ["h264"];
    // Beside a GPU worker the target may be taller than a CPU worker takes, so only GPU codecs count: a CPU's
    // libx265 next to a GPU that (still, after a fast probe) encodes h264 only made a 4K HEVC job nobody claims.
    // ponytail: a device without h264 then cannot use the CPU's HEVC at 1080p; per-worker limits if one shows up.
    for (const c of cpuOnly || w.capabilities.backend !== "cpu" ? own : ["h264"]) encode.add(c);
    for (const t of w.capabilities.tonemap ?? []) tonemap.add(t);
    // PLAY-9: a worker whose probe encoded HEVC Main 10 keeps HDR (counted like its codecs beside a GPU).
    if ((cpuOnly || w.capabilities.backend !== "cpu") && w.capabilities.encodeHdr?.includes("hevc")) hdr = true;
  }
  return {
    encode: [...encode] as Limits["encode"],
    tonemap: [...tonemap] as Limits["tonemap"],
    // A passed `dv-5` case (with a library source since W4.0) is what `tonemap: ["dv"]` means.
    dv5: tonemap.has("dv"),
    ...(hdr ? { hdr } : {}),
    ...(cpuOnly ? { maxHeight: CPU_MAX_HEIGHT } : {}),
    workers: fresh.length,
  };
}

export function createPlayback(deps: PlaybackDeps) {
  const { db, jobs } = deps;
  const d = db.db;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const decide = deps.decide ?? realDecide;
  const lives = new Map<string, Live>();
  /** A session's scrubber frames once it has them (start or heartbeat): later heartbeats do not look again. */
  const tricks = new Map<string, NonNullable<Session["trickplay"]>>();
  /** The copy's other files with subtitles, per session (PLAY-11). shortcut: in memory, so a server restart drops
   *  them until the next start; keep it unless that bites. */
  const otherFiles = new Map<string, NonNullable<Session["otherVersions"]>>();
  /** A session's text subtitle files once extracted (start or heartbeat), as the heartbeat hands them out. */
  const subFiles = new Map<string, { index: number; url: string }[]>();
  /** Since when a session's heartbeats say paused (`playing`). ponytail: in memory, a restart starts the clock again. */
  const pausedSince = new Map<string, number>();
  /** Sessions a worker loss ended, by `deviceId itemId`, and the new sessions that recover them (new → old). */
  const interrupted = new Map<string, { ps: string; at: number }>();
  /** A recovery's broken sessions: the one it replaces and, after a chain of tries, every earlier one (PLAY-10b). */
  const recoveries = new Map<string, string[]>();
  /** A recovery that ended before it played: its chain waits for the next try (pruned after RECOVER_WITHIN_MS). */
  const unrecovered = new Map<string, { chain: string[]; at: number }>();
  /** The chain a new session recovers when `ps` broke: `ps` and the broken sessions `ps` itself recovered. */
  const chainOf = (ps: string) => {
    for (const [k, v] of unrecovered) if (now() - v.at > RECOVER_WITHIN_MS) unrecovered.delete(k);
    const before = recoveries.get(ps) ?? unrecovered.get(ps)?.chain ?? [];
    recoveries.delete(ps);
    unrecovered.delete(ps);
    return [...before, ps];
  };
  /** Burn-ins that never showed a picture (`dropBurn`), by `deviceId itemId`: the next start there plays without. */
  const burnDropped = new Map<string, number>();
  /** Sessions started without their dropped burn-in, with the subtitle pick they keep writing (PLAY-10b). */
  const keepSub = new Map<string, SubtitleChoice | null>();
  /** Who else keeps job folders in the cache (video.downloads' prepared files): `hold`. */
  const holders: (() => Promise<Iterable<string>>)[] = [];
  let evicting: Promise<string[]> | null = null;
  async function kept(): Promise<Set<string>> {
    const open = await d
      .select({ jobId: playbackSession.jobId, prepared: playbackSession.preparedJob })
      .from(playbackSession)
      .where(isNull(playbackSession.endedAt));
    // A prepared version is held only while a session plays it; otherwise it ages out like segments.
    const keep = new Set(open.flatMap((r) => [r.jobId, r.prepared].filter((x): x is string => !!x)));
    // Running jobs write into theirs, and open sessions read their file's subtitles and sprites.
    const used = await d
      .select({ id: jobTable.id })
      .from(jobTable)
      .where(eq(jobTable.state, "running"))
      .union(
        d
          .select({ id: playbackExtract.jobId })
          .from(playbackExtract)
          .innerJoin(playbackSession, eq(playbackSession.versionId, playbackExtract.fileId))
          .where(isNull(playbackSession.endedAt)),
      );
    for (const r of used) keep.add(r.id);
    for (const fn of holders) for (const id of await fn()) keep.add(id);
    return keep;
  }
  const evictOnce = () => evict(deps.cache, deps.cacheLimit(), kept);
  deps.reports.onKept?.((ps) => {
    void d
      .select({ jobId: playbackSession.jobId })
      .from(playbackSession)
      .where(eq(playbackSession.id, ps))
      .then(([r]) => {
        const l = r?.jobId ? lives.get(r.jobId) : undefined;
        if (l) l.capture = true;
      })
      .catch((err) => deps.log("warn", "capture request failed", { err }));
  });

  async function absPath(v: Version): Promise<string> {
    const lib = await deps.library(v.libraryId);
    for (const folder of lib?.paths ?? []) {
      const p = join(folder, v.path);
      // Off the main thread: the disk may be asleep (core/kernel/range.ts).
      if (await exists(p)) return p;
    }
    throw new Problem(catalogErrors.notFound);
  }

  const limits = async () => limitsOf(await deps.workers(), now());

  async function own(personId: string, ps: string): Promise<Row> {
    const [row] = await d.select().from(playbackSession).where(eq(playbackSession.id, ps));
    // A guest's calls name the link (the session's device), a person's calls the person.
    if (!row || (row.personId !== personId && row.deviceId !== personId))
      throw new Problem(playbackErrors.sessionNotFound);
    return row;
  }

  // --- Keyframe index (D19): a copied video is cut at the source's keyframes ------------------------------------

  /** Keyframe times per file, read once; the rows never change (a changed file is a new probe and job). */
  const cuts = new Map<string, number[]>();
  async function cutsOf(fileId: string): Promise<number[] | null> {
    const hit = cuts.get(fileId);
    if (hit) return hit;
    const [r] = await d.select().from(playbackKeyframes).where(eq(playbackKeyframes.fileId, fileId));
    if (!r) return null;
    // ponytail: unbounded, a few KB per played file; an LRU when a household plays thousands of files a day.
    cuts.set(fileId, r.timesMs);
    return r.timesMs;
  }
  /** Keyframes that only the copy path can use: at least half a second apart on average (all-intra video is not). */
  const usable = (c: number[] | null, v: Version) => !!c && c.length > 0 && c.length <= (v.durationMs ?? 0) / 500 + 1;

  /** A sprite job's answer for Matroska Cues with gaps while the file's keyframe times are not stored yet. */
  const NEEDS_KEYFRAMES = "trickplay.needs-keyframes";

  /** A keyframes scan's priority is its file's tier plus this: after every tier's index job (tiers end at 5). */
  const SCAN_BEHIND = 5;

  async function queueKeyframes(fileId: string, path: string) {
    await jobs.enqueue(
      "transcode.keyframes",
      { kind: "keyframes", source: { path } },
      { dedupeKey: fileId, priority: await deps.priority?.(fileId) },
    );
  }

  // --- Analysis ahead of playback (W10.1): the cache, the files someone is about to play --------------------------

  const analysis = createAnalysisCache(deps.cache);
  /** File IDs played (or next) in the last `HOT_MS`. ponytail: in memory, a restart forgets an hour of hurry. */
  const hot = new Map<string, number>();
  const isHot = (id: string) => (hot.get(id) ?? 0) > now();

  /** The next episode's file: its probe, else its keyframe index and sprites, queued (each deduplicated). */
  async function prime(v: Version) {
    const f = await deps.probeOf(v.id);
    if (!f || f.error) return;
    // Its keyframes and sprites follow the probe (`jobFinished`, hot).
    if (!f.probed)
      return void (await jobs.enqueue(
        "transcode.probe",
        { kind: "probe", source: { path: f.path } },
        { dedupeKey: v.id },
      ));
    const full = (await deps.version(v.id)) ?? v;
    if (!videoOf(full)) return;
    if (!(await cutsOf(v.id))) await queueKeyframes(v.id, f.path);
    await trickplayOf(full);
  }

  /** Play: every queued analysis job of the played file and of the next episode's files goes first. */
  async function hurryAround(viewer: Viewer, copy: CopyLike, played: Version, itemId: string) {
    const ids = [played.id];
    const nextId = await deps.state.next?.(itemId);
    if (nextId) {
      const copies = await deps.catalog.copies(viewer, nextId);
      const next = copies.find((x) => x.audioLanguage === copy.audioLanguage) ?? copies[0];
      for (const v of next?.versions.filter((x) => !x.missingSince) ?? []) {
        ids.push(v.id);
        hot.set(v.id, now() + HOT_MS);
        await prime(v);
      }
    }
    hot.set(played.id, now() + HOT_MS);
    for (const [id, until] of hot) if (until <= now()) hot.delete(id);
    await jobs.hurry(ids);
  }

  /** The timeline of a session's segments: the 6 s grid, or the source's GOPs when the video is copied. */
  async function timelineOf(target: Target | null, versionId: string, durationMs: number | null): Promise<Timeline> {
    const ms = durationMs ?? SEGMENT_S * 1000;
    if (target && "copy" in target.video) {
      const c = await cutsOf(versionId);
      if (c?.length) return gopTimeline(c, ms);
    }
    return gridTimeline(ms);
  }

  /** Queues the live job for a target from a position; returns its ID and where its first segment starts. */
  async function startJob(
    tx: Parameters<Parameters<typeof d.transaction>[0]>[0],
    v: Version,
    path: string,
    target: Target,
    fromMs: number,
    audioOffsetMs: number,
  ) {
    const video = videoOf(v);
    const t = await timelineOf(target, v.id, v.durationMs);
    const copy = "copy" in target.video ? await cutsOf(v.id) : null;
    const startSegment = segmentAt(t, fromMs);
    const spec: TranscodeSpec = {
      kind: "live",
      source: { path },
      sourceVideo: sourceVideoOf(video),
      video: target.video,
      audio: target.audio,
      ...(target.burnIn ? { burnIn: burnInOf(v, path, target.burnIn) } : {}),
      segmentS: SEGMENT_S,
      ...(copy ? { cuts: copy } : {}),
      startSegment,
      segmentType: target.segmentType,
      audioOffsetMs,
    };
    const { id } = await jobs.enqueue("transcode.live", spec, { tx });
    lives.set(id, {
      t,
      attempt: 0,
      startSegment,
      runStart: startSegment,
      head: startSegment - 1,
      throttled: false,
      capture: false,
      ended: false,
      playerSegment: startSegment,
      fetched: startSegment,
      waits: [],
      restarts: 0,
      throttles: 0,
      startedAt: now(),
    });
    return { id, startMs: startOf(t, startSegment) };
  }

  /**
   * Extracted subtitles or sprites of a file: the job's result and folder, or null (queued when missing, unless
   * `queue` is false: a heartbeat only looks, so a failing job is not queued again every 10 s).
   */
  async function extracted<T>(
    v: Version,
    kind: "subtitles" | "trickplay",
    payload: () => Promise<unknown>,
    queue = true,
    priority?: number,
    /** A done job was asked what is asked now (its payload); else it is queued again. */
    fresh: (payload: unknown) => boolean = () => true,
  ): Promise<{ dir: string; result: T } | null> {
    const [x] = await d
      .select()
      .from(playbackExtract)
      .where(and(eq(playbackExtract.fileId, v.id), eq(playbackExtract.kind, kind)));
    const job = x ? await jobs.row(x.jobId) : null;
    const stale = job?.state === "done" && !fresh(job.payload);
    if (job?.state === "done" && !stale) {
      const dir = outputDir(deps.cache, job.id, job.attempt);
      if (existsSync(dir)) return { dir, result: job.result as T };
    }
    if (!queue || (job && (job.state === "queued" || job.state === "running"))) return null;
    // Waiting for the keyframes scan: `retrick` queues it once they are stored.
    if (job?.error === NEEDS_KEYFRAMES && !(await cutsOf(v.id)) && (await scanPending(v.id))) return null;
    // Never queued, failed, or evicted by the LRU: queue it (again).
    await queueExtract(v.id, kind, await payload(), priority);
    return null;
  }

  async function queueExtract(fileId: string, kind: "subtitles" | "trickplay", payload: unknown, priority?: number) {
    const { id } = await jobs.enqueue(`transcode.${kind}`, payload, { dedupeKey: fileId, priority });
    await d
      .insert(playbackExtract)
      .values({ fileId, kind, jobId: id })
      .onConflictDoUpdate({ target: [playbackExtract.fileId, playbackExtract.kind], set: { jobId: id } });
    return id;
  }

  /**
   * The version's text subtitles as WebVTT: one `transcode.subtitles` job for its embedded tracks and its text sidecars
   * (PLAY-14, `.srt`/`.vtt`/`.ass` next to the file, in its folder). A done job asked for other tracks than now (a
   * sidecar added, removed or renamed since) is queued again. Undefined: no text subtitles; null: not extracted yet.
   */
  async function textSubs(v: Version, queue = true) {
    const text = subtitleStreams(v).filter((s) => !isImage(s));
    if (!text.length) return undefined;
    const path = await absPath(v);
    const payload = {
      kind: "subtitles",
      source: { path },
      tracks: text.filter((s) => !s.external).map((s) => ordinal(v, s)),
      sidecars: text
        .filter((s) => s.external && s.sidecar)
        .map((s) => ({ track: ordinal(v, s), source: { path: join(dirname(path), s.sidecar ?? "") } })),
    };
    // What a job was asked, independent of key order (the payload comes back from jsonb).
    const asked = (p: unknown) => {
      const q = p as Partial<typeof payload> | null;
      return [...(q?.tracks ?? []).map(String), ...(q?.sidecars ?? []).map((x) => `${x.track}:${x.source.path}`)].join(
        "\n",
      );
    };
    return extracted<SubtitlesResult>(
      v,
      "subtitles",
      async () => payload,
      queue,
      undefined,
      (job) => asked(job) === asked(payload),
    );
  }

  async function subtitlesOf(v: Version, cap?: number, queue = true) {
    const done = await textSubs(v, queue);
    const urls = new Map<number, string>();
    if (!done) return urls;
    const base = deps.share.url(`sub/${v.id}`, cap);
    for (const t of done.result.tracks) {
      const s = subtitleStreams(v)[t.track];
      if (s) urls.set(s.index, `${base}/${t.output}`);
    }
    return urls;
  }

  /** A keyframes job (index or scan) of the file is queued or running: its list may still come. */
  async function scanPending(fileId: string) {
    const [r] = await d
      .select({ id: jobTable.id })
      .from(jobTable)
      .where(
        and(
          eq(jobTable.dedupeKey, fileId),
          inArray(jobTable.kind, ["transcode.keyframes", "transcode.keyframes-scan"]),
          inArray(jobTable.state, ["queued", "running"]),
        ),
      )
      .limit(1);
    return !!r;
  }

  /**
   * A sprite job's payload: with the file's keyframe times once known, for Cues with gaps (worker spec); without them
   * and with no keyframes job left to bring them (failed for good, or never queued), a whole-file read for such Cues.
   */
  async function trickPayload(fileId: string, path: string) {
    const keyframesMs = await cutsOf(fileId);
    const fits = !!keyframesMs?.length && keyframesMs.length <= 200_000; // the spec's bound
    const extra = fits ? { keyframesMs } : (await scanPending(fileId)) ? {} : { fullRead: true as const };
    return { kind: "trickplay", source: { path }, ...extra };
  }

  /**
   * A sprite job that waited for the keyframes (`trickplay.needs-keyframes`) runs again once they are stored, or as a
   * whole-file read once no keyframes job can bring them, at the failed job's priority. Whichever of the sprite and
   * keyframes jobs ends last calls this, so the order they end in does not matter.
   */
  async function retrick(fileId: string) {
    const [x] = await d
      .select()
      .from(playbackExtract)
      .where(and(eq(playbackExtract.fileId, fileId), eq(playbackExtract.kind, "trickplay")));
    const j = x ? await jobs.row(x.jobId) : null;
    if (j?.state !== "failed" || j.error !== NEEDS_KEYFRAMES) return;
    const path = (j.payload as { source?: { path?: string } } | null)?.source?.path;
    if (!path) return;
    const payload = await trickPayload(fileId, path);
    if (!("keyframesMs" in payload || "fullRead" in payload)) return; // a keyframes job may still bring them
    await queueExtract(fileId, "trickplay", payload, j.priority ?? undefined);
  }

  async function trickplayOf(v: Version, cap?: number, queue = true, priority?: number): Promise<Session["trickplay"]> {
    if ((v.durationMs ?? 0) <= TRICKPLAY_MIN_MS || !videoOf(v)) return null;
    const done = await extracted<TrickplayResult>(
      v,
      "trickplay",
      async () => trickPayload(v.id, await absPath(v)),
      queue,
      priority,
    );
    if (!done) return null;
    const { sprites: _, ...t } = done.result;
    return { url: `${deps.share.url(`trick/${v.id}`, cap)}/sprite_{n}.jpg`, ...t };
  }

  /**
   * The sprite backfill (spec.md "Analysis cache"): keeps `backfillDepth` sprite jobs of files without sprites queued
   * or running at background priority, in `backfillOrder`, so every file gets them without flooding the job table. A
   * job the analysis cache answers at once does not count. The job table is the queue, so a restart goes on where it
   * was. One call at a time; a second one while it runs gets the first one's answer.
   */
  let filling: Promise<{ queued: number }> | null = null;
  function backfill(): Promise<{ queued: number }> {
    filling ??= (async () => {
      let queued = 0;
      try {
        const [busy] = await d
          .select({ n: sql<number>`count(*)::int` })
          .from(jobTable)
          .where(
            and(
              eq(jobTable.kind, "transcode.trickplay"),
              sql`${jobTable.state} in ('queued', 'running')`,
              sql`${jobTable.priority} >= ${BACKGROUND}`,
            ),
          );
        let room = backfillDepth(await deps.workers(), now()) - (busy?.n ?? 0);
        if (room <= 0) return { queued };
        for (const { id, priority } of await backfillOrder(db, now(), BACKFILL_SCAN)) {
          const v = await deps.version(id);
          const path = v && (await absPath(v).catch(() => null));
          if (!path) continue;
          const jobId = await queueExtract(id, "trickplay", await trickPayload(id, path), priority);
          if ((await jobs.row(jobId))?.state === "done") continue;
          queued++;
          if (--room <= 0) break;
        }
        return { queued };
      } finally {
        filling = null;
      }
    })();
    return filling;
  }

  /** The answer for a session row and its version. */
  async function view(row: Row, v: Version): Promise<Session> {
    const cap = row.until?.getTime();
    const [subs, trickplay, markers, chapters, lim] = await Promise.all([
      subtitlesOf(v, cap).catch(() => new Map<number, string>()),
      trickplayOf(v, cap).catch(() => null),
      deps.state.markers(v.id),
      deps.state.chapters?.(v.id) ?? [],
      // The Quality steps: no class above what the workers encode in real time (CPU only: 1080).
      limits().catch(() => null),
    ]);
    if (trickplay) tricks.set(row.id, trickplay);
    if (subs.size)
      subFiles.set(
        row.id,
        [...subs].map(([index, url]) => ({ index, url })),
      );
    return {
      id: row.id,
      itemId: row.itemId,
      copyId: row.copyId,
      versionId: row.versionId,
      mode: row.mode,
      reasons: row.reasons,
      url:
        row.mode === "direct-play"
          ? // A prepared file names its job: a switch to another one (another sound track) is a new URL to load.
            `${deps.share.url(`v/${row.id}`, cap)}${row.preparedJob ? `?f=${row.preparedJob}` : ""}`
          : `${deps.share.url(`hls/${row.jobId}`, cap)}/master.m3u8`,
      startMs: row.startMs,
      durationMs: row.durationMs,
      audio: audioStreams(v).map((s) => ({
        index: s.index,
        language: s.language,
        codec: s.codec,
        channels: s.channels,
        title: s.title,
        selected: s.index === row.audioIndex,
      })),
      subtitles: subtitleStreams(v).map((s) => ({
        index: s.index,
        language: s.language,
        title: s.title,
        forced: s.forced,
        hearingImpaired: s.hearingImpaired,
        image: isImage(s),
        url: subs.get(s.index) ?? null,
        selected: s.index === row.subtitleIndex,
      })),
      markers,
      chapters,
      trickplay,
      audioOffsetMs: offsetOf(row),
      quality: qualityOf(row, v, lim?.maxHeight),
      heartbeatS: HEARTBEAT_S,
      ...(otherFiles.has(row.id) ? { otherVersions: otherFiles.get(row.id) } : {}),
    };
  }

  /**
   * The versions that can be decided on (W8b.2). A file not probed yet (a fresh library) has its probe queued first
   * in line, and the start waits up to `PROBE_WAIT_MS` for it while no other version is ready. None ready:
   * `playback.analysing` while a probe is pending, else `playback.unreadable` with the probe's failure.
   */
  async function analysed(versions: Version[]): Promise<Version[]> {
    const deadline = now() + PROBE_WAIT_MS;
    let out = versions;
    for (let round = 0; ; round++) {
      const pending = new Set<string>();
      const failed = new Set<string>();
      let error: string | null = null;
      out = await Promise.all(
        out.map(async (v) => {
          if (v.streams.length) return v;
          const f = await deps.probeOf(v.id);
          if (f?.probed) return (await deps.version(v.id)) ?? v;
          if (!f || f.error) {
            error ??= f?.error ?? "files.file-not-found";
            failed.add(v.id);
            return v;
          }
          pending.add(v.id);
          if (round === 0) {
            const { id } = await jobs.enqueue(
              "transcode.probe",
              { kind: "probe", source: { path: f.path } },
              { dedupeKey: v.id },
            );
            await jobs.runNow(id);
          }
          return v;
        }),
      );
      const ready = out.filter((v) => !pending.has(v.id) && !failed.has(v.id));
      if (ready.length) return ready;
      if (!pending.size) throw new Problem(playbackErrors.unreadable, { code: error });
      if (now() >= deadline) throw new Problem(playbackErrors.analysing);
      await sleep(PROBE_POLL_MS);
    }
  }

  /**
   * The versions that are whole, when there are any. A cut-off Matroska file lost the index at its end, so a start
   * further in reads everything before it first (35 s of 503, no picture): refused, unless it starts at the front.
   */
  async function whole(versions: Version[], startMs: number): Promise<Version[]> {
    const cut = await Promise.all(
      versions.map(async (v) =>
        Promise.race([
          absPath(v)
            .then(cutOff)
            .catch(() => false),
          Bun.sleep(CUT_OFF_WAIT_MS).then(() => false),
        ]),
      ),
    );
    const ok = versions.filter((_, i) => !cut[i]);
    if (ok.length) return ok;
    if (startMs > CUT_OFF_FROM_MS) throw new Problem(playbackErrors.unreadable, { code: CUT_OFF });
    return versions;
  }

  /** A start that was refused still leaves a kept report (principle 3): the device, the file and why. */
  async function refused(c: Caller, input: SessionInput, deviceName: string, copyId: string, v: Version, err: Problem) {
    const ps = newId("ps", now());
    const reasons = (err.params.reasons ?? []) as Decision["reasons"];
    try {
      const lim = await limits();
      await deps.reports.open({
        sessionId: ps,
        personId: c.personId,
        personName: c.personName,
        deviceId: c.deviceId,
        deviceName,
        platform: input.deviceProfile.platform,
        deviceProfile: input.deviceProfile,
        itemId: input.itemId,
        copyId,
        version: v,
        // no-worker: the mode it would have played in (a stream or a transcode); everything else: unsupported.
        decision: { mode: (err.params.mode as Decision["mode"]) ?? "unsupported", versionId: v.id, reasons },
        jobId: null,
        workers: { fresh: lim.workers, encode: lim.encode, tonemap: lim.tonemap, maxHeight: lim.maxHeight ?? null },
      });
      const code = typeof err.params.code === "string" ? ` (${err.params.code})` : "";
      await deps.reports.events(ps, { events: [], error: { code: err.def.code, message: err.def.title + code } });
      await deps.reports.close(ps, false);
    } catch (e) {
      deps.log("warn", "report of a refused start failed", { err: e });
    }
  }

  const missing = () => missingBytes(deps.cache, deps.statfs);
  let freeing: Promise<boolean> | null = null;
  /**
   * 503 `playback.no-space` when the cache's disk is too full to start another conversion and unused job folders
   * cannot make room. Only a start on a full disk waits for the walk; starts meanwhile share it.
   */
  async function requireSpace(params: Record<string, unknown> = {}) {
    const bytes = missing();
    if (!bytes) return;
    freeing ??= freeUp(deps.cache, bytes, kept)
      .catch((err) => {
        deps.log("warn", "freeing cache space failed", { err });
        return false;
      })
      .finally(() => {
        freeing = null;
      });
    if (!(await freeing) && missing()) throw new Problem(playbackErrors.noSpace, params);
  }

  /** decide() for the given versions with this audio and subtitle; throws 422 or 503 when nothing can play. */
  async function decideFor(
    versions: Version[],
    asked: DeviceProfile,
    audio: Stream | undefined,
    sub: Stream | undefined,
    audioOffsetMs = 0,
    /** false for a track switch: only a start queues a prepared file (spec.md "Prepared versions"). */
    queue = true,
    /** The copy's language, for a version without the chosen sound (a remembered one only the first has). */
    alt: string | null = null,
    /** A track switch of a session that converts already. */
    converting = false,
  ) {
    const lim = await limits();
    // No worker, no re-encoding: a Quality cap then would only refuse the film, so it is left off.
    const profile = lim.workers === 0 && asked.maxHeight ? { ...asked, maxHeight: undefined } : asked;
    const first = versions[0];
    const keyframes = await Promise.all(
      versions.map(async (v) => {
        if (!videoOf(v)) return true;
        const c = await cutsOf(v.id);
        // Probed before W4.0 (or the job was lost): index it now; this session encodes the video.
        if (!c) await queueKeyframes(v.id, await absPath(v)).catch(() => {});
        return usable(c, v);
      }),
    );
    const lims: Limits = {
      encode: lim.encode,
      tonemap: lim.tonemap,
      dv5: lim.dv5,
      ...(lim.maxHeight ? { maxHeight: lim.maxHeight } : {}),
      audioTrack: first && audio ? Math.max(0, ordinal(first, audio)) : 0,
      subtitle:
        first && sub
          ? { track: ordinal(first, sub), image: isImage(sub), ass: sub.codec === "ass" || sub.codec === "ssa" }
          : null,
    };
    // The same sound in every version (its language; the exact stream in the first): their track orders may differ.
    const trackOf = (v: Version) => {
      const own = v === first ? audio : audio && pickAudio(v, audio.language, undefined, alt);
      return own ? Math.max(0, ordinal(v, own)) : 0;
    };
    const inputs = versions.map((v, i) => ({ ...v, keyframes: keyframes[i], audioTrack: trackOf(v) }));
    // Each source's prepared version right behind it: decide() takes it only when it plays more directly.
    const prepared = await preparedFor(versions, trackOf);
    const withPrepared = inputs.flatMap((v) => {
      const p = prepared.get(v.id);
      return p ? [v, { ...p.version, keyframes: true, audioTrack: v.audioTrack }] : [v];
    });
    let decision = decide(withPrepared, profile, lims);
    const won = [...prepared.values()].find((p) => p.version.id === decision.versionId);
    let preparedJob: string | null = null;
    if (won) {
      if (decision.mode === "direct-play" && won.jobId) preparedJob = won.jobId;
      else {
        // It would play directly once written (or it would only stream, which the source does too): this session
        // plays the source; the job is queued for the next one.
        if (queue && decision.mode === "direct-play" && !won.pending && !missing())
          await queuePrepare(won).catch((err) => deps.log("warn", "prepare queue failed", { err }));
        decision = decide(inputs, profile, lims);
      }
    }
    if (decision.mode === "unsupported") throw new Problem(playbackErrors.unsupported, { reasons: decision.reasons });
    if (decision.mode !== "direct-play" && lim.workers === 0)
      throw new Problem(playbackErrors.noWorker, { mode: decision.mode, reasons: decision.reasons });
    // An audio offset needs a stream to carry it: a file that plays directly is streamed (no container fits).
    if (audioOffsetMs && decision.mode === "direct-play" && lim.workers > 0) {
      const streamed = decide(inputs, { ...profile, containers: [] }, lims);
      if (streamed.mode !== "unsupported") {
        decision = streamed;
        preparedJob = null;
      }
    }
    // A switch away from a running conversion replaces it, so only a new one is refused.
    if (decision.mode !== "direct-play" && !converting)
      await requireSpace({ mode: decision.mode, reasons: decision.reasons });
    const version = versions.find((v) => v.id === (preparedJob ? won?.source.id : decision.versionId)) ?? first;
    if (!version) throw new Problem(playbackErrors.unsupported, { reasons: decision.reasons });
    // Original is offered when the picture plays as it is without the person's cap (a copied video).
    const free = profile.maxHeight ? decide(inputs, { ...profile, maxHeight: undefined }, lims) : decision;
    const original = free.mode === "direct-play" || free.mode === "direct-stream";
    return { decision, version, preparedJob, original };
  }

  // --- Prepared versions (spec.md): a TV-safe MP4 in the transcode cache, played directly --------------------------

  type Candidate = Prepared & {
    source: Version;
    /** Set when `prepared.mp4` is written and still in the cache. */
    jobId: string | null;
    /** Queued or running: nothing to queue. */
    pending: boolean;
    /** Written with an empty `hvcC`: made again, not played. */
    broken: boolean;
  };
  /** Broken prepared versions queued again: once per server run, or a worker without the fix would remake them forever. */
  const remade = new Set<string>();
  const headOf = (file: string) => {
    const head = Buffer.alloc(65_536);
    const fd = openSync(file, "r");
    try {
      return head.subarray(0, readSync(fd, head, 0, head.length, 0));
    } finally {
      closeSync(fd);
    }
  };

  /**
   * The prepared versions the sources could have, by source ID. Left out: sources nothing would change, a source
   * larger than half the cache (it would push everything else out), and one whose job failed for good.
   */
  async function preparedFor(versions: Version[], track: (v: Version) => number): Promise<Map<string, Candidate>> {
    const out = new Map<string, Candidate>();
    for (const v of versions) {
      const p = preparedOf(v, track(v));
      if (!p || v.size > deps.cacheLimit() / 2) continue;
      const [row] = await d.select().from(derivedFile).where(eq(derivedFile.id, p.id));
      const job = row ? await jobs.row(row.jobId) : null;
      // ponytail: a failed prepare stays failed until the file changes (a new ID); retry by hand via the jobs page.
      if (job?.state === "failed") continue;
      const file = job?.state === "done" ? join(outputDir(deps.cache, job.id, job.attempt), "prepared.mp4") : null;
      const written = !!file && existsSync(file) && statSync(file).size > 0;
      const broken = written && p.spec.sourceVideo?.codec === "hevc" && emptyHvcC(headOf(file));
      if (broken && remade.has(p.id)) continue;
      const ready = written && !broken;
      out.set(v.id, {
        ...p,
        source: v,
        jobId: ready && job ? job.id : null,
        pending: job?.state === "queued" || job?.state === "running",
        broken,
      });
    }
    return out;
  }

  /** Queues the prepare job (dedupe key: the prepared ID) and remembers it; a row whose folder the LRU dropped is redone. */
  async function queuePrepare(c: Candidate) {
    const spec: PrepareSpec = { ...c.spec, source: { path: await absPath(c.source) } };
    // It reads the whole file, for the next start: beside this one it took up to four fifths of the disk's speed.
    const { id } = await jobs.enqueue("transcode.prepare", spec, { dedupeKey: c.id, priority: BACKGROUND });
    if (c.broken) remade.add(c.id);
    await d
      .insert(derivedFile)
      .values({ id: c.id, derivedFrom: c.source.id, jobId: id, createdAt: new Date(now()) })
      .onConflictDoUpdate({ target: derivedFile.id, set: { jobId: id } });
  }

  /** A prepared version's file, or null when the LRU dropped it. */
  async function preparedPath(jobId: string): Promise<string | null> {
    const job = await jobs.row(jobId);
    if (job?.state !== "done") return null;
    const p = join(outputDir(deps.cache, job.id, job.attempt), "prepared.mp4");
    return existsSync(p) ? p : null;
  }

  /** The chosen version's own audio and subtitle (decide() saw them counted on the first version). */
  function fitTracks(
    decision: Decision,
    v: Version,
    lang: string | null,
    audioIndex: number | undefined,
    sub: SubtitleChoice | null,
    alt: string | null = null,
    /** The very track picked by index (a track switch): two of one language (an embedded and a sidecar) stay apart. */
    exact?: Stream,
  ) {
    const audio = pickAudio(v, lang, audioIndex, alt);
    const subtitle = exact && v.streams.includes(exact) ? exact : pickSubtitle(v, sub, audio?.language ?? lang);
    const t = decision.target;
    if (t) {
      t.audio = { ...t.audio, track: audio ? Math.max(0, ordinal(v, audio)) : 0 };
      if (t.burnIn && subtitle) t.burnIn = { ...t.burnIn, track: ordinal(v, subtitle) };
    }
    return { audio, subtitle };
  }

  const choiceOf = (s: Stream | undefined): SubtitleChoice | null =>
    s ? { lang: s.language, forced: s.forced, hearingImpaired: s.hearingImpaired } : null;

  const frameDir = (itemId: string) => join(deps.cache, "frames", itemId);

  /** A stop of a profile's session leaves one frame job at the position, unless that frame is already kept. */
  async function queueFrame(row: Row) {
    const pos = row.positionMs;
    if (!row.profileId || !SAFE_ID.test(row.itemId) || pos < FRAME_BUCKET_MS) return;
    if (row.durationMs && pos > row.durationMs * 0.95) return; // watched to the end: no resume card
    const bucket = Math.round(pos / FRAME_BUCKET_MS);
    if (existsSync(join(frameDir(row.itemId), `${bucket}.jpg`))) return;
    const v = await deps.version(row.versionId);
    if (!v || !videoOf(v)) return;
    await jobs.enqueue(
      "transcode.frame",
      { kind: "frame", source: { path: await absPath(v) }, atS: (bucket * FRAME_BUCKET_MS) / 1000 },
      { dedupeKey: `${row.itemId}@${bucket}` },
    );
  }

  /**
   * TV-N5: a burn-in that failed before its first picture (its job failed, or the player refused the stream's
   * format) makes the next start on this device (the player's own recovery, Retry) play without it and say so, so a
   * burn-in that fails can never make a title unplayable. PLAY-10b: a network error, an end or a gone session is no
   * such failure, and the title's remembered subtitle stays: only that one start skips the burn-in (`keepSub`).
   */
  // shortcut: `lives` is in memory, so after a server restart a burn-in that did play counts as never shown here.
  function dropBurn(row: Row) {
    if (!(row.target as Target | null)?.burnIn || row.subtitleIndex === null) return;
    if (row.jobId && lives.get(row.jobId)?.firstSegmentMs !== undefined) return;
    for (const [k, at] of burnDropped) if (now() - at >= RECOVER_WITHIN_MS) burnDropped.delete(k);
    burnDropped.set(`${row.deviceId} ${row.itemId}`, now());
  }
  /** The subtitle pick a session writes to the play state: its own track's, or the one its dropped burn-in kept. */
  const pickOf = (row: Row, v: Version) =>
    keepSub.has(row.id)
      ? (keepSub.get(row.id) ?? null)
      : choiceOf(v.streams.find((s) => s.index === row.subtitleIndex));

  async function end(row: Row, opts: { by?: string; clean: boolean; failed?: boolean }) {
    tricks.delete(row.id);
    subFiles.delete(row.id);
    otherFiles.delete(row.id);
    keepSub.delete(row.id);
    const chain = recoveries.get(row.id);
    if (chain) unrecovered.set(row.id, { chain, at: now() });
    recoveries.delete(row.id);
    pausedSince.delete(row.id);
    const ended = await d.transaction(async (tx) => {
      const [r] = await tx
        .update(playbackSession)
        .set({
          endedAt: new Date(now()),
          ...(opts.by ? { stoppedBy: "admin" as const } : opts.failed ? { stoppedBy: "error" as const } : {}),
        })
        .where(and(eq(playbackSession.id, row.id), isNull(playbackSession.endedAt)))
        .returning({ jobId: playbackSession.jobId });
      if (!r) return false;
      // A track switch may have replaced the job since `row` was read.
      row = { ...row, jobId: r.jobId };
      if (row.jobId && !opts.failed) await jobs.cancel(row.jobId, { tx });
      if (opts.by) await deps.audit.record(tx, { kind: playbackActivity.stopped, actor: opts.by, subject: row.id });
      await deps.events.emit(tx, { type: "playback.ended", subject: row.id, audience: "admins", data: {} });
      return true;
    });
    if (!ended) return;
    if (!opts.by && !opts.failed)
      await queueFrame(row).catch((err) => deps.log("warn", "resume frame not queued", { err }));
    const live = row.jobId ? lives.get(row.jobId) : undefined;
    if (live) {
      live.ended = true;
      live.wake?.();
    }
    // Given up on before the first picture, with no error from the player: kept all the same, with ffmpeg's capture.
    if (live?.timedOut && live.firstSegmentMs === undefined && !opts.failed) {
      live.capture = true;
      await deps.reports
        .events(row.id, { events: [], waits: live.waits.splice(0), neverStarted: true })
        .catch((err) => deps.log("warn", "report of a start without a picture failed", { err }));
    }
    const close = () =>
      deps.reports.close(row.id, opts.clean).catch((err) => deps.log("warn", "report close failed", { err }));
    // A failed job sent its capture with the failure; nothing else is on its way.
    if (!live || opts.failed || (!live.capture && !live.asked)) return void (await close());
    // A capture is asked for (a player error or a tap just before the end): the worker sends it with its next beat
    // (about a second); the kept report freezes once it is in, or after CAPTURE_WAIT_MS without it.
    void Promise.race([new Promise<void>((done) => (live.captured = done)), sleep(CAPTURE_WAIT_MS)]).then(() => {
      live.captured = undefined; // the sweep may drop it now
      return close();
    });
  }

  /**
   * A done live job queued again from segment n: the new attempt starts there itself (no restart after its first
   * heartbeat). Attempt 0: `waitFor` reads the new attempt from the job row, so a run that ends before its first
   * heartbeat (a short copy) is still found; that heartbeat then counts as a first one.
   */
  async function again(jobId: string, l: Live, n: number): Promise<boolean> {
    const row = await jobs.row(jobId);
    if (!(await jobs.requeue(jobId, { ...(row?.payload as TranscodeSpec), startSegment: n }))) return false;
    Object.assign(l, { startSegment: n, attempt: 0, restartAt: undefined, runStart: n, head: n - 1, playerSegment: n });
    l.restarts++;
    return true;
  }

  async function liveOf(jobId: string, t: Timeline, startSegment: number): Promise<Live> {
    let l = lives.get(jobId);
    if (!l) {
      // After a server restart: rebuild from what persists. The job row has the attempt; the attempt's folder has
      // the segments, and the newest one is the head of the run in progress (older ones are earlier runs).
      const attempt = (await jobs.row(jobId))?.attempt ?? 0;
      let head = startSegment - 1;
      let runStart = startSegment;
      if (attempt) {
        const dir = outputDir(deps.cache, jobId, attempt);
        const files = existsSync(dir) ? readdirSync(dir) : [];
        const have = new Set<number>();
        let newest = 0;
        for (const f of files) {
          const m = SEGMENT.exec(f);
          if (!m) continue;
          const n = Number(m[1]);
          have.add(n);
          const at = statSync(join(dir, f)).mtimeMs;
          if (at >= newest) [newest, head] = [at, n];
        }
        if (have.size) {
          runStart = head;
          while (have.has(runStart - 1)) runStart--;
        }
      }
      l = lives.get(jobId) ?? {
        t,
        attempt,
        startSegment,
        runStart,
        head,
        // The worker keeps its throttle across a server restart; assume it is throttled so steer sends throttle:false (a no-op if not).
        throttled: true,
        capture: false,
        ended: false,
        playerSegment: startSegment,
        fetched: startSegment,
        waits: [],
        restarts: 0,
        throttles: 0,
        startedAt: now(),
      };
      lives.set(jobId, l);
    }
    return l;
  }

  /** Waits until `name` exists in the job's current attempt folder; null after `ms`. */
  async function waitFor(jobId: string, name: string, ms: number): Promise<string | null> {
    const deadline = now() + ms;
    for (;;) {
      const l = lives.get(jobId);
      // The job failed (or the session ended) meanwhile: answer at once instead of after the wait.
      if (l?.ended) return null;
      let attempt = l?.attempt ?? 0;
      if (!attempt) attempt = (await jobs.row(jobId))?.attempt ?? 0;
      if (attempt) {
        const p = join(outputDir(deps.cache, jobId, attempt), name);
        // ffmpeg's HLS muxer creates init.mp4 empty at the start and fills it with the first segment (temp_file
        // covers segments only), so an empty file is not there yet (W3.7: Chrome failed on an empty init).
        if (existsSync(p) && statSync(p).size > 0) return p;
      }
      if (now() >= deadline) return null;
      await sleep(100);
    }
  }

  return {
    limits,

    /** The version's file on disk (the first library folder that has it); 404 catalog.not-found when none does. */
    path: absPath,
    /** The transcode cache size in bytes (`playback.cacheSize`). */
    cacheBytes: () => deps.cacheLimit(),
    requireSpace,

    /**
     * Another module's job folders that the LRU must never evict (video.downloads: prepared files someone still
     * holds). `fn` is asked at every eviction, so the answer is always current.
     */
    hold(fn: () => Promise<Iterable<string>>) {
      holders.push(fn);
    },

    /**
     * The version's extracted text subtitles as files by stream index, as sessions get them: null while the
     * `transcode.subtitles` job runs (queued when it never ran, failed or was evicted).
     */
    async subtitleFiles(v: Version): Promise<Map<number, string> | null> {
      const done = await textSubs(v);
      if (done === undefined) return new Map();
      if (!done) return null;
      const files = new Map<number, string>();
      for (const t of done.result.tracks) {
        const s = subtitleStreams(v)[t.track];
        if (s) files.set(s.index, join(done.dir, t.output));
      }
      touch(done.dir.split("/").at(-2) ?? "");
      return files;
    },

    /** POST /api/v1/playback-sessions */
    async create(c: Caller, input: SessionInput, deviceName: string): Promise<Session> {
      const copies = await deps.catalog.copies(c.viewer, input.itemId);
      // A picked copy (`copyPick`) plays in its own language; only `chosen` is remembered (video.state "Copy picks").
      const pick = input.copyId ? input.copyPick : undefined;
      const chosen = pick === "chosen";
      const defaults = c.profile
        ? await deps.state.defaults(c.profile.id, input.itemId, copies, input.copyId, !!pick)
        : { copyId: input.copyId ?? "", subtitle: null };
      const wanted = input.copyId ?? defaults.copyId;
      const copy = copies.find((x) => x.id === wanted) ?? (input.copyId ? undefined : copies[0]);
      if (!copy) throw new Problem(catalogErrors.notFound);
      const present = copy.versions.filter((v) => !v.missingSince);
      // A picked version plays alone; gone from the copy or unplayable here, the others play and the answer says so.
      const only = input.versionId ? present.filter((v) => v.id === input.versionId) : [];
      let versionDropped = !!input.versionId && !only.length;
      let versions = only.length ? only : present;
      const asked = versions[0];
      if (!asked) throw new Problem(catalogErrors.notFound);

      const key = `${c.deviceId} ${input.itemId}`;
      const dropped = burnDropped.has(key) && now() - (burnDropped.get(key) ?? 0) < RECOVER_WITHIN_MS;
      burnDropped.delete(key);
      const wish = input.subtitle === undefined ? defaults.subtitle : input.subtitle;
      const choice = dropped ? null : wish;
      // Not even a forced picture subtitle then: it would be burned in the same way.
      const unburnt = (x: Stream | undefined) => (dropped && x && isImage(x) ? undefined : x);
      // The sound's language as decideFor() matched it in every version, so fitTracks() picks the same one: the
      // person's remembered one for this title when the best version has it, else the copy's.
      let lang = copy.audioLanguage;
      const remembered = defaults.audioLang ?? null;
      const decideAll = async () => {
        versions = await whole(await analysed(versions), input.startMs ?? 0);
        // The language beats the resolution (video.state "Track memory" 2.): the versions with the remembered sound
        // first, so a 720p with English starts before a 4K without; decide() falls back to the others. Among versions
        // equal on the sound, the ones with the wished subtitle first (a remembered English one only one file has).
        const inLang = (v: Version) => !!remembered && audioStreams(v).some((s) => s.language === remembered);
        const withSub = (v: Version) => !!choice && !!pickSubtitle(v, choice, null);
        const rank = (v: Version) => (inLang(v) ? 0 : 2) + (withSub(v) ? 0 : 1);
        if ((remembered || choice) && versions.length > 1) versions = [...versions].sort((a, b) => rank(a) - rank(b));
        const first = versions[0] ?? asked;
        const audio0 =
          (remembered && audioStreams(first).find((s) => s.language === remembered)) ||
          pickAudio(first, copy.audioLanguage);
        lang = audio0?.language ?? lang;
        return decideFor(
          versions,
          input.deviceProfile,
          audio0,
          unburnt(pickSubtitle(first, choice, audio0?.language ?? copy.audioLanguage)),
          input.audioOffsetMs,
          true,
          copy.audioLanguage,
        );
      };
      const decided = await decideAll()
        .catch((err) => {
          const code = err instanceof Problem ? err.def.code : "";
          if (!only.length || ![playbackErrors.unsupported.code, playbackErrors.unreadable.code].includes(code))
            throw err;
          versionDropped = true;
          versions = present;
          return decideAll();
        })
        .catch(async (err) => {
          if (err instanceof Problem && err.def.code.startsWith("playback."))
            await refused(c, input, deviceName, copy.id, versions[0] ?? asked, err);
          throw err;
        });
      const { decision, version, preparedJob, original } = decided;
      const fitted = fitTracks(decision, version, lang, undefined, choice, copy.audioLanguage);
      const { audio } = fitted;
      const subtitle = unburnt(fitted.subtitle);
      const path = await absPath(version);
      const startMs = Math.min(input.startMs ?? 0, Math.max(0, (version.durationMs ?? 0) - 1000));
      const mode = decision.mode as Row["mode"];
      const id = newId("ps", now());
      const row = await d.transaction(async (tx) => {
        const job =
          mode === "direct-play" || !decision.target
            ? null
            : await startJob(tx, version, path, decision.target, startMs, input.audioOffsetMs ?? 0);
        const jobId = job?.id ?? null;
        const [r] = await tx
          .insert(playbackSession)
          .values({
            id,
            personId: c.personId,
            personName: c.personName,
            profileId: c.profile?.id ?? null,
            profileName: c.profile?.name ?? null,
            deviceId: c.deviceId,
            deviceName,
            platform: input.deviceProfile.platform,
            itemId: input.itemId,
            copyId: copy.id,
            versionId: version.id,
            mode,
            reasons: decision.reasons,
            target: withOffset(decision.target, input.audioOffsetMs),
            source: sourceFacts(version, audio),
            deviceProfile: input.deviceProfile,
            original,
            jobId,
            preparedJob,
            audioIndex: audio?.index ?? null,
            subtitleIndex: subtitle?.index ?? null,
            startMs: job ? job.startMs : startMs,
            positionMs: startMs,
            durationMs: version.durationMs,
            startedAt: new Date(now()),
            heartbeatAt: new Date(now()),
            until: c.cast
              ? new Date(now() + Math.max(0, (version.durationMs ?? 0) - startMs) + CAST_SLACK_MS)
              : c.until === undefined
                ? null
                : new Date(c.until),
          })
          .returning();
        await deps.events.emit(tx, { type: "playback.started", subject: id, audience: "admins", data: {} });
        return r as Row;
      });
      if (dropped) keepSub.set(id, wish);
      const lost = interrupted.get(key);
      interrupted.delete(key);
      // The player says which of its sessions broke (PLAY-10); else a worker loss of this device and item.
      const broke = input.recovers && (await own(c.personId, input.recovers).catch(() => undefined));
      if (broke && broke.itemId === input.itemId) recoveries.set(id, chainOf(broke.id));
      else if (lost && now() - lost.at < RECOVER_WITHIN_MS) recoveries.set(id, chainOf(lost.ps));
      await deps.reports
        .open({
          sessionId: id,
          personId: c.personId,
          personName: c.personName,
          deviceId: c.deviceId,
          deviceName,
          platform: input.deviceProfile.platform,
          deviceProfile: input.deviceProfile,
          itemId: input.itemId,
          copyId: copy.id,
          version,
          decision,
          jobId: row.jobId,
        })
        .catch((err) => deps.log("warn", "report open failed", { err }));
      // A picked copy is a sound pick (video.state "Track memory"): the next start of the title plays that language.
      if (chosen && c.profile)
        await deps.state.remember(c.profile.id, input.itemId, {
          audioLang: audio?.language ?? copy.audioLanguage,
          subtitle: dropped ? wish : choiceOf(subtitle),
        });
      // A subtitle picked from another file of the copy (PLAY-11) is a subtitle pick like the menu's: kept for the title.
      if (input.versionId && input.subtitle !== undefined && !chosen && c.profile)
        await deps.state.remember(c.profile.id, input.itemId, {
          audioLang: audio?.language ?? copy.audioLanguage,
          subtitle: choiceOf(subtitle),
          soundPicked: false,
        });
      const others = copy.versions
        .filter((x) => !x.missingSince && x.id !== version.id && subtitleStreams(x).length)
        .map((x) => ({
          id: x.id,
          subtitles: subtitleStreams(x).map((t) => ({
            index: t.index,
            language: t.language,
            title: t.title,
            forced: t.forced,
            hearingImpaired: t.hearingImpaired,
            image: isImage(t),
          })),
        }));
      if (others.length) otherFiles.set(id, others);
      void this.evictNow().catch((err) => deps.log("warn", "cache eviction failed", { err }));
      const answer: Session = {
        ...(await view(row, version)),
        ...(dropped ? { subtitleDropped: true } : {}),
        ...(versionDropped ? { versionDropped: true } : {}),
      };
      void hurryAround(c.viewer, copy, version, input.itemId).catch((err) =>
        deps.log("warn", "analysis hurry failed", { err }),
      );
      return answer;
    },

    /** PATCH …/{ps}: position, pause, player events. */
    async heartbeat(personId: string, ps: string, hb: z.infer<typeof contract.Heartbeat>) {
      const row = await own(personId, ps);
      if (row.stoppedBy === "admin") return { stop: "admin" as const };
      if (row.stoppedBy === "error") throw new Problem(await failure(row));
      if (row.endedAt) throw new Problem(playbackErrors.stopped);
      await d
        .update(playbackSession)
        .set({
          positionMs: hb.positionMs,
          paused: hb.paused,
          heartbeatAt: new Date(now()),
          ...(hb.paused ? {} : { played: true }),
        })
        .where(eq(playbackSession.id, ps));
      if (!hb.paused) pausedSince.delete(ps);
      else if (!pausedSince.has(ps)) pausedSince.set(ps, now());
      const live = row.jobId ? lives.get(row.jobId) : undefined;
      // The recovery of an interrupted session plays: its report says the player went on by itself.
      // Every broken session of a chain of tries gets the mark, not only the last (PLAY-10b).
      const was = recoveries.get(ps);
      if (was && !hb.paused && !hb.buffering && (!row.jobId || live?.firstSegmentMs !== undefined)) {
        recoveries.delete(ps);
        for (const old of was)
          await deps.reports
            .recovered?.(old, ps)
            .catch((err) => deps.log("warn", "report recovery mark failed", { err }));
      }
      if (live) live.playerSegment = segmentAt(live.t, hb.positionMs);
      const v = await deps.version(row.versionId);
      // A player left paused has nothing new to say: its beats must not overwrite what another device played since.
      const idle = row.paused && hb.paused && hb.positionMs === row.positionMs;
      if (row.profileId && v && !idle) {
        const a = v.streams.find((s) => s.index === row.audioIndex);
        await deps.state.progress(
          row.profileId,
          row.itemId,
          {
            positionMs: hb.positionMs,
            durationMs: row.durationMs,
            versionId: row.versionId,
            edition: v.edition,
            audioLang: a?.language ?? null,
            subtitle: pickOf(row, v),
          },
          { heartbeat: true, origin: row.deviceId },
        );
      }
      if (hb.error && formatRefused(hb.error)) dropBurn(row);
      const waits = live?.waits.splice(0) ?? [];
      const { kept } = await deps.reports.events(ps, {
        events: hb.events,
        ...(hb.error ? { error: hb.error } : {}),
        ...(waits.length ? { waits } : {}),
        ...(live?.firstSegmentMs !== undefined ? { firstSegmentMs: live.firstSegmentMs } : {}),
        ...(live ? { restarts: live.restarts, throttles: live.throttles } : {}),
      });
      if (kept && live) live.capture = true;
      // A session that started before the file's sprites were made gets them here, so the scrubber's frames pop in.
      let trickplay = tricks.get(ps) ?? null;
      if (!trickplay && v) {
        trickplay = await trickplayOf(v, row.until?.getTime(), false).catch(() => null);
        if (trickplay) tricks.set(ps, trickplay);
      }
      // TV-N2: a text subtitle picked before its extraction finished shows once the job is done (looks, never queues).
      let subtitles = subFiles.get(ps) ?? null;
      const picked = v?.streams.find((x) => x.index === row.subtitleIndex);
      if (!subtitles && v && picked && !isImage(picked)) {
        const subs = await subtitlesOf(v, row.until?.getTime(), false).catch(() => new Map<number, string>());
        if (subs.size) {
          subtitles = [...subs].map(([index, url]) => ({ index, url }));
          subFiles.set(ps, subtitles);
        }
      }
      return { stop: null, trickplay, subtitles };
    },

    /** DELETE …/{ps}: `positionMs` is where the player stood (newer than the last heartbeat's). */
    async end(personId: string, ps: string, positionMs?: number) {
      const row = await own(personId, ps);
      if (row.endedAt) return;
      const v = await deps.version(row.versionId);
      const subtitle = v && pickOf(row, v);
      await end(row, { clean: true });
      // Closed where it stood paused: already saved, and another device may have played on (as in `heartbeat`).
      const idle = row.paused && (positionMs ?? row.positionMs) === row.positionMs;
      if (row.profileId && v && !idle)
        await deps.state.progress(
          row.profileId,
          row.itemId,
          {
            positionMs: positionMs ?? row.positionMs,
            durationMs: row.durationMs,
            versionId: row.versionId,
            edition: v.edition,
            audioLang: v.streams.find((s) => s.index === row.audioIndex)?.language ?? null,
            subtitle: subtitle ?? null,
          },
          { session: true, origin: row.deviceId },
        );
    },

    /** POST …/{ps}/tracks: a text subtitle only changes `selected`; anything else is a new stream. */
    async switchTracks(personId: string, ps: string, body: z.infer<typeof contract.TrackSwitch>): Promise<Session> {
      let row = await own(personId, ps);
      if (row.endedAt) throw new Problem(playbackErrors.stopped);
      const v = await deps.version(row.versionId);
      if (!v) throw new Problem(playbackErrors.stopped);
      const audioIndex = body.audio ?? row.audioIndex ?? undefined;
      const audio = pickAudio(v, null, audioIndex);
      const subIndex = body.subtitle === undefined ? row.subtitleIndex : body.subtitle;
      const sub = subIndex === null ? undefined : v.streams.find((s) => s.kind === "subtitle" && s.index === subIndex);
      const target = row.target as Target | null;
      const offset = body.audioOffsetMs ?? offsetOf(row);
      const newStream =
        (body.audio !== undefined && body.audio !== row.audioIndex) ||
        (sub && isImage(sub)) ||
        !!target?.burnIn ||
        offset !== offsetOf(row) ||
        (body.maxHeight !== undefined &&
          (body.maxHeight ?? undefined) !== (row.deviceProfile as DeviceProfile).maxHeight);
      if (!newStream) {
        [row] = (await d
          .update(playbackSession)
          .set({ subtitleIndex: sub?.index ?? null })
          .where(eq(playbackSession.id, ps))
          .returning()) as [Row];
      } else {
        const profile = {
          ...(row.deviceProfile as DeviceProfile),
          ...(body.maxHeight === undefined ? {} : { maxHeight: body.maxHeight ?? undefined }),
        };
        const { decision, preparedJob, original } = await decideFor(
          [v],
          profile,
          audio,
          sub,
          offset,
          false,
          null,
          !!row.jobId,
        );
        fitTracks(decision, v, audio?.language ?? null, audio?.index, choiceOf(sub), null, sub);
        const path = await absPath(v);
        const old = row;
        const next = await d.transaction(async (tx) => {
          const [cur] = await tx
            .select({ jobId: playbackSession.jobId, endedAt: playbackSession.endedAt })
            .from(playbackSession)
            .where(eq(playbackSession.id, ps))
            .for("update");
          if (!cur || cur.endedAt) throw new Problem(playbackErrors.stopped);
          // Another switch came first: this one starts over from what that one left.
          if (cur.jobId !== old.jobId) return null;
          if (old.jobId) await jobs.cancel(old.jobId, { tx });
          const job =
            decision.mode === "direct-play" || !decision.target
              ? null
              : await startJob(tx, v, path, decision.target, body.positionMs, offset);
          const jobId = job?.id ?? null;
          const [r] = await tx
            .update(playbackSession)
            .set({
              mode: decision.mode as Row["mode"],
              reasons: decision.reasons,
              deviceProfile: profile,
              original,
              target: withOffset(decision.target, offset),
              source: sourceFacts(v, audio),
              jobId,
              preparedJob,
              audioIndex: audio?.index ?? null,
              subtitleIndex: sub?.index ?? null,
              startMs: job ? job.startMs : body.positionMs,
              // Paused: the next heartbeat says where it stands, so a seek just before the switch is still saved.
              ...(old.paused ? {} : { positionMs: body.positionMs }),
            })
            .where(eq(playbackSession.id, ps))
            .returning();
          return r as Row;
        });
        if (!next) return this.switchTracks(personId, ps, body);
        row = next;
        if (old.jobId) lives.delete(old.jobId);
        const fallback = old.mode === "direct-play" && row.mode !== "direct-play";
        if (fallback || row.jobId)
          await deps.reports
            .events(ps, { events: [], ...(fallback ? { fallback } : {}), ...(row.jobId ? { jobId: row.jobId } : {}) })
            .catch(() => ({ kept: false }));
      }
      if (row.profileId)
        await deps.state.remember(row.profileId, row.itemId, {
          audioLang: audio?.language ?? null,
          subtitle: choiceOf(sub),
          soundPicked: body.audio !== undefined,
        });
      return view(row, v);
    },

    /** Called on every heartbeat of a live attempt (core.workers `steer`). Synchronous: in-memory state only. */
    steer(s: { jobId: string; attempt: number; lastSegment?: number; captured?: boolean }): SteerAnswer {
      const l = lives.get(s.jobId);
      if (!l) return {};
      if (s.captured) {
        l.asked = false;
        l.captured?.();
      }
      if (l.ended) {
        // Ended with a capture still to come: the worker sends it before it stops (PLAY-5).
        if (!l.capture && !l.asked) return { cancel: true };
        l.capture = false;
        l.asked = true;
        return { cancel: true, capture: true };
      }
      if (s.attempt !== l.attempt) {
        // A new attempt (first claim, or the old one died) starts at the spec's segment in a fresh folder:
        // the run starts again where the player is, so its segments count as near and none restarts twice.
        const first = l.attempt === 0;
        l.attempt = s.attempt;
        if (!first) {
          l.runStart = l.playerSegment;
          l.head = l.runStart - 1;
          if (l.runStart !== l.startSegment) l.restartAt = l.runStart;
        }
      }
      if (s.lastSegment !== undefined && s.lastSegment >= l.runStart - 1) l.head = Math.max(l.head, s.lastSegment);
      const out: { throttle?: boolean; restartAt?: number; capture?: boolean } = {};
      if (l.restartAt !== undefined) {
        out.restartAt = l.restartAt;
        // This beat's lastSegment is the old run's: a backward seek (one segment before the run) otherwise reads
        // its far head as written ahead and throttles the new run before it writes the segment (APP-65: 503).
        l.head = l.restartAt - 1;
        l.restartAt = undefined;
        if (l.throttled) {
          l.throttled = false;
          out.throttle = false;
        }
      } else {
        const ahead = startOf(l.t, l.head) - startOf(l.t, Math.max(l.playerSegment, l.fetched));
        if (!l.throttled && ahead > THROTTLE_ON_MS) {
          l.throttled = true;
          l.throttles++;
          out.throttle = true;
        } else if (l.throttled && ahead < THROTTLE_OFF_MS) {
          l.throttled = false;
          out.throttle = false;
        }
      }
      if (l.capture) {
        l.capture = false;
        l.asked = true;
        out.capture = true;
      }
      // Every answer carries the throttle as the server sees it, not only its changes: an answer lost on the way (a
      // beat that timed out after the server moved on) otherwise left ffmpeg paused while the server thought it ran.
      out.throttle ??= l.throttled;
      return out;
    },

    /**
     * `steer` for the heartbeat route: an answer with no news is held up to `holdMs` (STEER_HOLD_MS) until a far seek,
     * the session's end or a fetch past the throttle wakes it, then asked again (PLAY-13).
     */
    async steerHeld(s: Parameters<typeof this.steer>[0], holdMs = STEER_HOLD_MS): Promise<SteerAnswer> {
      const before = lives.get(s.jobId)?.throttled;
      const first = this.steer(s);
      const l = lives.get(s.jobId);
      const news = first.restartAt !== undefined || first.capture || first.cancel || l?.throttled !== before;
      if (!l || news || holdMs <= 0) return first;
      await new Promise<void>((done) => {
        const timer = setTimeout(done, holdMs);
        l.wake = () => {
          clearTimeout(timer);
          done();
        };
      });
      l.wake = undefined;
      return this.steer({ jobId: s.jobId, attempt: s.attempt });
    },

    /** GET /s/{token}/hls/{jb}/{name}: playlists and segments of a session's live job. */
    async hls(jobId: string, name: string): Promise<Response> {
      const [row] = await d.select().from(playbackSession).where(eq(playbackSession.jobId, jobId));
      if (!row) return new Response(null, { status: 404 });
      if (row.endedAt) return gone(row);
      const target = row.target as Target;
      const t = lives.get(jobId)?.t ?? (await timelineOf(target, row.versionId, row.durationMs));
      const m3u8 = { "Content-Type": "application/vnd.apple.mpegurl", "Cache-Control": "private, no-cache" };
      if (name === "media.m3u8")
        return new Response(mediaPlaylist(t, target.segmentType, row.startMs), { headers: m3u8 });
      if (name === "master.m3u8")
        return new Response(masterPlaylist(target, row.source as SourceFacts), { headers: m3u8 });
      const seg = SEGMENT.exec(name);
      if (name !== "init.mp4" && !seg) return new Response(null, { status: 404 });
      const l = await liveOf(jobId, t, segmentAt(t, row.startMs));
      let path: string | null;
      const t0 = now();
      if (!seg) path = await waitFor(jobId, name, WAIT_FAR_MS);
      else {
        const n = Number(seg[1]);
        l.fetched = n;
        if (l.throttled) l.wake?.();
        path = await waitFor(jobId, name, 0);
        const job = path ? null : await jobs.row(jobId);
        // Parked (cancelled after PARK_MS of pause) while its session stays open: run again from the asked segment.
        if (job?.state === "cancelled") await again(jobId, l, n);
        else if (job?.state === "done") {
          // The job ran to its end. Past what its last run wrote, the file ends early (truncated): no wait, no 503
          // loop. Before where that run began, the player seeks back into what it skipped: the job runs again from
          // there (W14.10: a resume near the end, then a seek back, answered 404 for good).
          // A restart the worker never took (its run ended first) is such a seek too.
          if (n >= l.runStart && l.restartAt === undefined) return new Response(null, { status: 404 });
          await again(jobId, l, n);
        }
        if (!path) {
          // The next one is always near, however long its GOP; beyond it, near is within NEAR_MS.
          const near =
            n >= l.runStart && (n <= l.head + 1 || startOf(t, n) - startOf(t, Math.max(l.head, 0)) <= NEAR_MS);
          if (!near) {
            // A far seek: the worker stops and starts again at n, in the same attempt and folder.
            l.restartAt = n;
            l.runStart = n;
            l.head = n - 1;
            l.restarts++;
            l.playerSegment = n;
            l.wake?.();
          }
          path = await waitFor(jobId, name, near ? WAIT_NEAR_MS : WAIT_FAR_MS);
          l.waits.push({ segment: n, ms: now() - t0, outcome: path ? "served" : "timeout" });
          if (l.waits.length > 200) l.waits.shift();
        }
        // A written segment of the current run is progress too (heartbeats come only every few seconds), counted
        // only as far as the folder holds every segment from the head on. After a far seek back, a request of the old
        // run, cut by the player but still waiting here, is answered with what the old ffmpeg wrote as it was killed:
        // taken as the head, that throttled the new run before its first segment (PLAY-6: 25 s stall).
        if (path && n >= l.runStart)
          while (l.head < n && existsSync(join(dirname(path), segmentName(l.head + 1, target.segmentType)))) l.head++;
        if (path && l.firstSegmentMs === undefined) l.firstSegmentMs = now() - l.startedAt;
      }
      if (!path && l.ended) {
        const [ended] = await d.select().from(playbackSession).where(eq(playbackSession.id, row.id));
        return gone(ended ?? row);
      }
      if (!path) {
        l.timedOut = true;
        return new Response(null, { status: 503, headers: { "Retry-After": "1" } });
      }
      touch(jobId);
      return new Response(Bun.file(path), {
        headers: {
          "Content-Type": name.endsWith(".ts") ? "video/mp2t" : "video/mp4",
          "Cache-Control": "private, max-age=3600",
        },
      });
    },

    /** GET /s/{token}/v/{ps}: the file itself, by range; open sessions and those ended under 6 h ago. */
    async direct(ps: string, range: string | undefined): Promise<Response> {
      const [row] = await d.select().from(playbackSession).where(eq(playbackSession.id, ps));
      if (row?.mode !== "direct-play") return new Response(null, { status: 404 });
      // A guest or cast session's file closes with the session (no grace) and at its expiry.
      if (row.until && (row.endedAt || row.until.getTime() <= now())) return new Response(null, { status: 410 });
      if (row.endedAt && (row.stoppedBy === "admin" || row.endedAt.getTime() < now() - DIRECT_GRACE_MS))
        return new Response(null, { status: 410 });
      if (row.preparedJob) {
        const p = await preparedPath(row.preparedJob);
        if (!p) return new Response(null, { status: 404 });
        touch(row.preparedJob);
        return rangeResponse(p, range, "video/mp4");
      }
      const version = await deps.version(row.versionId);
      if (!version) return new Response(null, { status: 404 });
      return rangeResponse(await absPath(version), range, mimeOf(version.container));
    },

    /**
     * The signed URL of the item's kept frame when it is within 30 s of `positionMs`, else null. Synchronous: one
     * small folder read per card.
     */
    frameUrl(itemId: string, positionMs: number): string | null {
      if (!SAFE_ID.test(itemId)) return null;
      let names: string[];
      try {
        names = readdirSync(frameDir(itemId));
      } catch {
        return null;
      }
      const near = names
        .flatMap((n) => (/^\d+\.jpg$/.test(n) ? [Number.parseInt(n, 10)] : []))
        .filter((b) => Math.abs(b * FRAME_BUCKET_MS - positionMs) <= FRAME_NEAR_MS)
        .sort((a, b) => Math.abs(a * FRAME_BUCKET_MS - positionMs) - Math.abs(b * FRAME_BUCKET_MS - positionMs))[0];
      return near === undefined ? null : `${deps.share.url(`frame/${itemId}`)}/${near}.jpg`;
    },

    /** GET /s/{token}/frame/{item}/{bucket}.jpg */
    frame(itemId: string, name: string): Response {
      const p = join(frameDir(itemId), name);
      if (!SAFE_ID.test(itemId) || !/^\d+\.jpg$/.test(name) || !existsSync(p))
        return new Response(null, { status: 404 });
      return new Response(Bun.file(p), {
        headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400" },
      });
    },

    /** GET /s/{token}/sub/{mf}/sub_N.vtt and /s/{token}/trick/{mf}/sprite_N.jpg from the extraction folders. */
    async extract(fileId: string, kind: "subtitles" | "trickplay", name: string): Promise<Response> {
      const [x] = await d
        .select()
        .from(playbackExtract)
        .where(and(eq(playbackExtract.fileId, fileId), eq(playbackExtract.kind, kind)));
      const job = x ? await jobs.row(x.jobId) : null;
      if (job?.state !== "done") return new Response(null, { status: 404 });
      const p = join(outputDir(deps.cache, job.id, job.attempt), name);
      if (!existsSync(p)) return new Response(null, { status: 404 });
      touch(job.id);
      return new Response(Bun.file(p), {
        headers: {
          "Content-Type": kind === "subtitles" ? "text/vtt; charset=utf-8" : "image/jpeg",
          "Cache-Control": "private, max-age=86400",
        },
      });
    },

    /** Admin: every open session, newest first. */
    async list(): Promise<z.infer<typeof contract.NowPlaying>[]> {
      const rows = await d
        .select()
        .from(playbackSession)
        .where(isNull(playbackSession.endedAt))
        .orderBy(desc(playbackSession.startedAt));
      const workers = rows.some((r) => r.jobId) ? await deps.workers() : [];
      const names = await deps.itemNames?.(rows.map((r) => r.itemId));
      return Promise.all(
        rows.map(async (r) => {
          const job = r.jobId ? await jobs.row(r.jobId) : null;
          const w = workers.find((x) => x.id === job?.claimedBy);
          const n = names?.get(r.itemId);
          return {
            id: r.id,
            person: { id: r.personId, name: r.personName },
            profileName: r.profileName,
            device: { name: r.deviceName, platform: r.platform },
            item: { id: r.itemId, name: n?.name ?? "", titleName: n?.titleName ?? "" },
            mode: r.mode,
            reasons: r.reasons,
            positionMs: r.positionMs,
            durationMs: r.durationMs,
            paused: r.paused,
            startedAt: r.startedAt.toISOString(),
            worker: w ? { id: w.id, name: w.name, backend: w.capabilities.backend } : null,
          };
        }),
      );
    },

    /** Admin stop: the player closes at its next heartbeat. */
    async stop(ps: string, by: string) {
      const [row] = await d.select().from(playbackSession).where(eq(playbackSession.id, ps));
      if (!row || row.endedAt) throw new Problem(playbackErrors.sessionNotFound);
      await end(row, { by, clean: true });
    },

    /**
     * Closes sessions without a heartbeat for a minute (a paused one that played: 30 min), parks the live job of one
     * paused for 15 min, then trims the cache.
     */
    async sweep() {
      const stale = await d
        .select()
        .from(playbackSession)
        .where(
          and(
            isNull(playbackSession.endedAt),
            lt(playbackSession.heartbeatAt, new Date(now() - IDLE_MS)),
            or(
              eq(playbackSession.paused, false),
              eq(playbackSession.played, false),
              lt(playbackSession.heartbeatAt, new Date(now() - PAUSED_IDLE_MS)),
            ),
          ),
        );
      for (const r of stale) await end(r, { clean: true });
      // Paused for PARK_MS: the live job goes, its worker slot is free; the session and its written segments stay.
      for (const [ps, since] of pausedSince) {
        if (now() - since < PARK_MS) continue;
        const [r] = await d
          .select({ jobId: playbackSession.jobId })
          .from(playbackSession)
          .where(and(eq(playbackSession.id, ps), isNull(playbackSession.endedAt)));
        if (r?.jobId && (await jobs.cancel(r.jobId).catch(() => false)))
          deps.log("info", "paused stream parked", { session: ps, jobId: r.jobId });
      }
      // An ended job whose capture is still to come stays until it came or its end stopped waiting (PLAY-5).
      for (const [id, l] of lives) if (l.ended && !l.captured) lives.delete(id);
      await this.evictNow();
    },

    /**
     * Trims the transcode cache to the setting; the folders of open sessions and held ones stay. A call while one
     * runs waits for that one (a session start during the sweep's walk does not walk the cache a second time).
     */
    evictNow(): Promise<string[]> {
      evicting ??= evictOnce().finally(() => {
        evicting = null;
      });
      return evicting;
    },

    /**
     * A finished job (core.jobs `job.finished`): a probe queues the file's keyframe index, the index is stored, and
     * a live job that failed ends its session at once with `playback.failed` (W3.10: the origin answered 503 for
     * minutes after ffmpeg had exited). A retried attempt is `job.queued`, not finished, so it plays on.
     */
    async jobFinished(jobId: string) {
      const job = await jobs.row(jobId);
      if (!job) return;
      // A worker's analysis (attempt 0 came from the cache itself) is kept for the next reset (spec.md).
      if (job.state === "done" && job.attempt > 0 && (ANALYSIS_KINDS as readonly string[]).includes(job.kind)) {
        try {
          analysis.store(job.kind, job.payload, job.result, outputDir(deps.cache, job.id, job.attempt));
        } catch (err) {
          deps.log("warn", "analysis cache write failed", { kind: job.kind, err });
        }
      }
      if (job.kind === "transcode.probe" && job.state === "done" && job.dedupeKey) {
        const p = ProbeResult.safeParse(job.result);
        const path = (job.payload as { source?: { path?: string } } | null)?.source?.path;
        const video = p.success && p.data.streams.some((x) => x.type === "video" && !PICTURES.has(x.codec ?? ""));
        if (video && path) await queueKeyframes(job.dedupeKey, path);
        // A new file (or one someone watches) gets its sprites now, at its tier; the others wait for the backfill.
        const tier = video ? await deps.priority?.(job.dedupeKey) : undefined;
        if (video && (isHot(job.dedupeKey) || tier === undefined || tier <= TIER.recent)) {
          const v = await deps.version(job.dedupeKey);
          if (v) await trickplayOf(v, undefined, true, tier);
        }
        if (video && isHot(job.dedupeKey)) await jobs.hurry([job.dedupeKey]);
      } else if (
        (job.kind === "transcode.keyframes" || job.kind === "transcode.keyframes-scan") &&
        job.state === "done" &&
        job.dedupeKey
      ) {
        const r = KeyframesResult.safeParse(job.result);
        if (!r.success) return;
        if (r.data.needsScan) {
          // No usable container index: the whole file, behind every index job (the scans among themselves by
          // what people see), unless someone plays it.
          const tier = await deps.priority?.(job.dedupeKey);
          await jobs.enqueue("transcode.keyframes-scan", job.payload, {
            dedupeKey: job.dedupeKey,
            priority: tier === undefined ? undefined : SCAN_BEHIND + tier,
          });
          if (isHot(job.dedupeKey)) await jobs.hurry([job.dedupeKey]);
          return;
        }
        await d
          .insert(playbackKeyframes)
          .values({ fileId: job.dedupeKey, timesMs: r.data.timesMs })
          .onConflictDoUpdate({ target: playbackKeyframes.fileId, set: { timesMs: r.data.timesMs } });
        cuts.delete(job.dedupeKey);
        await retrick(job.dedupeKey);
      } else if (
        (job.kind === "transcode.keyframes" || job.kind === "transcode.keyframes-scan") &&
        job.state === "failed" &&
        job.dedupeKey
      ) {
        await retrick(job.dedupeKey);
      } else if (job.kind === "transcode.trickplay") {
        if (job.state === "failed" && job.dedupeKey) await retrick(job.dedupeKey);
        // One sprite job ended: the backfill queues the next file without waiting for its minute.
        void backfill().catch((err) => deps.log("warn", "sprite backfill failed", { err }));
      } else if (job.kind === "transcode.frame" && job.state === "done" && job.dedupeKey) {
        const at = job.dedupeKey.lastIndexOf("@");
        const itemId = job.dedupeKey.slice(0, at);
        const bucket = job.dedupeKey.slice(at + 1);
        const src = join(outputDir(deps.cache, job.id, job.attempt), "frame.jpg");
        if (at > 0 && SAFE_ID.test(itemId) && /^\d+$/.test(bucket) && existsSync(src)) {
          const dir = frameDir(itemId);
          mkdirSync(dir, { recursive: true });
          copyFileSync(src, join(dir, `${bucket}.part`));
          renameSync(join(dir, `${bucket}.part`), join(dir, `${bucket}.jpg`));
          // The newest stop replaces the old frame.
          for (const n of readdirSync(dir)) if (n !== `${bucket}.jpg`) rmSync(join(dir, n), { force: true });
        }
      } else if (job.kind === "transcode.live" && job.state === "done") {
        // Its ffmpeg reached the end of the file before the worker took a far seek's restart: run again from there.
        const l = lives.get(jobId);
        if (l && !l.ended && l.restartAt !== undefined) await again(jobId, l, l.restartAt);
      } else if (job.kind === "transcode.live" && job.state === "failed") {
        const [row] = await d
          .select()
          .from(playbackSession)
          .where(and(eq(playbackSession.jobId, jobId), isNull(playbackSession.endedAt)));
        if (!row) return;
        dropBurn(row);
        await end(row, { clean: false, failed: true });
        // ponytail: in memory, so a server restart between the loss and the new session loses only the report's mark.
        if (NOT_THE_FILE.has(job.error ?? "")) {
          // Losses nobody came back to within the window go, so a worker that keeps failing grows nothing.
          for (const [k, v] of interrupted) if (now() - v.at >= RECOVER_WITHIN_MS) interrupted.delete(k);
          interrupted.set(`${row.deviceId} ${row.itemId}`, { ps: row.id, at: now() });
        }
      }
    },

    /**
     * Library files for the self-test's Dolby Vision cases (core.workers `selftestSources`): ffmpeg cannot write
     * an RPU, so without a real source no worker ever proves a DV tone map and DV 5 is unplayable (W3.10).
     */
    async selftestSources() {
      const out: { "dv-5"?: { path: string }; "dv-8.1"?: { path: string } } = {};
      for (const [id, profile] of [
        ["dv-5", 5],
        ["dv-8.1", 8],
      ] as const) {
        const [r] = await d
          .select({ id: mediaStream.fileId })
          .from(mediaStream)
          .innerJoin(mediaFile, eq(mediaFile.id, mediaStream.fileId))
          .where(and(eq(mediaStream.hdr, "dv"), eq(mediaStream.dvProfile, profile), isNull(mediaFile.missingSince)))
          .limit(1);
        const v = r ? await deps.version(r.id) : undefined;
        if (v) out[id] = { path: await absPath(v).catch(() => "") };
        if (out[id]?.path === "") delete out[id];
      }
      return out;
    },

    /** `playback.warm`: tops up the sprite backfill (`backfill`). */
    warm: () => backfill(),

    /**
     * core.workers `busy`: a playback session is open, so background jobs (the backfill) wait. One paused for
     * `PAUSED_IDLE_MS` no longer counts: a TV left paused overnight keeps heartbeating and its session open.
     */
    async playing(): Promise<boolean> {
      const open = await d
        .select({ id: playbackSession.id, paused: playbackSession.paused })
        .from(playbackSession)
        .where(isNull(playbackSession.endedAt));
      return open.some((r) => !r.paused || now() - (pausedSince.get(r.id) ?? now()) < PAUSED_IDLE_MS);
    },

    /** core.files `guard`: which of these files someone is watching (as `playing` counts it). */
    async inUse(fileIds: string[]): Promise<Set<string>> {
      const open = await d
        .select({ id: playbackSession.id, paused: playbackSession.paused, file: playbackSession.versionId })
        .from(playbackSession)
        .where(isNull(playbackSession.endedAt));
      const asked = new Set(fileIds);
      return new Set(
        open
          .filter((r) => asked.has(r.file) && (!r.paused || now() - (pausedSince.get(r.id) ?? now()) < PAUSED_IDLE_MS))
          .map((r) => r.file),
      );
    },

    /** An admin renamed or moved a file: its cached analysis follows it. */
    moved: (from: string, to: string) => analysis.moved(from, to),

    /** core.jobs `answerFrom` for the analysis kinds: a cached result, its sprites linked into the job's folder. */
    answer: async (kind: string, payload: unknown, jobId: string) =>
      analysis.lookup(kind, payload, outputDir(deps.cache, jobId, 0)),

    /** Tests: the in-memory steering state of a job. */
    live: (jobId: string) => lives.get(jobId),
    /** Tests: how many worker losses wait for their recovery. */
    waitingRecoveries: () => interrupted.size,
  };

  /** Why a session's live job ended it: the file (`playback.failed`) or its worker (`playback.interrupted`). */
  async function failure(row: Row) {
    const job = row.jobId ? await jobs.row(row.jobId) : undefined;
    return NOT_THE_FILE.has(job?.error ?? "") ? playbackErrors.interrupted : playbackErrors.failed;
  }

  /** 410 for an ended session's stream; when its job failed, with the problem the player can name. */
  async function gone(row: Row) {
    return row.stoppedBy === "error"
      ? problemResponse(new Problem(await failure(row)))
      : new Response(null, { status: 410 });
  }

  function touch(jobId: string) {
    const dir = join(deps.cache, "jobs", jobId);
    try {
      if (statSync(dir).mtimeMs < now() - 60_000) utimesSync(dir, new Date(now()), new Date(now()));
    } catch {}
  }
}

export type Playback = ReturnType<typeof createPlayback>;
