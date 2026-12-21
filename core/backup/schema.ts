// Bundle rows that wait for their parent (spec.md, "Parked rows"): a manual collection's entries need the titles a
// rescan brings back, so they wait here and the hourly unpark job inserts them once the titles exist.
import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

export const bundleParked = pgTable("bundle_parked", { tbl: text().notNull(), row: jsonb().notNull() }, (t) => [
  index("bundle_parked_tbl").on(t.tbl),
]);

/**
 * The ledger of the user-state merge (merge-spec.md): one row per fact a source file brought, keyed by the source,
 * the person's key there, the kind and the item's key. `hash` is the fact as last read, `target` what it became here
 * (`us_`, `it_`, `ls_`, `tr_`, …; null while it waits for its title or track), `fact` the fact itself (later runs
 * compare play counts with it, the hourly retry applies a waiting one).
 */
export const stateMerge = pgTable(
  "state_merge",
  {
    source: text().notNull(),
    person: text().notNull(),
    kind: text().notNull(),
    key: text().notNull(),
    hash: text().notNull(),
    target: text(),
    fact: jsonb().notNull(),
    at: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.source, t.person, t.kind, t.key] }),
    index("state_merge_waiting").on(t.source, t.person).where(sql`target is null`),
  ],
);
