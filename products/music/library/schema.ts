// music.library's tables (spec.md): the cover colour it reads from each album's cover and each artist's picture. The library tables themselves
// are music.scan's (their one writer); this module reads them.
import { pgTable, text } from "drizzle-orm/pg-core";

export const albumArt = pgTable("album_art", {
  albumId: text("album_id").primaryKey(),
  /** Hash of the cover's path and mtime: a new cover gets its colour again. */
  version: text().notNull(),
  /** `#RRGGBB`, or null when the cover could not be read. */
  seedColor: text("seed_color"),
});

/** The same for an artist's own picture (a local file or the Commons photo). */
export const artistArt = pgTable("artist_art", {
  artistId: text("artist_id").primaryKey(),
  version: text().notNull(),
  seedColor: text("seed_color"),
});
