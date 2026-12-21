// People, the ways they sign in, sessions (shown as devices), TV device codes, invites and recovery tokens
// (spec.md, docs/specs/auth.md). Every token is stored as hashSecret(token) only.
import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const identityKind = pgEnum("identity_kind", ["password", "proxy", "oidc"]);
export const platform = pgEnum("platform", ["web", "ios", "tvos", "android", "android-tv", "webos", "tizen", "other"]);
export const deviceCodeState = pgEnum("device_code_state", ["pending", "approved", "denied"]);
export const inviteRole = pgEnum("invite_role", ["viewer", "manager"]);

export const person = pgTable(
  "person",
  {
    /** `us_…` */
    id: text().primaryKey(),
    name: text().notNull(),
    /** UI language, BCP 47 base code. */
    language: text().notNull(),
    /** For recovery mail only. */
    email: text(),
    /** Locked by an admin (a shared demo login): no credential changes, no agent tokens or connections. */
    locked: boolean().notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("person_name").on(sql`lower(${t.name})`)],
);

export const identity = pgTable(
  "identity",
  {
    personId: text("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    kind: identityKind().notNull(),
    /** The proxy e-mail (lower-case ASCII); the OIDC `sub` (empty while an admin-linked e-mail waits); empty for a
     * password. */
    subject: text().notNull(),
    /** OIDC only: the provider's issuer, set with the subject. */
    issuer: text(),
    /** OIDC only: the e-mail an admin linked, matched once against a verified e-mail claim (auth spec §17); once
     * linked, the provider account's e-mail as it was at the link, shown in Settings → Security. */
    email: text(),
    /** argon2id hash for a password; null otherwise. */
    secret: text(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /** OIDC only: the last sign-in. */
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    /** OIDC only: a new link the person has not seen yet ("… was connected", auth spec §17). */
    notice: boolean().notNull().default(false),
  },
  (t) => [
    uniqueIndex("identity_subject").on(t.kind, sql`coalesce(${t.issuer}, '')`, t.subject).where(sql`subject <> ''`),
    uniqueIndex("identity_one_password").on(t.personId).where(sql`kind = 'password'`),
    uniqueIndex("identity_one_oidc").on(t.personId).where(sql`kind = 'oidc'`),
    uniqueIndex("identity_oidc_email").on(t.email).where(sql`kind = 'oidc' and subject = ''`),
  ],
);

export const session = pgTable(
  "session",
  {
    /** `dv_…`: listed to people as a device. */
    id: text().primaryKey(),
    tokenHash: text("token_hash").notNull().unique(),
    personId: text("person_id")
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    deviceName: text("device_name").notNull(),
    platform: platform().notNull(),
    appVersion: text("app_version").notNull(),
    /** `pr_…`, written by core/profiles only (setProfile, refreshProfile). */
    profileId: text("profile_id"),
    /** The active profile's kids age limit; null for a grown-up profile. */
    kidsMaxAge: smallint("kids_max_age"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
    lastIp: text("last_ip"),
  },
  (t) => [index("session_person").on(t.personId)],
);

export const deviceCode = pgTable("device_code", {
  /** 8 digits. */
  code: text().primaryKey(),
  pollHash: text("poll_hash").notNull().unique(),
  deviceName: text("device_name").notNull(),
  platform: platform().notNull(),
  appVersion: text("app_version").notNull(),
  state: deviceCodeState().notNull().default("pending"),
  /** Who approved: the TV's session belongs to them. */
  approvedBy: text("approved_by").references(() => person.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const invite = pgTable("invite", {
  /** `iv_…` */
  id: text().primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  createdBy: text("created_by").references(() => person.id, { onDelete: "set null" }),
  role: inviteRole().notNull(),
  flags: jsonb().notNull(),
  /** null: every library. */
  libraries: jsonb().$type<string[] | null>(),
  usesLeft: integer("uses_left").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

export const recoveryToken = pgTable("recovery_token", {
  tokenHash: text("token_hash").primaryKey(),
  personId: text("person_id")
    .notNull()
    .references(() => person.id, { onDelete: "cascade" }),
  /** `mail` or the admin's `us_…`. */
  madeBy: text("made_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
});

/** A person's authenticator (auth spec §18): one row while an enrolment waits or while TOTP is on. */
export const totp = pgTable("totp", {
  personId: text("person_id")
    .primaryKey()
    .references(() => person.id, { onDelete: "cascade" }),
  /** The base32 secret sealed with core/tokenbox (bound to `totp:<person>`); null until confirmed. */
  secret: text(),
  /** An enrolment's sealed secret, waiting for its first code until `pendingUntil`. */
  pendingSecret: text("pending_secret"),
  pendingUntil: timestamp("pending_until", { withTimezone: true }),
  /** Set when TOTP is on. */
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  /** The newest step that worked: it and every earlier one are spent. */
  lastStep: integer("last_step"),
  /** SHA-256 hex of the recovery codes still unused. */
  recoveryHashes: text("recovery_hashes").array().notNull().default(sql`'{}'::text[]`),
});
