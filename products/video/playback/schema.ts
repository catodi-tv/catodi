// video.playback's tables (spec.md): one row per playback session, the jobs that extracted a file's subtitles
// and trickplay sprites into the transcode cache, and the prepared versions written there.
import type { DevicePlatform, Reason } from "@catodi/playback-decision";
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

export const playbackSession = pgTable(
  "playback_session",
  {
    /** `ps_…` */
    id: text().primaryKey(),
    personId: text("person_id").notNull(),
    /** Names as they were at the start, for now playing (no join into core tables). */
    personName: text("person_name").notNull(),
    profileId: text("profile_id"),
    profileName: text("profile_name"),
    deviceId: text("device_id").notNull(),
    deviceName: text("device_name").notNull(),
    platform: text().notNull().$type<DevicePlatform>(),
    itemId: text("item_id").notNull(),
    copyId: text("copy_id").notNull(),
    versionId: text("version_id").notNull(),
    mode: text().notNull().$type<"direct-play" | "direct-stream" | "transcode">(),
    reasons: jsonb().notNull().$type<Reason[]>(),
    /** decide()'s target; null for direct play. */
    target: jsonb(),
    /** The source's video facts for the master playlist (`SourceFacts`). */
    source: jsonb(),
    /** The device profile as sent, to decide again on a track switch. */
    deviceProfile: jsonb("device_profile").notNull(),
    /** The picture plays as it is without the person's Quality cap (offer Original, W12.0). */
    original: boolean().notNull().default(false),
    /** The current `transcode.live` job; null for direct play. A new stream (track switch) gets a new job. */
    jobId: text("job_id"),
    /** Direct play of a prepared version: the `transcode.prepare` job whose `prepared.mp4` is served. */
    preparedJob: text("prepared_job"),
    audioIndex: integer("audio_index"),
    subtitleIndex: integer("subtitle_index"),
    startMs: integer("start_ms").notNull(),
    positionMs: integer("position_ms").notNull(),
    durationMs: integer("duration_ms"),
    paused: boolean().notNull().default(false),
    /** A heartbeat once said playing: only then does a pause keep the session for `PAUSED_IDLE_MS`. */
    played: boolean().notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** Guest sessions (video.guest): the link's expiry, which caps the session's capability URLs. */
    until: timestamp({ withTimezone: true }),
    /** `admin`: an admin stopped it; `error`: its live job failed. The next heartbeat says so. */
    stoppedBy: text("stopped_by").$type<"admin" | "error">(),
  },
  (t) => [index("playback_session_job").on(t.jobId), index("playback_session_open").on(t.endedAt)],
);

/** One extraction job per file and kind; its outputs live in the job's cache folder (the LRU may drop them). */
export const playbackExtract = pgTable(
  "playback_extract",
  {
    fileId: text("file_id").notNull(),
    kind: text().notNull().$type<"subtitles" | "trickplay">(),
    jobId: text("job_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.fileId, t.kind] })],
);

/** A file's video keyframe times (the `transcode.keyframes` job, D19): a copied video's segments are its GOPs. */
export const playbackKeyframes = pgTable("playback_keyframes", {
  fileId: text("file_id").primaryKey(),
  timesMs: jsonb("times_ms").notNull().$type<number[]>(),
});

/**
 * A prepared version of a source file (architecture §7 `derived_file`, origin `prepared`): its `prepared.mp4` lives
 * in the job's cache folder, so the LRU may drop it like any other; the next session that needs it queues it again.
 */
export const derivedFile = pgTable(
  "derived_file",
  {
    /** SHA-256 of the source's ID and size and the spec: a replaced file or a new rule is a new row. */
    id: text().primaryKey(),
    /** The source `media_file` (`mf_…`). */
    derivedFrom: text("derived_from").notNull(),
    origin: text().notNull().$type<"prepared">().default("prepared"),
    jobId: text("job_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("derived_file_from").on(t.derivedFrom)],
);

/** A person's playback behaviour (W14.2), one row once they change anything; no row means the defaults. */
export const playbackSetting = pgTable("playback_setting", {
  personId: text("person_id").primaryKey(),
  intro: text().notNull().default("button"),
  recap: text().notNull().default("button"),
  credits: text().notNull().default("button"),
  autoplayNextSeconds: integer("autoplay_next_seconds").notNull().default(10),
  stillWatchingAfter: integer("still_watching_after").notNull().default(3),
});
