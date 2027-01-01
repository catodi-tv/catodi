// music.stream's table (spec.md): a person's levelling, gapless, crossfade and keep-playing choice. Streams themselves are signed paths, not rows.
import { person } from "@catodi/identity";
import { boolean, integer, pgTable, text } from "drizzle-orm/pg-core";

export const musicPlaybackPref = pgTable("music_playback_pref", {
  personId: text("person_id")
    .primaryKey()
    .references(() => person.id, { onDelete: "cascade" }),
  /** off | album | track (contract MusicLevelling). */
  levelling: text().notNull().default("album"),
  gapless: boolean().notNull().default(true),
  /** Seconds, 0 (off) to 12. */
  crossfade: integer().notNull().default(0),
  /** Similar songs go on when the queue ends (products/music/queue/spec.md). */
  keepPlaying: boolean("keep_playing").notNull().default(true),
});
