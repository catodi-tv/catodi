// The event outbox (architecture §9): one row per state change, written in the transaction that made the change.
import { bigint, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const event = pgTable("event", {
  /** The SSE `id:`; clients resume after it with `Last-Event-ID`. */
  id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  /** `<resource>.<past tense>`, e.g. `request.approved`. */
  type: text().notNull(),
  /** The ID of the thing that changed. */
  subject: text().notNull(),
  /** Who may see it: `everyone`, `managers`, `admins` or one person's ID (`us_…`). */
  audience: text().notNull(),
  /** Thin: the new status, little else. Clients refetch. */
  data: jsonb(),
  at: timestamp({ withTimezone: true }).notNull(),
});
