// Stored settings and server facts (spec.md). Only values that differ from the default are stored.
import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const setting = pgTable("setting", {
  key: text().primaryKey(),
  /** A secret's value is a tokenbox-sealed string bound to its key. */
  value: jsonb().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  /** `us_…`, `ag_…` or `system`. */
  updatedBy: text("updated_by").notNull(),
});
