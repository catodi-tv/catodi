// Libraries and their folders (M1); media files, their streams, catalogue ID keys and duplicate decisions (M2).
// spec.md has the rules; core/files is the only writer of every table here.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const library = pgTable("library", {
  /** `lb_…` */
  id: text().primaryKey(),
  name: text().notNull().unique(),
  /** BCP 47 base code; null for mixed or unknown. */
  language: text(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

export const libraryPath = pgTable("library_path", {
  /** Absolute, normalised, under the media root; unique across libraries. */
  path: text().primaryKey(),
  libraryId: text("library_id")
    .notNull()
    .references(() => library.id, { onDelete: "cascade" }),
});

/** One physical file, a Version (architecture §5, §7). */
export const mediaFile = pgTable(
  "media_file",
  {
    /** `mf_…`, minted once from `fp:<fp_quick>` (docs/specs/ids.md §4.2) through `id_key`. */
    id: text().primaryKey(),
    libraryId: text("library_id")
      .notNull()
      .references(() => library.id, { onDelete: "cascade" }),
    /** Absolute and normalised, under one of the library's folders (L0); a trashed file keeps where it was. */
    path: text().notNull(),
    size: bigint({ mode: "number" }).notNull(),
    mtime: timestamp({ withTimezone: true }).notNull(),
    /** L1: device and inode; two rows with the same pair are hardlinks. The inode is the exact decimal string: NAS
     *  file systems (mergerfs, NFS) report 64-bit unsigned inodes beyond bigint and beyond a JS number. */
    dev: bigint({ mode: "number" }).notNull(),
    inode: text().notNull(),
    /** L2: lowercase hex SHA-256 of the size and 1 MiB at start, middle and end. */
    fpQuick: text("fp_quick").notNull(),
    /** Set by the product's matcher (`setItem`); no foreign key, the item lives in the product's tables. */
    itemId: text("item_id"),
    /** Trimmed edition name from the file name ("Director's Cut"); null for the regular cut. */
    edition: text(),
    container: text(),
    durationMs: integer("duration_ms"),
    bitrateKbps: integer("bitrate_kbps"),
    /** null: not probed yet (or the file changed since). */
    probedAt: timestamp("probed_at", { withTimezone: true }),
    /** A probe that failed for good stores its error code; the file is listed as unreadable. */
    probeError: text("probe_error"),
    missingSince: timestamp("missing_since", { withTimezone: true }),
    /** In `<library folder>/.catodi-trash/<mf>/` since then (M4, W4.8): scans, versions and duplicates skip the row. */
    trashedAt: timestamp("trashed_at", { withTimezone: true }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull(),
    seenAt: timestamp("seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    // A trashed row keeps its path for restore, so a new file may take that path meanwhile.
    uniqueIndex("media_file_path").on(t.path).where(sql`trashed_at is null`),
    index("media_file_library").on(t.libraryId),
    index("media_file_item").on(t.itemId),
    index("media_file_fp").on(t.fpQuick),
    index("media_file_inode").on(t.dev, t.inode),
  ],
);

/** The file's own chapters from its probe (W10.5), replaced whole on each probe; `idx` is the order in the file. */
export const mediaChapter = pgTable(
  "media_chapter",
  {
    fileId: text("file_id")
      .notNull()
      .references(() => mediaFile.id, { onDelete: "cascade" }),
    idx: smallint().notNull(),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
    title: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.fileId, t.idx] })],
);

export const streamKind = pgEnum("stream_kind", ["video", "audio", "subtitle"]);
export const hdr = pgEnum("hdr", ["sdr", "hdr10", "hdr10plus", "hlg", "dv"]);

/** The streams of a file from its probe, plus sidecar subtitles (`externalPath`). Replaced whole on each probe. */
export const mediaStream = pgTable(
  "media_stream",
  {
    fileId: text("file_id")
      .notNull()
      .references(() => mediaFile.id, { onDelete: "cascade" }),
    index: smallint().notNull(),
    kind: streamKind().notNull(),
    codec: text().notNull(),
    /** BCP 47 base code from packages/lang; null when untagged (und, mul, zxx) or unknown. */
    language: text(),
    /** The tag as the file had it, for diagnosis. */
    rawLanguage: text("raw_language"),
    title: text(),
    isDefault: boolean("is_default").notNull().default(false),
    forced: boolean().notNull().default(false),
    hearingImpaired: boolean("hearing_impaired").notNull().default(false),
    channels: smallint(),
    width: smallint(),
    height: smallint(),
    hdr: hdr(),
    dvProfile: smallint("dv_profile"),
    /** Dolby Vision base-layer compatibility id (1 HDR10, 2 SDR, 4 HLG, 6 HDR10 Blu-ray), PLAY-10. */
    dvCompat: smallint("dv_compat"),
    /** The video's sample entry / FourCC (`hvc1`, `hev1`); null in Matroska, PLAY-11. */
    codecTag: text("codec_tag"),
    bitDepth: smallint("bit_depth"),
    /** Codec profile as ffprobe names it (`High`, `Main 10`), for the playback decision. */
    profile: text(),
    /** Codec level as coded (H.264 5.1 = 51, HEVC 5.1 = 153). */
    level: real(),
    interlaced: boolean().notNull().default(false),
    /** A sidecar subtitle: its absolute path. */
    externalPath: text("external_path"),
  },
  (t) => [primaryKey({ columns: [t.fileId, t.index] })],
);

/** Append-only (docs/specs/ids.md §3): every key a catalogue ID was ever known by. Written through `Files.mint`. */
export const idKey = pgTable(
  "id_key",
  {
    /** The ID prefix: ti, se, it, mf, pe, co. */
    kind: text().notNull(),
    key: text().notNull(),
    id: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.key] }), index("id_key_id").on(t.id)],
);

/** A duplicate pair someone chose to keep (architecture §7); `a` sorts before `b`. */
export const duplicateDecision = pgTable(
  "duplicate_decision",
  {
    a: text().notNull(),
    b: text().notNull(),
    /** `us_…` or `ag_…`. */
    by: text().notNull(),
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.a, t.b] }), check("duplicate_decision_order", sql`${t.a} < ${t.b}`)],
);
