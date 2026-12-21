// video.downloads' tables (spec.md): a person's downloads, and the prepared files they share by fingerprint.
import { person } from "@catodi/identity";
import { bigint, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export type PresetId = "original" | "lower" | "hd" | "sd";
export type AskedSubtitle = { index: number; lang: string | null; forced: boolean };

export const downloadFile = pgTable(
  "download_file",
  {
    /** SHA-256 over version, size, modification time, preset and the asked tracks (spec "Asking" 5). */
    fingerprint: text().primaryKey(),
    versionId: text("version_id").notNull(),
    preset: text().notNull().$type<Exclude<PresetId, "original">>(),
    /** The `PrepareSpec` as queued. */
    spec: jsonb().notNull(),
    /** The `transcode.prepare` job; null when it failed before one was queued (too large). */
    jobId: text("job_id"),
    state: text().notNull().$type<"queued" | "preparing" | "ready" | "failed">(),
    error: text().$type<"source-missing" | "prepare-failed" | "too-large">(),
    /** Once ready: the attempt whose folder holds `prepared.mp4`, and its size. */
    attempt: integer(),
    bytes: bigint({ mode: "number" }),
    estimate: bigint({ mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    readyAt: timestamp("ready_at", { withTimezone: true }),
  },
  (t) => [index("download_file_job").on(t.jobId), index("download_file_version").on(t.versionId)],
);

export const download = pgTable(
  "download",
  {
    /** `dl_…` */
    id: text().primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    itemId: text("item_id").notNull(),
    copyId: text("copy_id").notNull(),
    versionId: text("version_id").notNull(),
    preset: text().notNull().$type<PresetId>(),
    /** Stream indexes of the asked audio tracks, in order (the first is the default); empty for original. */
    audio: jsonb().notNull().$type<number[]>(),
    subtitles: jsonb().notNull().$type<AskedSubtitle[]>(),
    /** Same as the file's for a prepared preset; for original, the same hash so an ask again finds it. */
    fingerprint: text().notNull(),
    /** null for original (the file itself). */
    fileId: text("file_id").references(() => downloadFile.fingerprint),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    lastAccessAt: timestamp("last_access_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("download_once").on(t.personId, t.fingerprint), index("download_file_ref").on(t.fileId)],
);
