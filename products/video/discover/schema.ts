// video.discover's table (spec.md "Titles Catodi remembers"): what TMDB's lists leave out, per listed title.
import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const discoverRef = pgTable("discover_ref", {
  /** `tmdb:movie:<n>` or `tmdb:tv:<n>`. */
  subject: text().primaryKey(),
  /** null: TMDB knows none (yet). */
  imdbId: text("imdb_id"),
  /** TMDB's English name, for a viewer who cannot read the original's script. */
  name: text(),
  /** The film's first release anywhere, or the series' first episode: a list by country gives that country's day. */
  released: text(),
  /** Films: the first day in cinemas per country. */
  cinema: jsonb().$type<Record<string, string>>().notNull().default({}),
  /** Films: the first digital or disc day per country. */
  home: jsonb().$type<Record<string, string>>().notNull().default({}),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
});
