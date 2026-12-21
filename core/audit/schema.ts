// The activity log (spec.md). Params hold IDs, enums, numbers and booleans only, never values.
import { index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const activity = pgTable(
  "activity",
  {
    /** `ac_…` */
    id: text().primaryKey(),
    kind: text().notNull(),
    /** `us_…`, `ag_…` or `system`. */
    actor: text().notNull(),
    subject: text(),
    params: jsonb().$type<Record<string, string | number | boolean | null>>().notNull(),
    ip: text(),
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [index("activity_at").on(t.at), index("activity_kind_at").on(t.kind, t.at)],
);
