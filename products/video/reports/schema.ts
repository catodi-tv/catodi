// video.reports' table (spec.md): one playback report per session, a draft until a trigger keeps it. The columns
// are what lists, retention and the one tap filter on; the rest of the stable schema lives redacted in `data`.
import { index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const report = pgTable(
  "report",
  {
    /** `rp_…` */
    id: text().primaryKey(),
    /** `ps_…`; no foreign key, the report outlives the session row's meaning. */
    sessionId: text("session_id").notNull().unique(),
    personId: text("person_id").notNull(),
    state: text().notNull().$type<"draft" | "kept" | "sent" | "resolved">(),
    /** Every trigger that fired, first first. */
    triggers: jsonb().notNull().$type<string[]>().default([]),
    /** Every live job of the session (a track switch starts a new one), for captures and job failures. */
    jobIds: jsonb("job_ids").notNull().$type<string[]>().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /** A draft without a trigger goes at this time (10 minutes after a clean end, so a late tap still finds it). */
    dropAt: timestamp("drop_at", { withTimezone: true }),
    /** The rest of `PlaybackReport` plus the counters it is computed from (`Data` in reports.ts). */
    data: jsonb().notNull(),
  },
  (t) => [index("report_state").on(t.state, t.createdAt)],
);
