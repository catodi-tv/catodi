// music.lyrics' table (spec.md). Nothing else reads it.
import { boolean, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** What was found for a track; `source` null = asked and nothing found (LRCLIB not asked again before the back-off). */
export const lyricsCache = pgTable("lyrics_cache", {
  trackId: text("track_id").primaryKey(),
  source: text({ enum: ["sidecar", "embedded", "lrclib"] }),
  /** JSON `{ ms, text }[]`. */
  synced: text(),
  plain: text(),
  instrumental: boolean().notNull().default(false),
  language: text(),
  /** Size and mtime of the file the lyrics came from, so an edited `.lrc` is read again. */
  fileSig: text("file_sig").notNull(),
  /** When LRCLIB was last asked; null: not for this version of the files. */
  checkedAt: timestamp("checked_at", { withTimezone: true }),
});
