// Transcode workers (core/jobs/workers spec): their credentials, registrations, pending enrolments, and the ffmpeg
// captures their attempts sent, and their newest self-test.

import { boolean, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { job } from "../schema.ts";

/** A `ctk_w_` token: issued by an approved enrolment, or the same-host join token. Only its hash is stored. */
export const workerToken = pgTable("worker_token", {
  hash: text().primaryKey(),
  name: text().notNull(),
  /** The join token from the shared cache folder: workers using it write outputs into the shared cache. */
  sameHost: boolean("same_host").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

/** A worker process that registered. One token may hold several (one per render node). */
export const worker = pgTable(
  "worker",
  {
    /** `wk_…` */
    id: text().primaryKey(),
    tokenHash: text("token_hash")
      .notNull()
      .references(() => workerToken.hash, { onDelete: "cascade" }),
    name: text().notNull(),
    version: text().notNull(),
    capabilities: jsonb().notNull(),
    sameHost: boolean("same_host").notNull(),
    registeredAt: timestamp("registered_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("worker_token_name").on(t.tokenHash, t.name)],
);

/** A device-code enrolment waiting for an admin (10 minutes). */
export const workerEnrolment = pgTable("worker_enrolment", {
  deviceHash: text("device_hash").primaryKey(),
  userCode: text("user_code").notNull().unique(),
  name: text().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
});

/** argv, exit and stderr tail of an attempt, masked; read by playback reports. */
export const jobCapture = pgTable(
  "job_capture",
  {
    jobId: text("job_id")
      .notNull()
      .references(() => job.id, { onDelete: "cascade" }),
    attempt: integer().notNull(),
    workerId: text("worker_id").notNull(),
    capture: jsonb().notNull(),
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.jobId, t.attempt] })],
);

/** Each worker's newest self-test (golden set) result; a newer run replaces it. */
export const workerSelftest = pgTable("worker_selftest", {
  workerId: text("worker_id")
    .primaryKey()
    .references(() => worker.id, { onDelete: "cascade" }),
  at: timestamp({ withTimezone: true }).notNull(),
  result: jsonb().notNull(),
});
