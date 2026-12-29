// The identity core (spec.md, docs/specs/auth.md): people, password checks, sessions, the one resolveMe() and the
// one step-up helper. Routes (routes.ts) and W1.4's sign-in surfaces call into the handle this file makes.
import { createHash, timingSafeEqual } from "node:crypto";
import { type Access, accessErrors } from "@catodi/access";
import { type Audit, defineActivity } from "@catodi/audit";
import { identity as contract } from "@catodi/contract";
import { languages } from "@catodi/i18n";
import { hashSecret, newId, newSecret, parseSecret } from "@catodi/ids";
import { kernelErrors, type Logger, Problem, type Product } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { type EventRow, type Events, forProfile, type Tx } from "@catodi/kernel/events";
import type { Mail } from "@catodi/mail";
import { type Settings, serverName } from "@catodi/settings";
import { createTokenbox, type Tokenbox } from "@catodi/tokenbox";
import { and, asc, eq, gt, isNotNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { identityErrors } from "./defs.ts";
import { oidcOn, oidcSettings } from "./oidc/oidc.ts";
import { createProxy, plainEmail } from "./proxy.ts";
import { identity, invite, person, type platform, recoveryToken, session } from "./schema.ts";
import {
  clientAddress,
  forwardedOrigin,
  inList,
  limiter,
  MINUTE,
  nameThrottle,
  peerOf,
  secureRequest,
  throttleKey,
} from "./throttle.ts";
import { createTotp, type Factor } from "./totp/totp.ts";

/** The language the app shows right now, when it is not the person's saved one. */
const LANGUAGE_HEADER = "x-catodi-language";

export type Me = z.infer<typeof contract.Me>;
export type Person = z.infer<typeof contract.Person>;
export type User = z.infer<typeof contract.User>;
export type Device = z.infer<typeof contract.Device>;
export type Platform = (typeof platform.enumValues)[number];
export type DeviceIn = { name: string; platform: Platform; appVersion: string };
export type PasswordMode = z.infer<typeof contract.PasswordMode>;
/** How a session was made: only the activity log says it, never the session (rule 1). */
export type Via = "password" | "proxy" | "setup" | "invite" | "device-code" | "recovery" | "oidc";

const DAY = 24 * 3600_000;
/** A session unused this long is gone (auth spec §7). */
export const IDLE_MS = 180 * DAY;
const TOUCH_MS = MINUTE;
const CODE_MS = MINUTE;
/** A session this young counts as the step-up by itself (auth spec §7). */
export const FRESH_MS = 10 * MINUTE;
/** Agent scopes that need a second factor to grant (auth spec §13). */
const ADMIN_SCOPES = new Set(["admin.write", "admin.secrets"]);
const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);
export const SESSION_COOKIE = "catodi_session";
/** A person ID that never exists, so an unknown name does the same access read as a known one (rule 7). */
const NOBODY = "us_00000000000000000000000000";

const VIA = z.enum(["password", "proxy", "setup", "invite", "device-code", "recovery", "oidc"]);
const none = z.object({});
export const activities = {
  signedIn: defineActivity("auth.signed-in", z.object({ via: VIA })),
  signInRefused: defineActivity(
    "auth.sign-in-refused",
    z.object({ reason: z.enum(["unknown", "wrong", "disabled", "mode", "other"]) }),
  ),
  signedOut: defineActivity("auth.signed-out", none),
  deviceRevoked: defineActivity("device.revoked", none),
  passwordChanged: defineActivity("password.changed", none),
  personCreated: defineActivity("person.created", none),
  personUpdated: defineActivity("person.updated", none),
  personDeleted: defineActivity("person.deleted", none),
};

/** Control and direction-mark characters (auth spec §4, §7). */
const UNSAFE = /[\p{Cc}؜‎‏‪-‮⁦-⁩]/gu;
/** A device name as stored: unsafe characters removed, at most 60 characters. */
export const deviceName = (s: string) => cleanName(s).slice(0, 60) || "Device";
/** Control and direction marks removed, trimmed. */
export const cleanName = (s: string) => s.replace(UNSAFE, "").trim();

const invalid = (path: string, message: string) =>
  new Problem(kernelErrors.invalidInput, { issues: [{ path, message }] });

/** A person's name: trimmed, 1–40 characters, no control or direction marks. */
export function personName(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > 40 || new RegExp(UNSAFE.source, "u").test(name))
    throw invalid("name", "1 to 40 characters, without control or direction marks");
  return name;
}

/** A proxy e-mail as linked: the same plain ASCII, lower-cased form the proxy header must have (auth spec §5). */
function proxyEmail(raw: string): string {
  const email = plainEmail(raw);
  if (!email) throw invalid("proxyEmail", "one plain ASCII e-mail address of at most 254 characters");
  return email;
}

/** Postgres unique violation on `constraint`. Drizzle wraps the driver's error in `cause`. */
const unique = (err: unknown, constraint: string) => {
  const e = ((err as { cause?: unknown }).cause ?? err) as { code?: string; constraint_name?: string };
  return e.code === "23505" && e.constraint_name === constraint;
};

const b64sha = (s: string) => createHash("sha256").update(s).digest("base64url");

/** Native apps may receive a sign-in code only at these addresses (auth spec §6): exactly the product's own app link
 * (`catodi://auth`, `catodi-music://auth`), or a loopback port for desktop apps. */
export const allowedRedirect = (uri: string, appScheme: string) =>
  uri === `${appScheme}://auth` || /^http:\/\/127\.0\.0\.1:\d{1,5}\/[\x21-\x7e]*$/.test(uri);

const AddUser = contract.createUser.request.body.content["application/json"].schema;
const ChangeUser = contract.updateUser.request.body.content["application/json"].schema;

export type IdentityDeps = {
  db: Db;
  events: Events;
  settings: Settings;
  access: Access;
  audit: Audit;
  mail: Mail;
  log: Logger;
  /** The product this server is: the TOTP issuer, the app link native sign-in returns to, pages and log lines. */
  product: Product;
  /** CATODI_PROXY_SECRET as read at start ("" when unset). */
  proxySecretEnv: string;
  /** Seals TOTP secrets. Tests may leave it out: then a key in memory only. */
  tokenbox?: Tokenbox;
  now?: () => number;
};

export type IdentityCore = Awaited<ReturnType<typeof createIdentity>>;

export async function createIdentity(deps: IdentityDeps) {
  const { db, events, settings, access, audit, mail, log } = deps;
  const now = deps.now ?? Date.now;
  const at = () => new Date(now());
  // Verified against for unknown names and people without a password: the same argon2id work as a real check.
  const dummy = await Bun.password.hash(newSecret("s"));
  const limits = {
    passwordIp: limiter(10, MINUTE, now),
    names: nameThrottle(now),
    exchangeIp: limiter(20, MINUTE, now),
  };
  // shortcut: sign-in codes live in this process, lost on restart; move them to the db for several processes.
  const codes = new Map<string, { personId: string; challenge: string; via: Via; until: number }>();
  const totp = createTotp({
    db,
    issuer: deps.product.name,
    audit,
    tokenbox: deps.tokenbox ?? createTokenbox(Buffer.from(crypto.getRandomValues(new Uint8Array(32)))),
    now,
  });

  const envSecret = deps.proxySecretEnv;
  const envSecretOk = envSecret.length >= 32 && envSecret.length <= 256;
  if (envSecret && !envSecretOk)
    log("error", "CATODI_PROXY_SECRET must be 32 to 256 characters; proxy sign-in is refused until it is");

  const mode = () => settings.get<PasswordMode>("auth.passwordMode");
  const trusted = () => settings.get<string[]>("auth.proxyTrusted");

  /** The proxy secret in force, from CATODI_PROXY_SECRET only (ADMIN-18); undefined when unset or bad (fails closed). */
  const proxySecret = (): string | undefined => (envSecretOk ? envSecret : undefined);

  /** Whether a person with this role may use a password in the current mode (rule 4). */
  function passwordAllowed(role: Me["role"]): boolean {
    const m = mode();
    return m === "everyone" || (m === "admins" && role === "admin");
  }

  const personOut = (p: typeof person.$inferSelect): Person => ({
    id: p.id,
    name: p.name,
    language: p.language,
    email: p.email,
  });

  /** Me for a session row; null when the person is disabled. Access is read fresh every time. */
  async function meOf(s: typeof session.$inferSelect, p: typeof person.$inferSelect): Promise<Me | null> {
    const [a, t, oidcRows] = await Promise.all([
      access.get(p.id),
      totp.state(p.id),
      db.db
        .select({ email: identity.email, notice: identity.notice })
        .from(identity)
        .where(and(eq(identity.personId, p.id), eq(identity.kind, "oidc"), ne(identity.subject, ""))),
    ]);
    if (a.disabled) return null;
    return {
      person: personOut(p),
      role: a.role,
      flags: a.flags,
      libraries: a.libraries,
      profile: s.profileId
        ? { id: s.profileId, kidsMaxAge: s.kidsMaxAge as z.infer<typeof contract.KidsMaxAge> }
        : null,
      deviceId: s.id,
      totp: t,
      oidc: { linked: oidcRows.length > 0, email: oidcRows[0]?.email ?? null, notice: !!oidcRows[0]?.notice },
      locked: p.locked,
    };
  }

  const live = () => gt(session.lastSeenAt, new Date(now() - IDLE_MS));

  async function sessionRow(where: ReturnType<typeof eq>) {
    const [row] = await db.db
      .select({ s: session, p: person })
      .from(session)
      .innerJoin(person, eq(person.id, session.personId))
      .where(and(where, live()));
    return row;
  }

  /** Me for a session ID (the SSE re-check, and after a sign-in). */
  async function meBySession(id: string): Promise<Me | null> {
    const row = await sessionRow(eq(session.id, id));
    return row ? meOf(row.s, row.p) : null;
  }

  function tokenOf(req: Request): { token: string; cookie: boolean } {
    const fromCookie = req.headers
      .get("cookie")
      ?.split(/;\s*/)
      .find((c) => c.startsWith(`${SESSION_COOKIE}=`))
      ?.slice(SESSION_COOKIE.length + 1);
    if (fromCookie) return { token: fromCookie, cookie: true };
    return { token: req.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1] ?? "", cookie: false };
  }

  /**
   * A cookie write must come from our own page (auth spec §7): the request's origin, the public URL, or the origin a
   * trusted proxy (auth.proxyTrusted) reports in X-Forwarded-Proto/Host. Behind a proxy the request's own origin is the
   * inner `http://…`; forwarded headers from any other peer count for nothing.
   */
  function originOk(req: Request): boolean {
    const origin = req.headers.get("origin");
    if (!origin) return false;
    const pub = settings.get<string>("server.publicUrl");
    return (
      origin === new URL(req.url).origin ||
      (!!pub && origin === new URL(pub).origin) ||
      origin === forwardedOrigin(req, trusted())
    );
  }

  let warned = false;
  /** The client's address (auth spec §12); says once per process when a proxy in front is not listed. */
  function addressOf(req: Request): string {
    const peer = peerOf(req);
    if (!warned && peer && req.headers.has("x-forwarded-for") && !inList(peer, trusted())) {
      warned = true;
      log(
        "warn",
        "a request came with X-Forwarded-For from an address that is not in auth.proxyTrusted: if it is your reverse proxy, add it to that setting, or everyone behind it shares one sign-in limit",
        { peer },
      );
    }
    return clientAddress(req, trusted());
  }

  /** The one way a route learns its caller (auth spec §7). Only a session token counts (rule 8). */
  async function resolveMe(req: Request): Promise<Me | null> {
    const { token, cookie } = tokenOf(req);
    if (parseSecret(token) !== "s") return null;
    const row = await sessionRow(eq(session.tokenHash, hashSecret(token)));
    if (!row) return null;
    if (cookie && WRITES.has(req.method) && !originOk(req)) throw new Problem(identityErrors.originRefused);
    const me = await meOf(row.s, row.p);
    if (me && now() - row.s.lastSeenAt.getTime() >= TOUCH_MS)
      await db.db
        .update(session)
        .set({ lastSeenAt: at(), lastIp: addressOf(req) || null })
        .where(eq(session.id, row.s.id));
    return me;
  }

  async function requireMe(req: Request): Promise<Me> {
    const me = await resolveMe(req);
    if (!me) throw new Problem(identityErrors.signInRequired);
    // The app shows another language than the saved one (one library language picked): this answer's texts follow.
    const shown = req.headers.get(LANGUAGE_HEADER);
    return shown && (languages as string[]).includes(shown) ? { ...me, person: { ...me.person, language: shown } } : me;
  }

  /**
   * The one step-up helper (auth spec §7, rules 2, 3, 6). Never reads the proxy header, never demands set-up.
   * Passes when the session is younger than 10 minutes, or the person has no TOTP, or `totpCode` is right (and then
   * spent); else 403 auth.step-up-required with params.need "totp". A wrong code counts towards the TOTP throttle.
   * Recovery codes are not taken here. With `link` (linking or unlinking a sign-in identity, §17) a person without
   * TOTP gives the next proof instead of passing (linkProof), and a session that confirmed it's them on the sign-in
   * form over the page (reconfirm) passes once; stepUp itself never takes a password. `"delete"` (deleting your own
   * account) is the same, except that an OIDC person without a password is not sent to the provider: the session is
   * the proof, as for a proxy person.
   */
  async function stepUp(me: Me, input: { totpCode?: string }, link?: boolean | "delete"): Promise<void> {
    const [s] = await db.db.select({ createdAt: session.createdAt }).from(session).where(eq(session.id, me.deviceId));
    if (s && now() - s.createdAt.getTime() < FRESH_MS) return;
    if (link) {
      const until = reconfirmed.get(me.deviceId);
      reconfirmed.delete(me.deviceId);
      if (until && until > now()) return;
    }
    if (await totp.isOn(me.person.id)) {
      if (input.totpCode && (await totp.check(me.person.id, input.totpCode))) return;
      throw new Problem(identityErrors.stepUpRequired, { need: "totp" });
    }
    if (link) await linkProof(me, link === "delete");
  }

  /**
   * Linking or unlinking a sign-in identity, without two-step, on a session older than 10 minutes (auth spec §17
   * "Step-up for links"): a password person the mode lets use it confirms on the sign-in form shown over the page
   * (need "sign-in", then reconfirm; no password here); else an OIDC person
   * re-authenticates through the linked provider (need "oidc"; reauthMyOidc's callback takes that proof); else
   * (proxy only, or no factor at all) the session is the proof.
   */
  async function linkProof(me: Me, noOidc = false): Promise<void> {
    const ways = await db.db
      .select({ kind: identity.kind, subject: identity.subject })
      .from(identity)
      .where(eq(identity.personId, me.person.id));
    if (ways.some((w) => w.kind === "password") && passwordAllowed(me.role))
      throw new Problem(identityErrors.stepUpRequired, { need: "sign-in" });
    if (!noOidc && ways.some((w) => w.kind === "oidc" && w.subject))
      throw new Problem(identityErrors.stepUpRequired, { need: "oidc" });
  }

  /**
   * The sign-in form over the page (auth spec §17, the named exception to rule 3, owner 28 Nov 2026): the full
   * password check and two-step of a sign-in, for the signed-in person only (another person's right password is the
   * same auth.sign-in-failed). It makes no session and signs nobody out: this session's next link step within
   * 10 minutes passes, once. Kept in memory per session, like the connect grants.
   */
  // shortcut: reconfirms live in this process, lost on restart; move them to the db for several processes.
  const reconfirmed = new Map<string, number>();
  async function reconfirm(me: Me, input: { name: string; password: string } & Factor, ip: string): Promise<void> {
    const personId = await checkPassword(input.name, input.password, ip, me.person.id);
    await passwordFactor(personId, input);
    for (const [k, until] of reconfirmed) if (until <= now()) reconfirmed.delete(k);
    reconfirmed.set(me.deviceId, now() + FRESH_MS);
  }

  /**
   * Granting admin.write or admin.secrets to an agent (auth spec §13): TOTP on and a right code, whatever the
   * session's age; else 403 auth.second-factor-required. Not a step-up: it may demand set-up. Other scopes pass.
   */
  async function secondFactor(me: Me, scopes: readonly string[], totpCode: string | undefined): Promise<void> {
    if (!scopes.some((s) => ADMIN_SCOPES.has(s))) return;
    if (!totpCode || !(await totp.isOn(me.person.id)) || !(await totp.check(me.person.id, totpCode)))
      throw new Problem(identityErrors.secondFactorRequired);
  }

  /** Admin: turns someone else's TOTP off (auth spec §18); not on yourself (access.self). Signs no device out. */
  async function resetTotp(personId: string, by: string) {
    if (personId === by) throw new Problem(accessErrors.self);
    if (!(await handle.person(personId))) throw new Problem(identityErrors.personNotFound);
    await totp.turnOff(personId, by);
  }

  /** A password sign-in after checkPassword: the TOTP of a person who has it on (auth spec §18). */
  const passwordFactor = (personId: string, f: Factor) => totp.signInFactor(personId, f);

  /**
   * The one password check every sign-in surface goes through. Throttled per address and per name; every refusal
   * (unknown name, wrong password, no password, disabled, mode) does the same work and throws the same
   * 401 auth.sign-in-failed (rules 4 and 7). Returns the person's ID. With `only` (reconfirm) another person's right
   * password is one more such refusal ("other"): counted, recorded, the same work.
   */
  async function checkPassword(name: string, password: string, ip: string, only?: string): Promise<string> {
    limits.passwordIp(throttleKey(ip));
    // Longer than any name or password can be (the contract's bounds; the /link form has none of its own): refused
    // before the name throttle keeps it as a key.
    if (name.length > 100 || password.length > 256) {
      await audit.record(db.db, { kind: activities.signInRefused, actor: "system", params: { reason: "unknown" }, ip });
      throw new Problem(identityErrors.signInFailed);
    }
    const key = name.trim().toLowerCase();
    limits.names.take(key);
    const [row] = await db.db
      .select({ id: person.id, secret: identity.secret })
      .from(person)
      .leftJoin(identity, and(eq(identity.personId, person.id), eq(identity.kind, "password")))
      .where(eq(sql`lower(${person.name})`, key));
    const ok = await Bun.password.verify(password, row?.secret ?? dummy);
    const a = await access.get(row?.id ?? NOBODY);
    const reason = !row
      ? "unknown"
      : !row.secret || !ok
        ? "wrong"
        : a.disabled
          ? "disabled"
          : !passwordAllowed(a.role)
            ? "mode"
            : only && row.id !== only
              ? "other"
              : null;
    if (reason || !row) {
      await audit.record(db.db, {
        kind: activities.signInRefused,
        actor: row?.id ?? "system",
        params: { reason: reason ?? "unknown" },
        ip,
      });
      throw new Problem(identityErrors.signInFailed);
    }
    limits.names.clear(key);
    return row.id;
  }

  /** Makes a session in `tx` and records the sign-in. The token is returned once; only its hash is stored. */
  async function createSession(tx: Tx, personId: string, device: DeviceIn, ip: string, via: Via) {
    const token = newSecret("s");
    const id = newId("dv", now());
    await tx.insert(session).values({
      id,
      tokenHash: hashSecret(token),
      personId,
      deviceName: deviceName(device.name),
      platform: device.platform,
      appVersion: device.appVersion.slice(0, 40),
      createdAt: at(),
      lastSeenAt: at(),
      lastIp: ip || null,
    });
    await audit.record(tx, { kind: activities.signedIn, actor: personId, subject: id, params: { via }, ip });
    return { token, deviceId: id };
  }

  /** Signs a device in as `personId` in its own transaction; the token and Me for the response. */
  async function signIn(personId: string, device: DeviceIn, ip: string, via: Via) {
    const { token, deviceId } = await db.db.transaction((tx) => createSession(tx, personId, device, ip, via));
    const me = await meBySession(deviceId);
    if (!me) throw new Problem(identityErrors.signInFailed);
    return { token, me };
  }

  /** Deletes sessions matching `where` in `tx` and emits session.revoked for each, which ends its SSE stream. */
  async function dropSessions(tx: Tx, where: ReturnType<typeof and>) {
    const gone = await tx.delete(session).where(where).returning({ id: session.id, personId: session.personId });
    for (const s of gone) await events.emit(tx, { type: "session.revoked", subject: s.id, audience: s.personId });
    return gone;
  }

  /** Signs one device out. `personId` limits it to that person's devices. 404 device.not-found otherwise. */
  async function revokeDevice(deviceId: string, personId: string, by: string, own: boolean) {
    await db.db.transaction(async (tx) => {
      const gone = await dropSessions(tx, and(eq(session.id, deviceId), eq(session.personId, personId)));
      if (!gone.length) throw new Problem(identityErrors.deviceNotFound);
      await audit.record(tx, {
        kind: own ? activities.signedOut : activities.deviceRevoked,
        actor: by,
        subject: deviceId,
      });
    });
  }

  /** Signs out every device of the person except `keep` (the caller's own), each in the activity log. */
  async function revokeOtherDevices(personId: string, keep: string) {
    await db.db.transaction(async (tx) => {
      const gone = await dropSessions(tx, and(eq(session.personId, personId), ne(session.id, keep)));
      for (const g of gone) await audit.record(tx, { kind: activities.deviceRevoked, actor: personId, subject: g.id });
    });
  }

  async function revokeSessions(personId: string, opts: { except?: string } = {}) {
    await db.db.transaction((tx) =>
      dropSessions(tx, and(eq(session.personId, personId), opts.except ? ne(session.id, opts.except) : undefined)),
    );
  }

  /** Sets or replaces the person's password in `tx` (length is checked by the contract). */
  async function setPassword(tx: Tx, personId: string, password: string) {
    const secret = await Bun.password.hash(password);
    await tx.delete(identity).where(and(eq(identity.personId, personId), eq(identity.kind, "password")));
    await tx.insert(identity).values({ personId, kind: "password", subject: "", secret, createdAt: at() });
  }

  /** Links (or with null unlinks) the person's proxy e-mail in `tx`. */
  async function setProxyEmail(tx: Tx, personId: string, email: string | null) {
    await tx.delete(identity).where(and(eq(identity.personId, personId), eq(identity.kind, "proxy")));
    if (email === null) return;
    try {
      await tx.insert(identity).values({ personId, kind: "proxy", subject: proxyEmail(email), createdAt: at() });
    } catch (err) {
      if (unique(err, "identity_subject")) throw invalid("proxyEmail", "already linked to someone else");
      throw err;
    }
  }

  /** Links an OIDC e-mail to the person in `tx`, waiting for its first sign-in; null unlinks OIDC (auth spec §17). */
  async function setOidcEmail(tx: Tx, personId: string, raw: string | null) {
    await tx.delete(identity).where(and(eq(identity.personId, personId), eq(identity.kind, "oidc")));
    if (raw === null) return;
    const email = plainEmail(raw);
    if (!email) throw invalid("oidcEmail", "one plain ASCII e-mail address of at most 254 characters");
    try {
      await tx.insert(identity).values({ personId, kind: "oidc", subject: "", email, createdAt: at() });
    } catch (err) {
      if (unique(err, "identity_oidc_email")) throw invalid("oidcEmail", "already linked to someone else");
      throw err;
    }
  }

  /** Adds a person in `tx`; 409 auth.name-taken when the name is in use (case-insensitive). */
  async function createPerson(tx: Tx, input: { name: string; language: string; email?: string | null }) {
    const id = newId("us", now());
    try {
      await tx.insert(person).values({
        id,
        name: personName(input.name),
        language: input.language,
        email: input.email ?? null,
        createdAt: at(),
      });
    } catch (err) {
      // The failed insert aborts the caller's transaction; the thrown problem rolls it back.
      throw unique(err, "person_name") ? new Problem(identityErrors.nameTaken) : err;
    }
    return id;
  }

  /** Changes name, language or e-mail in `tx`; 409 auth.name-taken, 404 person.not-found. */
  async function updatePerson(
    tx: Tx,
    id: string,
    change: { name?: string; language?: string; email?: string | null; locked?: boolean },
  ) {
    const set = { ...change, ...(change.name !== undefined ? { name: personName(change.name) } : {}) };
    try {
      const done = Object.keys(set).length
        ? await tx.update(person).set(set).where(eq(person.id, id)).returning({ id: person.id })
        : await tx.select({ id: person.id }).from(person).where(eq(person.id, id));
      if (!done.length) throw new Problem(identityErrors.personNotFound);
    } catch (err) {
      if (unique(err, "person_name")) throw new Problem(identityErrors.nameTaken);
      throw err;
    }
  }

  async function users(opts: { id?: string; cursor?: string; limit?: number } = {}): Promise<User[]> {
    // "person"."id" spelled out: Drizzle leaves columns unqualified in one-table selects, where "id" would bind to
    // the subquery's own table.
    const rows = await db.db
      .select({
        p: person,
        hasPassword: sql<boolean>`exists(select 1 from identity i where i.person_id = "person"."id" and i.kind = 'password')`,
        proxyEmail: sql<
          string | null
        >`(select i.subject from identity i where i.person_id = "person"."id" and i.kind = 'proxy' limit 1)`,
        oidc: sql<{
          email: string | null;
          subject: string;
        } | null>`(select json_build_object('email', i.email, 'subject', i.subject) from identity i where i.person_id = "person"."id" and i.kind = 'oidc' limit 1)`,
        devices: sql<number>`(select count(*)::int from session s where s.person_id = "person"."id")`,
        totp: sql<boolean>`exists(select 1 from totp t where t.person_id = "person"."id" and t.enabled_at is not null)`,
        lastSeenAt: sql<string | null>`(select max(s.last_seen_at) from session s where s.person_id = "person"."id")`,
      })
      .from(person)
      .where(
        opts.id
          ? eq(person.id, opts.id)
          : opts.cursor
            ? gt(sql`lower(${person.name})`, opts.cursor.toLowerCase())
            : undefined,
      )
      .orderBy(asc(sql`lower(${person.name})`))
      .limit(opts.limit ?? 1000);
    // ponytail: one access read per person; a household has a handful.
    return Promise.all(
      rows.map(async (r) => ({
        ...personOut(r.p),
        access: await access.get(r.p.id),
        hasPassword: r.hasPassword,
        proxyEmail: r.proxyEmail,
        oidc: { email: r.oidc?.subject ? null : (r.oidc?.email ?? null), linked: !!r.oidc?.subject },
        devices: r.devices,
        totp: r.totp,
        locked: r.p.locked,
        lastSeenAt: r.lastSeenAt ? new Date(r.lastSeenAt).toISOString() : null,
        createdAt: r.p.createdAt.toISOString(),
      })),
    );
  }

  async function user(id: string): Promise<User> {
    const [u] = await users({ id });
    if (!u) throw new Problem(identityErrors.personNotFound);
    return u;
  }

  async function devices(personId: string, current?: string): Promise<Device[]> {
    const rows = await db.db
      .select()
      .from(session)
      .where(and(eq(session.personId, personId), live()))
      .orderBy(sql`${session.lastSeenAt} desc`);
    return rows.map((s) => ({
      id: s.id,
      name: s.deviceName,
      platform: s.platform,
      appVersion: s.appVersion,
      createdAt: s.createdAt.toISOString(),
      lastSeenAt: s.lastSeenAt.toISOString(),
      current: s.id === current,
    }));
  }

  /** Admin: adds a person directly (households behind a sign-in proxy; others use invites). */
  async function addUser(input: z.infer<typeof AddUser>, by: string): Promise<User> {
    const id = await db.db.transaction(async (tx) => {
      const id = await createPerson(tx, input);
      if (input.proxyEmail) await setProxyEmail(tx, id, input.proxyEmail);
      if (input.oidcEmail) await setOidcEmail(tx, id, input.oidcEmail);
      await access.set(tx, id, { ...input.access, disabled: false }, by);
      await audit.record(tx, { kind: activities.personCreated, actor: by, subject: id });
      return id;
    });
    return user(id);
  }

  /** Admin: renames a person, changes their language, recovery e-mail or linked proxy e-mail, or locks them. */
  async function changeUser(id: string, change: z.infer<typeof ChangeUser>, by: string): Promise<User> {
    const { proxyEmail: proxy, oidcEmail, ...rest } = change;
    await db.db.transaction(async (tx) => {
      await updatePerson(tx, id, rest);
      if (proxy !== undefined) await setProxyEmail(tx, id, proxy);
      if (oidcEmail !== undefined) await setOidcEmail(tx, id, oidcEmail);
      await audit.record(tx, { kind: activities.personUpdated, actor: by, subject: id });
    });
    return user(id);
  }

  /** What modules without a foreign key to the person clean up when one is deleted (onDeletePerson). */
  const forgetters: ((tx: Tx, personId: string) => Promise<unknown>)[] = [];

  /**
   * Deletes a person, after core/access's last-admin guard; their sessions end at once. The one path for an admin's
   * delete and your own (APP-54): rows with a foreign key to the person or their profiles cascade, each module's
   * onDeletePerson cleans the rest in the same transaction (the module keeps the activity log without their IP).
   */
  async function deletePerson(id: string, by: string) {
    await db.db.transaction(async (tx) => {
      const [p] = await tx.select({ id: person.id }).from(person).where(eq(person.id, id)).for("update");
      if (!p) throw new Problem(identityErrors.personNotFound);
      await access.forget(tx, id);
      await dropSessions(tx, and(eq(session.personId, id)));
      for (const forget of forgetters) await forget(tx, id);
      await tx.delete(person).where(eq(person.id, id));
      await audit.record(tx, { kind: activities.personDeleted, actor: by, subject: id });
    });
  }

  /** A one-time code for a native app's browser sign-in (auth spec §6): 256 bits, 60 s, bound to the challenge. */
  function issueCode(personId: string, codeChallenge: string, via: Via): string {
    const code = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    for (const [k, v] of codes) if (v.until <= now()) codes.delete(k);
    codes.set(code, { personId, challenge: codeChallenge, via, until: now() + CODE_MS });
    return code;
  }

  /** Redeems a code with its PKCE verifier (S256); single use. 400 auth.code-invalid for anything wrong. */
  function redeemCode(code: string, verifier: string, ip: string): { personId: string; via: Via } {
    limits.exchangeIp(throttleKey(ip));
    const c = codes.get(code);
    codes.delete(code);
    const a = Buffer.from(b64sha(verifier));
    const b = Buffer.from(c?.challenge ?? "");
    if (!c || c.until <= now() || a.length !== b.length || !timingSafeEqual(a, b))
      throw new Problem(identityErrors.codeInvalid);
    return { personId: c.personId, via: c.via };
  }

  /** The sign-in ways; `req` says whether the proxy button can work for this caller (APP-54). */
  async function methods(req: Request) {
    const [any] = await db.db.select({ id: person.id }).from(person).limit(1);
    const m = mode();
    const oidc = oidcSettings(settings);
    return {
      oidc: oidcOn(oidc) ? { name: oidc.name } : null,
      serverName: serverName(settings.get<string>("server.name"), deps.product.name),
      setupNeeded: !any,
      password: m,
      proxy: proxy.on(),
      proxyHere: proxy.here(req),
      recovery: mail.configured() && m !== "blocked",
    };
  }

  const proxy = createProxy({
    db,
    settings,
    access,
    audit,
    now,
    secret: proxySecret,
    envBad: !!envSecret && !envSecretOk,
  });

  const handle = {
    resolveMe,
    requireMe,
    stepUp,
    secondFactor,
    passwordFactor,
    resetTotp,
    totp,
    async person(id: string) {
      const [p] = await db.db.select().from(person).where(eq(person.id, id));
      return p && personOut(p);
    },
    revokeSessions,
    async setProfile(sessionId: string, profileId: string, kidsMaxAge: number | null) {
      await db.db.update(session).set({ profileId, kidsMaxAge }).where(eq(session.id, sessionId));
    },
    async refreshProfile(profileId: string, kidsMaxAge: number | null | "deleted") {
      await db.db
        .update(session)
        .set(kidsMaxAge === "deleted" ? { profileId: null, kidsMaxAge: null } : { kidsMaxAge })
        .where(eq(session.profileId, profileId));
    },
    // For identity's routes and W1.4's sign-in surfaces:
    meBySession,
    checkPassword,
    reconfirm,
    passwordAllowed,
    createSession,
    signIn,
    revokeDevice,
    revokeOtherDevices,
    setPassword,
    setProxyEmail,
    setOidcEmail,
    createPerson,
    updatePerson,
    deletePerson,
    /** A module's cleanup of what it keeps per person without a foreign key; runs inside deletePerson's transaction. */
    onDeletePerson(fn: (tx: Tx, personId: string) => Promise<unknown>) {
      forgetters.push(fn);
    },
    users,
    user,
    devices,
    issueCode,
    redeemCode,
    methods,
    proxySecret,
    proxy,
    product: deps.product,
    allowedRedirect: (uri: string) => allowedRedirect(uri, deps.product.appScheme),
    addUser,
    changeUser,
    /** Whether a cookie set on this request must be Secure (throttle.ts secureRequest). */
    secureCookie: (req: Request) => secureRequest(req, trusted(), settings.get<string>("server.publicUrl") ?? ""),
    clientAddress: addressOf,
    /** The origin the browser used: a trusted proxy's forwarded one, else the request's own. */
    requestOrigin: (req: Request) => forwardedOrigin(req, trusted()) ?? new URL(req.url).origin,
    /** Deletes sessions idle for 180 days, expired recovery links and invites that can no longer be used (daily job). */
    prune: async () => {
      const at = new Date(now());
      await db.db.delete(session).where(lt(session.lastSeenAt, new Date(now() - IDLE_MS)));
      await db.db.delete(recoveryToken).where(lte(recoveryToken.expiresAt, at));
      await db.db
        .delete(invite)
        .where(or(lte(invite.expiresAt, at), lte(invite.usesLeft, 0), isNotNull(invite.revokedAt)));
    },
    db,
    audit,
    now,
  };

  // Live updates stream to sessions only; a revoked session's stream closes at once (session.revoked), and every
  // stream is re-checked every 60 s against a fresh Me, so a disabled person or a deleted session drops off and a
  // demotion or a switch to a kids profile narrows what the stream sees.
  events.authorizeWith(async (req) => {
    let current = await resolveMe(req).catch(() => null);
    if (!current) return null;
    const { person: p, deviceId } = current;
    const sees = (e: EventRow) => {
      const me = current;
      if (!me || !forProfile(e, me.profile)) return false;
      return (
        e.audience === "everyone" ||
        e.audience === me.person.id ||
        (e.audience === "admins" && access.can(me, "admin")) ||
        (e.audience === "managers" && access.can(me, "requests.manage"))
      );
    };
    return {
      personId: p.id,
      sessionId: deviceId,
      can: sees,
      recheck: async () => {
        current = await handle.meBySession(deviceId);
        return current !== null;
      },
    };
  });

  return handle;
}
