// Requests and request targets (spec.md §1). One writer: requests.ts (`transition` for `status`).
import { person } from "@catodi/identity";
import type { Describe, Episode, Phase, Releases } from "@catodi/request";
import { sql } from "drizzle-orm";
import { boolean, index, jsonb, pgEnum, pgTable, smallint, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const requestKind = pgEnum("request_kind", ["movie", "series", "album", "track", "artist"]);
export const requestStatus = pgEnum("request_status", [
  "pending",
  "approved",
  "processing",
  "available",
  "declined",
  "failed",
  "cancelled",
]);

export const requestTarget = pgTable(
  "request_target",
  {
    /** `tg_…` */
    id: text().primaryKey(),
    name: text().notNull(),
    kind: requestKind().notNull(),
    /** null: any language. */
    language: text(),
    enabled: boolean().notNull(),
    /** The request service's address (CRP over HTTP, spec §3). */
    url: text().notNull(),
    /** The service's token, tokenbox-sealed (bound to `request_target.secret:<id>`); null until typed on the secret page. */
    secret: text(),
    /** The webhook path secret, tokenbox-sealed (bound to `request_target.hook:<id>`). */
    hookSecret: text("hook_secret").notNull(),
    /** The service's last `describe` (kinds, scopes, webhooks, 4K), fetched when the token is set and on every test. */
    described: jsonb().$type<Describe>(),
    /** `lb_…`; empty: every library. */
    libraries: jsonb().$type<string[]>().notNull(),
    /** The base address the backend calls the webhook on; null: the server's public URL. */
    hookBase: text("hook_base"),
    /** When Catodi last set up the webhook at the backend (connectHook); null: not by Catodi, or undone. */
    hookConnectedAt: timestamp("hook_connected_at", { withTimezone: true }),
    healthOk: boolean("health_ok"),
    healthCode: text("health_code"),
    /** The last failure's message, as the request service worded it (names its backend has); for admins only. */
    healthMessage: text("health_message"),
    healthAt: timestamp("health_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("request_target_name").on(sql`lower(${t.name})`),
    // The language picks the target: at most one enabled target per kind and language (spec §3).
    uniqueIndex("request_target_route").on(t.kind, sql`coalesce(${t.language}, '')`).where(sql`${t.enabled}`),
  ],
);

export const request = pgTable(
  "request",
  {
    /** `rq_…` */
    id: text().primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    /** The canonical subject (`tmdb:movie:603`); `alt` the other IDs the catalogue knows. */
    subject: text().notNull(),
    alt: jsonb().$type<string[]>().notNull(),
    kind: requestKind().notNull(),
    /** Series: ascending; null: every season. Movies: null. */
    seasons: jsonb().$type<number[]>(),
    /** Series: single episodes, ascending; null: whole seasons. */
    episodes: jsonb().$type<Episode[]>(),
    /** Artists: `all` or `new` releases only. Others: null. */
    releases: text().$type<Releases>(),
    /** `4k`: sent with the target's 4K quality profile; `hd` (every other request) with its normal one. */
    quality: text().$type<"hd" | "4k">().notNull().default("hd"),
    language: text(),
    name: text().notNull(),
    /** Music: whose it is. With the name, how the library is asked for a backend's own subject (`ownSubject`). */
    artist: text(),
    year: smallint(),
    posterUrl: text("poster_url"),
    titleId: text("title_id"),
    status: requestStatus().notNull(),
    /** The last phase; `complete` once the target reported it complete (its libraries were scanned then). */
    phase: jsonb().$type<Phase & { complete?: true }>(),
    detailCode: text("detail_code"),
    /** The connector's message, for managers only. */
    detailMessage: text("detail_message"),
    reason: text(),
    /** Asked again for what the library had (or was asked before): why, and the requester's note. */
    again: jsonb().$type<{ problem: "better-quality" | "broken"; note?: string }>(),
    targetId: text("target_id").references(() => requestTarget.id, { onDelete: "set null" }),
    externalRef: text("external_ref"),
    /** `us_…` of the manager (or the auto-approving requester). */
    decidedBy: text("decided_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    availableAt: timestamp("available_at", { withTimezone: true }),
    /** Last status poll (the sync job polls the oldest first). */
    polledAt: timestamp("polled_at", { withTimezone: true }),
    /** When the requester last retried a failed request themselves (once a day; managers are not limited). */
    retriedAt: timestamp("retried_at", { withTimezone: true }),
  },
  (t) => [
    index("request_status").on(t.status),
    index("request_person").on(t.personId, t.updatedAt),
    index("request_subject").on(t.subject, t.targetId),
  ],
);
