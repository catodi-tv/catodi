// music.taste's tables (spec.md). One profile's opinion of one track, album or artist; no row = no opinion.
// `ref_id` is no foreign key: library IDs are stable, so an opinion survives a file that leaves and comes back.
import { profile } from "@catodi/profiles";
import { boolean, index, pgEnum, pgTable, primaryKey, smallint, text, timestamp } from "drizzle-orm/pg-core";

export const musicTasteKind = pgEnum("music_taste_kind", ["track", "album", "artist"]);

export const musicTaste = pgTable(
  "music_taste",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    kind: musicTasteKind().notNull(),
    refId: text("ref_id").notNull(),
    favourite: boolean().notNull().default(false),
    /** When it became a favourite: the order of the favourites lists. */
    favouritedAt: timestamp("favourited_at", { withTimezone: true }),
    disliked: boolean().notNull().default(false),
    /** 0 to 5; null = not rated. */
    rating: smallint(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    /** When the rating, and when favourite/disliked, last changed: an offline change of one does not undo the other. */
    ratingAt: timestamp("rating_at", { withTimezone: true }),
    prefAt: timestamp("pref_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.profileId, t.kind, t.refId] }),
    index("music_taste_favourites").on(t.profileId, t.kind, t.favouritedAt),
  ],
);

/** An artist a profile follows: it feeds "new from artists you follow" on Home. No row = not following. */
export const musicFollow = pgTable(
  "music_follow",
  {
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    artistId: text("artist_id").notNull(),
    followedAt: timestamp("followed_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.profileId, t.artistId] })],
);
