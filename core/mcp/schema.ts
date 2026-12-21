// Agent tokens made on the consent page, OAuth grants and their clients, and Tier 2 approvals (docs/specs/auth.md §13
// and §19, spec.md).

import { person } from "@catodi/identity";
import type { AgentScope } from "@catodi/kernel";
import { jsonb, pgEnum, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const approvalState = pgEnum("approval_state", ["pending", "approved", "denied", "used"]);

/** OAuth clients (auth spec §19): a fetched client ID metadata document, or a dynamic registration. */
export const oauthClient = pgTable("oauth_client", {
  /** The https URL of a metadata document, or `oc_…`. */
  clientId: text("client_id").primaryKey(),
  /** Chosen by whoever made the client: data, never trusted. */
  name: text().notNull(),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull(),
  kind: text().$type<"document" | "registered">().notNull(),
  /** When the document was fetched last (document), or when the client registered (registered). */
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  lastGrantAt: timestamp("last_grant_at", { withTimezone: true }),
});

export const agentToken = pgTable("agent_token", {
  /** `ag_…` */
  id: text().primaryKey(),
  personId: text("person_id")
    .notNull()
    .references(() => person.id, { onDelete: "cascade" }),
  name: text().notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  /** Capped by the role when made. */
  scopes: jsonb().$type<AgentScope[]>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  /** Set for an OAuth grant; null for a token from the page. */
  clientId: text("client_id").references(() => oauthClient.clientId, { onDelete: "cascade" }),
  /** A grant's access token (`token_hash`) works until then; `expires_at` is the grant's end. */
  accessUntil: timestamp("access_until", { withTimezone: true }),
  refreshHash: text("refresh_hash").unique(),
  /** The refresh token before the last rotation: presenting it again deletes the grant. */
  refreshPrevHash: text("refresh_prev_hash"),
  refreshedAt: timestamp("refreshed_at", { withTimezone: true }),
});

export const approval = pgTable("approval", {
  /** `ap_…` */
  id: text().primaryKey(),
  agentTokenId: text("agent_token_id")
    .notNull()
    .references(() => agentToken.id, { onDelete: "cascade" }),
  tool: text().notNull(),
  /** SHA-256 of the canonical arguments: the repeated call must match. */
  argsHash: text("args_hash").notNull(),
  /** Written by the server, never by the agent. */
  summary: text().notNull(),
  preview: jsonb().notNull(),
  state: approvalState().notNull().default("pending"),
  /** What only the approver may see, sealed with tokenbox; deleted once shown. */
  sealedResult: text("sealed_result"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
});
