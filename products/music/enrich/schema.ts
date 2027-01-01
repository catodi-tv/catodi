// music.enrich's tables (spec.md): what MusicBrainz, Wikipedia, the Cover Art Archive and AcoustID add, keyed by the
// stable music IDs. Enrichment writes only these and never mints, merges or changes an ID; no foreign keys to the
// library, so rows survive a file that disappears and comes back under the same ID.
import { sql } from "drizzle-orm";
import { index, pgTable, primaryKey, smallint, text, timestamp } from "drizzle-orm/pg-core";

/** The queue: one row per thing to look up. Lowest `priority` first, then oldest; opening something sets 0. */
export const enrichItem = pgTable(
  "enrich_item",
  {
    kind: text({ enum: ["artist", "album", "track"] }).notNull(),
    refId: text("ref_id").notNull(),
    status: text({ enum: ["queued", "done", "none", "failed"] })
      .notNull()
      .default("queued"),
    priority: smallint().notNull().default(100),
    attempts: smallint().notNull().default(0),
    /** Not before this time (back-off, and the refresh of something done). */
    nextAt: timestamp("next_at", { withTimezone: true }).notNull(),
    /** A stable code, never a URL or a message from the service. */
    error: text(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.refId] }), index("enrich_item_due").on(t.status, t.priority, t.nextAt)],
);

export const artistInfo = pgTable(
  "artist_info",
  {
    artistId: text("artist_id").primaryKey(),
    /** The MusicBrainz artist ID enrichment settled on (the tag's when there is one). */
    mbid: text(),
    kind: text({ enum: ["person", "group", "other"] }),
    bio: text(),
    bioLanguage: text("bio_language"),
    bioSource: text("bio_source"),
    bioUrl: text("bio_url"),
    /** JSON `ExternalLink[]`. */
    links: text().notNull().default("[]"),
    beginDate: text("begin_date"),
    endDate: text("end_date"),
    area: text(),
    /** The artist's Wikimedia Commons photo (Wikidata P18), saved under the data folder; null when there is none. */
    photoPath: text("photo_path"),
    /** Its credit from Commons: author (plain text), licence short name, and the file's description page. */
    photoAuthor: text("photo_author"),
    photoLicense: text("photo_license"),
    photoUrl: text("photo_url"),
    /** MusicBrainz' genres, most votes first, noise left out (`genresOf`); for songs whose files have none. */
    genres: text().array().notNull().default(sql`'{}'::text[]`),
    discographyAt: timestamp("discography_at", { withTimezone: true }),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }),
  },
  (t) => [index("artist_info_mbid").on(t.mbid)],
);

/** Every release group of an artist, in the library or not. */
export const artistDiscography = pgTable(
  "artist_discography",
  {
    artistId: text("artist_id").notNull(),
    releaseGroupMbid: text("release_group_mbid").notNull(),
    title: text().notNull(),
    type: text().notNull(),
    firstDate: text("first_date"),
    /** When this row was first seen: what makes a release "new". */
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.artistId, t.releaseGroupMbid] }), index("artist_discography_date").on(t.firstDate)],
);

/**
 * One row per album enrichment knows, and how editions are grouped: albums with the same `releaseGroupMbid` are
 * editions of one release; `primaryAlbumId` names the one lists and search show (null = not grouped).
 */
export const albumInfo = pgTable(
  "album_info",
  {
    albumId: text("album_id").primaryKey(),
    mbid: text(),
    releaseGroupMbid: text("release_group_mbid"),
    primaryAlbumId: text("primary_album_id"),
    editionLabel: text("edition_label"),
    /** From MusicBrainz; the tags' own type (`album.type`) wins. */
    type: text(),
    date: text(),
    originalDate: text("original_date"),
    recordLabel: text("record_label"),
    /** As in `artist_info`. */
    genres: text().array().notNull().default(sql`'{}'::text[]`),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("album_info_group").on(t.releaseGroupMbid), index("album_info_primary").on(t.primaryAlbumId)],
);

/** The MusicBrainz recording a track was matched to by AcoustID (files with no ID in their tags). */
export const trackInfo = pgTable(
  "track_info",
  {
    trackId: text("track_id").primaryKey(),
    recordingMbid: text("recording_mbid"),
    source: text({ enum: ["acoustid"] }).notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("track_info_recording").on(t.recordingMbid)],
);
