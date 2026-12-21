// video.ratings' table (spec.md): IMDb's rating per IMDb ID, only for IDs the catalogue knows.
import { integer, numeric, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const rating = pgTable("rating", {
  /** `tt…`, as in `external_id` (source `imdb`). */
  imdbId: text("imdb_id").primaryKey(),
  value: numeric({ precision: 3, scale: 1, mode: "number" }).notNull(),
  /** At least 10: fewer is noise and not kept. */
  votes: integer().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});
