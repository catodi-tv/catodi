// music.playlists' tables (spec.md). A playlist belongs to a profile, or (imported) to a playlist file in a library;
// items hold track IDs, not foreign keys: a file that leaves and comes back is back in the list (stable library IDs).
import { library } from "@catodi/files";
import { profile } from "@catodi/profiles";
import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgEnum, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const musicPlaylistKind = pgEnum("music_playlist_kind", ["plain", "smart", "imported"]);

export const musicPlaylist = pgTable(
  "music_playlist",
  {
    /** `ls_…` */
    id: text().primaryKey(),
    /** Null for an imported playlist: it belongs to its file. */
    ownerId: text("owner_id").references(() => profile.id, { onDelete: "cascade" }),
    name: text().notNull(),
    description: text(),
    kind: musicPlaylistKind().notNull(),
    /** The contract's `SmartRules`; null for a plain playlist. */
    rules: jsonb().$type<Record<string, unknown>>(),
    shared: boolean().notNull().default(false),
    collaborative: boolean().notNull().default(false),
    /** Imported: the library whose folder holds the file; whoever may see that library sees the playlist. */
    libraryId: text("library_id").references(() => library.id, { onDelete: "cascade" }),
    /** Imported: the playlist file's absolute path. */
    sourcePath: text("source_path").unique(),
    /** Imported: the file's entries that match no track, as written (library health). */
    skipped: text().array().notNull().default(sql`'{}'::text[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("music_playlist_owner").on(t.ownerId),
    index("music_playlist_shared").on(t.shared),
    index("music_playlist_library").on(t.libraryId),
  ],
);

export const musicPlaylistItem = pgTable(
  "music_playlist_item",
  {
    /** Made by the client that adds it. */
    id: text().primaryKey(),
    playlistId: text("playlist_id")
      .notNull()
      .references(() => musicPlaylist.id, { onDelete: "cascade" }),
    trackId: text("track_id").notNull(),
    position: integer().notNull(),
    /** The profile that added it; kept null when that profile goes. */
    addedBy: text("added_by").references(() => profile.id, { onDelete: "set null" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("music_playlist_item_order").on(t.playlistId, t.position)],
);
