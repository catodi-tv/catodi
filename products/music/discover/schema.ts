// music.discover's tables (spec.md): what ListenBrainz answered (charts, "created for you"), radio memory, mixes,
// the outside accounts (ListenBrainz, Last.fm) and the scrobble outbox. Wrapped and history have no table: they
// are computed from the plays (music.queue's, through the sources port).
import { profile } from "@catodi/profiles";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const musicService = pgEnum("music_service", ["listenbrainz", "lastfm"]);
export const musicMixKind = pgEnum("music_mix_kind", ["daily", "genre", "rediscover", "new"]);

/**
 * Answers of ListenBrainz kept so the screens work while it is down. `owner` "" = for everyone (charts), else a
 * profile ID ("created for you"). Never a token in `body`.
 */
export const musicDiscoverCache = pgTable(
  "music_discover_cache",
  {
    owner: text().notNull().default(""),
    key: text().notNull(),
    body: jsonb().notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.owner, t.key] })],
);

/**
 * How many people ListenBrainz has seen listen to an album, artist or track of the library (`music.popularity`).
 * music.library and music.taste sort by it. No foreign keys: the music IDs are stable, a file that comes back keeps it.
 */
export const musicPopularity = pgTable("music_popularity", {
  /** `al_…`, `ar_…` or `tr_…` */
  id: text().primaryKey(),
  /** What was counted: its release group, artist or recording at MusicBrainz; null: a song nobody there knows. */
  mbid: text(),
  listeners: integer(),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
});

/** What a radio played last for a profile and seed (track IDs, newest last, at most 100). */
export const musicRadioState = pgTable(
  "music_radio_state",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    /** `artist:<id>`, `decade:1990`, `deepCuts`. */
    seed: text().notNull(),
    recent: jsonb().$type<string[]>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.profileId, t.seed] })],
);

/** A profile's mixes, made anew on the first read of a day and replaced as a whole. */
export const musicMix = pgTable(
  "music_mix",
  {
    /** `mx_…` */
    id: text().primaryKey(),
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    kind: musicMixKind().notNull(),
    /** What the title is made of; clients translate it: `{ artists?: string[], genre?: string, n?: number }`. */
    titleParts: jsonb("title_parts").$type<{ artists?: string[]; genre?: string; n?: number }>().notNull(),
    trackIds: jsonb("track_ids").$type<string[]>().notNull(),
    position: integer().notNull(),
    generatedAt: timestamp("generated_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("music_mix_profile").on(t.profileId, t.position)],
);

/** A profile's account at ListenBrainz or Last.fm. The token is tokenbox-sealed, bound to `<profile>:<service>`. */
export const musicConnection = pgTable(
  "music_connection",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    service: musicService().notNull(),
    sealed: text().notNull(),
    username: text(),
    scrobble: boolean().notNull().default(true),
    /** Plays from before this never leave (they stay private). */
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull(),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    /** A stable code: `invalid-token`, `unreachable`, `rejected`. */
    lastError: text("last_error"),
  },
  (t) => [primaryKey({ columns: [t.profileId, t.service] })],
);

/** One listen waiting for one service; `listened_at` is the play's own start, so a late play keeps its time. */
export const musicScrobbleOutbox = pgTable(
  "music_scrobble_outbox",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    service: musicService().notNull(),
    playId: text("play_id").notNull(),
    trackId: text("track_id").notNull(),
    listenedAt: timestamp("listened_at", { withTimezone: true }).notNull(),
    attempts: integer().notNull().default(0),
    nextAt: timestamp("next_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.profileId, t.service, t.playId] }),
    index("music_scrobble_outbox_due").on(t.service, t.nextAt),
  ],
);

/** How far the plays have been read into the outbox (the `seq` of the last play taken). One row. */
export const musicScrobbleCursor = pgTable("music_scrobble_cursor", {
  id: integer().primaryKey(),
  seq: bigint({ mode: "number" }).notNull(),
});
