// Roles, flags, library sets and disabling, one row per person (spec.md). No foreign key to person: core/identity
// calls `forget` in the transaction that deletes a person.
import { boolean, jsonb, pgEnum, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const role = pgEnum("role", ["viewer", "manager", "admin"]);

export type Flags = { request: boolean; autoApprove: boolean; download: boolean; manageCollections: boolean };

export const roleGrant = pgTable("role_grant", {
  personId: text("person_id").primaryKey(),
  role: role().notNull(),
  /** Stored as set; implied flags (manager, admin) are added when read. */
  flags: jsonb().$type<Flags>().notNull(),
  /** null: every library, including future ones. */
  libraries: jsonb().$type<string[] | null>(),
  disabled: boolean().notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});
