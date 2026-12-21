// video.markers (spec.md): each episode file's audio fingerprint and the intro and credits found from it. No foreign
// key to core's media_file (as video.catalog); `scan` drops the rows of files that are gone.
import { integer, pgEnum, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/** A `fingerprint` job's result (protocols/transcode); empty `head` and `tail` when the job failed for good. */
export const audioFingerprint = pgTable("audio_fingerprint", {
  /** `mf_…` */
  fileId: text("file_id").primaryKey(),
  head: integer().array().notNull(),
  tail: integer().array().notNull(),
  tailStartMs: integer("tail_start_ms").notNull(),
  durationMs: integer("duration_ms").notNull(),
  at: timestamp({ withTimezone: true }).notNull(),
});

export const markerKind = pgEnum("marker_kind", ["intro", "credits"]);

/** At most one intro and one credits per file, from fingerprints shared with other episodes of its season. */
export const marker = pgTable(
  "marker",
  {
    fileId: text("file_id").notNull(),
    kind: markerKind().notNull(),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
  },
  (t) => [primaryKey({ columns: [t.fileId, t.kind] })],
);
