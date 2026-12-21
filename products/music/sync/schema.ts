// music.sync's table (spec.md). Plays need nothing here: `music_play` already ignores a resent id. This remembers
// every other outbox item applied, so a resend after a lost answer changes nothing (exactly once).
import { person } from "@catodi/identity";
import { index, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

export const musicSyncReceipt = pgTable(
  "music_sync_receipt",
  {
    personId: text("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    /** The outbox item's `opId`, per person. */
    opId: text("op_id").notNull(),
    kind: text().notNull(),
    /** What it got the first time ("applied", "stale", "rejected"); a resend answers "duplicate". */
    status: text().notNull(),
    /** When it happened on the phone and when it arrived. */
    at: timestamp({ withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
  },
  // ponytail: receipts are kept for good (a few bytes per offline change); prune older than 90 days if it grows.
  (t) => [primaryKey({ columns: [t.personId, t.opId] }), index("music_sync_receipt_received").on(t.receivedAt)],
);
