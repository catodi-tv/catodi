// Profiles per person (spec.md): kids mode, PIN, language priorities and chips.

import { person } from "@catodi/identity";
import { sql } from "drizzle-orm";
import {
  boolean,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const subtitleMode = pgEnum("subtitle_mode", ["off", "forced", "always", "foreign"]);

export const profile = pgTable(
  "profile",
  {
    /** `pr_…` */
    id: text().primaryKey(),
    personId: text("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** null: grown-up; else 0, 6, 12 or 16. */
    kidsMaxAge: smallint("kids_max_age"),
    /** argon2id of a 4–6 digit PIN. */
    pinHash: text("pin_hash"),
    /** Ordered BCP 47 base codes. */
    audioLanguages: jsonb("audio_languages").$type<string[]>().notNull(),
    subtitleLanguages: jsonb("subtitle_languages").$type<string[]>().notNull(),
    subtitleMode: subtitleMode("subtitle_mode").notNull(),
    /** How big our own subtitle line is drawn: `s`, `m` or `l` (the contract checks it; spec.md "Subtitle look"). */
    subtitleSize: text("subtitle_size").$type<"s" | "m" | "l">().notNull().default("m"),
    /** A dark box behind the subtitle text; false: the text with a dark outline only. */
    subtitleBox: boolean("subtitle_box").notNull().default(true),
    chips: jsonb().$type<string[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("profile_name").on(t.personId, sql`lower(${t.name})`)],
);

/**
 * "Open this profile on this device" (D20): the profile a device selects at sign-in, skipping the picker. The device
 * is a random key the app keeps on the device itself, because a sign-out ends the session (`dv_`). Deleting the
 * profile deletes the row.
 */
export const profileDevice = pgTable(
  "profile_device",
  {
    personId: text("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    /** The device's own key, made once on the device. */
    device: text().notNull(),
    /** What the device called itself when it was set, so a list (Settings, MCP) can name it. */
    deviceName: text("device_name").notNull(),
    profileId: text("profile_id")
      .notNull()
      .references(() => profile.id, { onDelete: "cascade" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.personId, t.device] })],
);
