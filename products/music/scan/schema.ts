// music.scan's tables (spec.md): everything the files say. music.scan is their one writer; music.library and the
// other music modules read them. A track points at
// its core.files `media_file` (the file identity, L0–L2) instead of keeping a path, size and mtime of its own.
// IDs are stable (spec.md "IDs"); SQL names never take a core table's name.

import { mediaFile } from "@catodi/files";
import { sql } from "drizzle-orm";
import { boolean, index, integer, pgTable, primaryKey, real, smallint, text, timestamp } from "drizzle-orm/pg-core";

export const CREDIT_ROLES = ["main", "featured", "remixer", "composer", "producer"] as const;
export const PERSON_ROLES = [
  "composer",
  "lyricist",
  "producer",
  "performer",
  "conductor",
  "arranger",
  "engineer",
  "mixer",
  "remixer",
] as const;
export const RELEASE_TYPES = ["album", "single", "ep", "compilation", "soundtrack", "live", "other"] as const;

/** Whole-word matches on `search` (`(' ' || search || ' ') like '% word %'`): library search and catalogue matching. */
const searchTrgm = (name: string, search: unknown) =>
  index(name).using("gin", sql`(' ' || ${search} || ' ') gin_trgm_ops`);

export const artist = pgTable(
  "artist",
  {
    /** `ar_…` */
    id: text().primaryKey(),
    name: text().notNull(),
    sortName: text("sort_name").notNull(),
    /** MusicBrainz artist ID from the tags. */
    mbid: text(),
    /** Absolute path of the artist's own picture in its artist folder (`artistImage`). Never sent to a client. */
    imagePath: text("image_path"),
    /** `norm(name)`: what search matches. */
    search: text().notNull(),
  },
  (t) => [index("artist_mbid").on(t.mbid), searchTrgm("artist_search_trgm", t.search)],
);

export const album = pgTable(
  "album",
  {
    /** `al_…` */
    id: text().primaryKey(),
    title: text().notNull(),
    sortTitle: text("sort_title").notNull(),
    year: smallint(),
    isCompilation: boolean("is_compilation").notNull().default(false),
    /** Absolute path of a folder image, or of a track with an embedded picture. Never sent to a client. */
    coverPath: text("cover_path"),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull(),
    /** MusicBrainz release ID from the tags. */
    mbid: text(),
    /** The release type the tags give through the tag rules; null when they do not say. */
    type: text({ enum: RELEASE_TYPES }),
    /** `norm(title + album artists)`. */
    search: text().notNull(),
  },
  (t) => [
    index("album_sort_title").on(t.sortTitle),
    index("album_added_at").on(t.addedAt),
    searchTrgm("album_search_trgm", t.search),
  ],
);

/** Album artists in display order; none for a various-artists compilation. */
export const albumArtist = pgTable(
  "album_artist",
  {
    albumId: text("album_id")
      .notNull()
      .references(() => album.id, { onDelete: "cascade" }),
    artistId: text("artist_id")
      .notNull()
      .references(() => artist.id),
    position: smallint().notNull(),
  },
  (t) => [primaryKey({ columns: [t.albumId, t.artistId] }), index("album_artist_artist").on(t.artistId)],
);

export const track = pgTable(
  "track",
  {
    /** `tr_…` */
    id: text().primaryKey(),
    /** The file (core.files), one track each. Its row going for good (30 days missing, or a purge) takes the track with it. */
    fileId: text("file_id")
      .notNull()
      .references(() => mediaFile.id, { onDelete: "cascade" }),
    albumId: text("album_id")
      .notNull()
      .references(() => album.id),
    title: text().notNull(),
    sortTitle: text("sort_title").notNull(),
    discNumber: smallint("disc_number").notNull().default(1),
    trackNumber: smallint("track_number"),
    durationMs: integer("duration_ms").notNull(),
    explicit: boolean().notNull().default(false),
    /** Lower-case codec: flac, mp3, aac, opus, alac, … */
    codec: text().notNull(),
    lossless: boolean().notNull(),
    bitDepth: smallint("bit_depth"),
    sampleRate: integer("sample_rate").notNull(),
    bitrateKbps: integer("bitrate_kbps"),
    channels: smallint().notNull().default(2),
    /** The file's path, size and mtime when its tags were read: a change of any reads it again. */
    readPath: text("read_path").notNull(),
    readSize: integer("read_size").notNull(),
    readMtime: timestamp("read_mtime", { withTimezone: true }).notNull(),
    /** The tag rules' stamp at that read: other rules read every file again. */
    rules: text().notNull(),
    /** Fingerprint of the audio alone (FLAC: the MD5 in STREAMINFO): a retagged and moved file is recognised. */
    audioSig: text("audio_sig"),
    hasPicture: boolean("has_picture").notNull().default(false),
    /** MusicBrainz recording ID from the tags. */
    mbid: text(),
    /** The album-level tags of this file (`AlbumTags`), from which its album row is rebuilt. */
    albumTags: text("album_tags").notNull(),
    /** Which of title, artist and album the file has no tag for (library health "untagged"). */
    untagged: text().array().notNull(),
    /** ReplayGain from the tags: gains in dB, peaks linear (1.0 = full scale). */
    rgTrackGain: real("rg_track_gain"),
    rgTrackPeak: real("rg_track_peak"),
    rgAlbumGain: real("rg_album_gain"),
    rgAlbumPeak: real("rg_album_peak"),
    /** Measured (EBU R 128) for files without ReplayGain: LUFS of the track and its album, true peak in dBTP. */
    loudnessLufs: real("loudness_lufs"),
    loudnessAlbumLufs: real("loudness_album_lufs"),
    loudnessPeakDb: real("loudness_peak_db"),
    /** When the loudness job measured this read (also when it failed, so a broken file is not tried forever). */
    loudnessAt: timestamp("loudness_at", { withTimezone: true }),
    /** `norm(title + artists)`. */
    search: text().notNull(),
  },
  (t) => [
    index("track_album").on(t.albumId, t.discNumber, t.trackNumber),
    index("track_sort_title").on(t.sortTitle),
    index("track_audio_sig").on(t.audioSig),
    // One track per file by the placer's rules; not unique, so two files that swap names swap in one statement.
    index("track_file").on(t.fileId),
    index("track_mbid").on(t.mbid),
    searchTrgm("track_search_trgm", t.search),
  ],
);

/** The performing artists of a track (`Track.artists`), in display order. */
export const trackArtist = pgTable(
  "track_artist",
  {
    trackId: text("track_id")
      .notNull()
      .references(() => track.id, { onDelete: "cascade" }),
    artistId: text("artist_id")
      .notNull()
      .references(() => artist.id),
    role: text({ enum: CREDIT_ROLES }).notNull(),
    position: smallint().notNull(),
  },
  (t) => [primaryKey({ columns: [t.trackId, t.artistId, t.role] }), index("track_artist_artist").on(t.artistId)],
);

export const genre = pgTable("genre", {
  /** `ge_…` */
  id: text().primaryKey(),
  name: text().notNull().unique(),
});

export const trackGenre = pgTable(
  "track_genre",
  {
    trackId: text("track_id")
      .notNull()
      .references(() => track.id, { onDelete: "cascade" }),
    genreId: text("genre_id")
      .notNull()
      .references(() => genre.id),
    /** Not from the file: filled in from MusicBrainz because the file has none (`fillGenres`). */
    filled: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.trackId, t.genreId] }), index("track_genre_genre").on(t.genreId)],
);

/** Every credit of a track with its role and detail (credits pages). People are `artist` rows. */
export const trackCredit = pgTable(
  "track_credit",
  {
    trackId: text("track_id")
      .notNull()
      .references(() => track.id, { onDelete: "cascade" }),
    artistId: text("artist_id")
      .notNull()
      .references(() => artist.id),
    role: text({ enum: PERSON_ROLES }).notNull(),
    /** Instrument or part; "" when the tag names none (part of the key, so never null). */
    detail: text().notNull().default(""),
    position: smallint().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.trackId, t.artistId, t.role, t.detail] }),
    index("track_credit_artist").on(t.artistId, t.role),
  ],
);

/**
 * Every key a music ID was ever known by (spec.md "IDs"). Rows are only added, also when the thing goes away, so it
 * comes back under the same ID.
 */
export const musicKey = pgTable(
  "music_key",
  {
    kind: text({ enum: ["artist", "album", "track"] }).notNull(),
    key: text().notNull(),
    id: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.key] }), index("music_key_id").on(t.id)],
);
