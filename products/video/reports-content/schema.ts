// video.content-reports' table (spec.md): one row per reported content problem, open until an admin resolves it.
import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const contentReport = pgTable(
  "content_report",
  {
    /** `cr_…` */
    id: text().primaryKey(),
    /** `us_…` of the reporter. */
    personId: text("person_id").notNull(),
    titleId: text("title_id").notNull(),
    itemId: text("item_id"),
    copyId: text("copy_id"),
    problem: text().notNull(),
    note: text(),
    state: text().notNull().$type<"open" | "fixed" | "wont-fix">(),
    resolution: text(),
    /** `us_…` or `ag_…`. */
    resolvedBy: text("resolved_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [index("content_report_person").on(t.personId, t.state), index("content_report_state").on(t.state, t.id)],
);
