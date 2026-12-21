// The job queue (core/jobs spec): one row per job; the row's `attempt` number is the fencing token.
import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const jobState = pgEnum("job_state", ["queued", "running", "done", "failed", "cancelled"]);

export const job = pgTable(
  "job",
  {
    /** `jb_…` */
    id: text().primaryKey(),
    kind: text().notNull(),
    payload: jsonb(),
    /** While a job with this key and kind is queued or running, enqueueing it again returns that job. */
    dedupeKey: text("dedupe_key"),
    state: jobState().notNull().default("queued"),
    runAt: timestamp("run_at", { withTimezone: true }).notNull(),
    /** Claim order of this job instead of its kind's (lower first); null: the kind's `priority`. */
    priority: integer(),
    /** Attempts started so far; the current attempt's number. A call with another number is stale (409). */
    attempt: integer().notNull().default(0),
    maxAttempts: integer("max_attempts").notNull(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    /** Who holds the lease: `server` or a worker ID. */
    claimedBy: text("claimed_by"),
    progress: jsonb().$type<{ done: number; total: number }>(),
    result: jsonb(),
    /** The error code of the last failed attempt. */
    error: text(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("job_dedupe").on(t.kind, t.dedupeKey).where(sql`state in ('queued', 'running')`),
    index("job_due").on(t.state, t.runAt),
  ],
);

export type JobRow = typeof job.$inferSelect;
