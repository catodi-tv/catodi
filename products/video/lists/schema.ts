// video.lists' tables (spec.md): a profile's watchlist, playlists and smart lists, and their entries. Entries hold
// refs, not foreign keys: IDs are stable (D15), so an entry whose title leaves and comes back is still there.
import { profile } from "@catodi/profiles";
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const listKind = pgEnum("list_kind", ["watchlist", "playlist", "smart"]);

export const list = pgTable(
  "list",
  {
    /** `ls_…` */
    id: text().primaryKey(),
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    kind: listKind().notNull(),
    /** null for the watchlist. */
    name: text(),
    /** Smart lists: the contract's `SmartFilter`. */
    filter: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("list_profile").on(t.profileId),
    uniqueIndex("list_one_watchlist").on(t.profileId).where(sql`kind = 'watchlist'`),
  ],
);

export const listEntry = pgTable(
  "list_entry",
  {
    listId: text("list_id")
      .notNull()
      .references(() => list.id, { onDelete: "cascade" }),
    /** `ti_…`, `it_…` or a subject (`tmdb:movie:603`). */
    ref: text().notNull(),
    /** Gaps of 1024. */
    position: integer().notNull(),
    /** Subjects only: what the entry shows until the title arrives. */
    name: text(),
    year: smallint(),
    posterUrl: text("poster_url"),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.listId, t.ref] }), index("list_entry_position").on(t.listId, t.position)],
);
