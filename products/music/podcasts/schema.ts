// music.podcasts' tables (spec.md). A feed is stored once and shared by its subscribers (profiles); episodes are
// files on the data volume (`$CATODI_DATA/podcasts/`) under the size cap; resume points per profile.
import { profile } from "@catodi/profiles";
import {
  bigint,
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const musicEpisodeState = pgEnum("music_episode_state", [
  "remote",
  "queued",
  "downloading",
  "stored",
  "failed",
  "evicted",
]);

export const musicPodcast = pgTable("music_podcast", {
  /** `pc_…` */
  id: text().primaryKey(),
  feedUrl: text("feed_url").notNull().unique(),
  title: text().notNull(),
  author: text(),
  description: text(),
  /** Relative to the data volume; null without a cover. */
  artPath: text("art_path"),
  /** HTTP validators of the last fetch, so an unchanged feed costs one 304. */
  etag: text(),
  lastModified: text("last_modified"),
  lastRefreshAt: timestamp("last_refresh_at", { withTimezone: true }),
  lastError: text("last_error"),
  /** The feed says explicit as a whole: hidden from kids profiles. */
  explicit: boolean().notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

export const musicPodcastSubscription = pgTable(
  "music_podcast_subscription",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    podcastId: text("podcast_id")
      .notNull()
      .references(() => musicPodcast.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.profileId, t.podcastId] })],
);

export const musicEpisode = pgTable(
  "music_episode",
  {
    /** `ep_…` */
    id: text().primaryKey(),
    podcastId: text("podcast_id")
      .notNull()
      .references(() => musicPodcast.id, { onDelete: "cascade" }),
    /** The feed's guid (or the enclosure URL without one): unique per podcast. */
    guid: text().notNull(),
    title: text().notNull(),
    description: text(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    durationMs: integer("duration_ms"),
    explicit: boolean().notNull().default(false),
    enclosureUrl: text("enclosure_url").notNull(),
    state: musicEpisodeState().notNull().default("remote"),
    /** Relative to the data volume while stored. */
    filePath: text("file_path"),
    bytes: bigint({ mode: "number" }),
    storedAt: timestamp("stored_at", { withTimezone: true }),
  },
  (t) => [index("music_episode_podcast").on(t.podcastId), uniqueIndex("music_episode_guid").on(t.podcastId, t.guid)],
);

export const musicEpisodeProgress = pgTable(
  "music_episode_progress",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    episodeId: text("episode_id")
      .notNull()
      .references(() => musicEpisode.id, { onDelete: "cascade" }),
    positionMs: integer("position_ms").notNull(),
    completed: boolean().notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.profileId, t.episodeId] })],
);
