// music.queue's tables (spec.md): one queue row per profile, and one row per listen. music.discover (W7.3) reads
// `music_play` for history, charts and mixes; only music.queue and music.sync write it.
import { person } from "@catodi/identity";
import { profile } from "@catodi/profiles";
import { bigint, boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/** One profile's queue (`QueueState` without `version`) and where its playback is. */
export const musicQueue = pgTable("music_queue", {
  profileId: text("profile_id")
    .primaryKey()
    .references(() => profile.id, { onDelete: "cascade" }),
  personId: text("person_id")
    .notNull()
    .references(() => person.id, { onDelete: "cascade" }),
  /** Counts accepted ops. */
  version: integer().notNull().default(0),
  // ponytail: the whole queue is rewritten on every op (at most 5 000 small items); split into rows if that shows.
  state: jsonb().notNull(),
  /** The session (`dv_`) that makes the sound. No foreign key: a revoked device is cleared by the sweep. */
  activeDeviceId: text("active_device_id"),
  itemId: text("item_id"),
  positionMs: integer("position_ms").notNull().default(0),
  playing: boolean().notNull().default(false),
  positionAt: timestamp("position_at", { withTimezone: true }).notNull(),
  /** The newest accepted ops `[opId, version, deviceId][]`: an op sent again after a lost answer is not applied twice. */
  recentOps: jsonb("recent_ops").notNull().default([]),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

/** One listen. Kept when the track or the device goes away, so neither is a foreign key. */
export const musicPlay = pgTable(
  "music_play",
  {
    personId: text("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    /** The client's event id, per person: a resend changes nothing. */
    id: text().notNull(),
    /** The session's profile when it was heard; null (a session without one) counts for the person's first profile. */
    profileId: text("profile_id").references(() => profile.id, { onDelete: "cascade" }),
    /** Grows with every stored listen, in the order they arrive (a late, offline one too): the scrobbler's cursor. */
    seq: bigint({ mode: "number" }).generatedAlwaysAsIdentity().notNull(),
    trackId: text("track_id").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    playedMs: integer("played_ms").notNull(),
    completed: boolean().notNull(),
    deviceId: text("device_id"),
    contextKind: text("context_kind"),
    contextId: text("context_id"),
    contextTitle: text("context_title"),
  },
  (t) => [
    primaryKey({ columns: [t.personId, t.id] }),
    index("music_play_person_started").on(t.personId, t.startedAt),
    index("music_play_track").on(t.trackId),
    index("music_play_seq").on(t.seq),
  ],
);
