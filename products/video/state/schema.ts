// video.state's tables (spec.md): one watch state per profile and item (D5), finished plays for history, and the
// track choices per title. No foreign key to `item`: IDs are stable (D15), so a title that leaves the library and
// comes back keeps its watch state.
import { profile } from "@catodi/profiles";
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/** A subtitle choice as stored: `{ lang, forced, hearingImpaired }` (contract `SubtitleChoice`); null: off. */
type Sub = { lang: string | null; forced: boolean; hearingImpaired: boolean };

export const playState = pgTable(
  "play_state",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    itemId: text("item_id").notNull(),
    positionMs: integer("position_ms").notNull().default(0),
    /** Of the version last played. */
    durationMs: integer("duration_ms"),
    lastFileId: text("last_file_id"),
    lastEdition: text("last_edition"),
    audioLang: text("audio_lang"),
    subtitle: jsonb().$type<Sub>(),
    watched: boolean().notNull().default(false),
    playCount: integer("play_count").notNull().default(0),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** "Aus Weiterschauen entfernen": left out of next up until the item plays again. */
    hidden: boolean().notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.profileId, t.itemId] }),
    index("play_state_recent").on(t.profileId, t.updatedAt),
    // By item across profiles: the analysis tiers (playback/order.ts) ask it for every file a scan queues.
    index("play_state_item").on(t.itemId),
  ],
);

/** One row per finished play; kept 2 years. */
export const playEvent = pgTable(
  "play_event",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    itemId: text("item_id").notNull(),
    versionId: text("version_id"),
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index("play_event_profile").on(t.profileId, t.at), index("play_event_at").on(t.at)],
);

/** What the person last chose in a show (or film), by title. */
export const trackMemory = pgTable(
  "track_memory",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    titleId: text("title_id").notNull(),
    audioLang: text("audio_lang"),
    /** null: subtitles off. */
    subtitle: jsonb().$type<Sub>(),
  },
  (t) => [primaryKey({ columns: [t.profileId, t.titleId] })],
);

/**
 * The version (file) the person picked for a film on its title page; no row: Automatic. Apart from `track_memory`,
 * whose row alone already means "the person chose a sound".
 */
export const versionPick = pgTable(
  "version_pick",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    titleId: text("title_id").notNull(),
    versionId: text("version_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.profileId, t.titleId] })],
);
