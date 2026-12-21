// music.rooms's tables (spec.md): the renderers the household remembers, and each person's favourite and default.
// What plays where and the take-over questions live in memory. No LAN address is stored: it changes and stays on
// the phones, which control the renderers.
import { person } from "@catodi/identity";
import { boolean, index, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/** One renderer any household phone reported; `id` is its UPnP UDN without "uuid:", lower case. */
export const musicRenderer = pgTable("music_renderer", {
  id: text().primaryKey(),
  friendlyName: text("friendly_name").notNull(),
  /** The household's name; null = `friendlyName`. */
  name: text(),
  room: text(),
  model: text(),
  reachable: boolean().notNull().default(false),
  reason: text(),
  /** `DeviceCapabilities`, or null before the first profile check. */
  capabilities: jsonb(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  /** The household's Wake-on-LAN MAC, lower case with colons; null = no wake button. */
  wakeMac: text("wake_mac"),
  /** First cast, rename, room, MAC, favourite or default: a used renderer is kept while offline, others are pruned. */
  usedAt: timestamp("used_at", { withTimezone: true }),
  /** Cast URLs made before this are refused: forgetting and finding it again ends the old ones. */
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

/** Per person: favourite and default renderer. At most one default per person (kept in code). */
export const musicRendererPref = pgTable(
  "music_renderer_pref",
  {
    personId: text("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    rendererId: text("renderer_id")
      .notNull()
      .references(() => musicRenderer.id, { onDelete: "cascade" }),
    favourite: boolean().notNull().default(false),
    isDefault: boolean("is_default").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.personId, t.rendererId] }), index("music_renderer_pref_renderer").on(t.rendererId)],
);
