// OIDC relying party (auth spec §17), written from OpenID Connect Core 1.0, Discovery 1.0, RFC 6749, 7636 and 9207
// with oauth4webapi doing the protocol checks. One provider, Auth Code + PKCE S256, state and nonce bound to this
// browser by the catodi_oidc cookie. Who it is: (issuer, subject), then an admin-linked verified e-mail, then
// auto-create for allowed groups, then deny; never by name. Linking from Settings → Security (connect) and unlinking
// take the link step-up (§17 "Step-up for links"): a one-time grant from a POST, or a forced fresh login through the
// already-linked provider (reauth); the round trip of the new identity is never the proof.
import { createHash, timingSafeEqual } from "node:crypto";
import { type Access, DEFAULT_FLAGS, requireGrownUp } from "@catodi/access";
import { defineActivity } from "@catodi/audit";
import { identity as contract } from "@catodi/contract";
import { type Key, pickLanguage, translator } from "@catodi/i18n";
import { esc, htmlPage, type Logger, PAGE_HEADERS, Problem } from "@catodi/kernel";
import type { Tx } from "@catodi/kernel/events";
import type { Mail } from "@catodi/mail";
import type { Settings } from "@catodi/settings";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import * as oauth from "oauth4webapi";
import { z } from "zod";
import { identityErrors, requireUnlocked } from "../defs.ts";
import { cleanName, type DeviceIn, type IdentityCore, type Me, SESSION_COOKIE } from "../identity.ts";
import { plainEmail } from "../proxy.ts";
import { signedIn } from "../routes.ts";
import { identity, person } from "../schema.ts";
import { limiter, MINUTE, throttleKey } from "../throttle.ts";

export const OIDC_COOKIE = "catodi_oidc";
export const CALLBACK_PATH = "/api/v1/auth/oidc/callback";
const TX_MS = 10 * MINUTE;
const MAX_TX = 1000;
const CACHE_MS = 60 * MINUTE;
const TIMEOUT_MS = 10_000;
const SKEW_S = 120;

const REASONS = [
  "off",
  "state-invalid",
  "provider-error",
  "not-allowed",
  "no-account",
  "disabled",
  "taken",
  "reauth-failed",
] as const;
/** How long the path connectMyOidc or reauthMyOidc answers stays good. */
const GRANT_MS = 5 * MINUTE;
export type Reason = (typeof REASONS)[number];
const none = z.object({});
export const oidcActivities = {
  linked: defineActivity("oidc.linked", z.object({ how: z.enum(["email", "connect"]) })),
  unlinked: defineActivity("oidc.unlinked", none),
  created: defineActivity("oidc.created", none),
  roleChanged: defineActivity("oidc.role-changed", z.object({ role: z.enum(["viewer", "admin"]) })),
  refused: defineActivity("oidc.refused", z.object({ reason: z.enum(REASONS) })),
};

/** A refusal of the callback: written as oidc.refused and sent back as ?error=oidc.<reason>. */
class Refusal extends Error {
  constructor(
    readonly reason: Reason | "issuer-mismatch",
    readonly actor = "system",
  ) {
    super(reason);
  }
}

export type OidcSettings = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  name: string;
  allowed: string[];
  admins: string[];
  publicUrl: string;
};

export function oidcSettings(settings: Settings): OidcSettings {
  return {
    issuer: settings.get<string>("auth.oidcIssuer") ?? "",
    clientId: settings.get<string>("auth.oidcClientId") ?? "",
    clientSecret: settings.secret("auth.oidcClientSecret") ?? "",
    name: settings.get<string>("auth.oidcName") ?? "OIDC",
    allowed: settings.get<string[]>("auth.oidcAllowedGroups") ?? [],
    admins: settings.get<string[]>("auth.oidcAdminGroups") ?? [],
    publicUrl: settings.get<string>("server.publicUrl") ?? "",
  };
}

/** OIDC is on with an issuer, a client ID and the public URL (the redirect URI never comes from a Host header). */
export const oidcOn = (s: OidcSettings) => !!(s.issuer && s.clientId && s.publicUrl);

type Purpose = "sign-in" | "link" | "connect" | "reauth";
type Next = "connect" | "unlink";
type Transaction = {
  browser: Buffer;
  nonce: string;
  verifier: string;
  purpose: Purpose;
  /** Native sign-in: where the app waits for its one-time code. */
  redirectUri?: string;
  codeChallenge?: string;
  appState?: string;
  /** link: the /link page's session. */
  linkSid?: string;
  /** connect and reauth: who asked, and from which session (the callback needs it still signed in). */
  personId?: string;
  deviceId?: string;
  /** reauth: what the proven login goes on to. */
  next?: Next;
  started: number;
  until: number;
};
/** A one-time permission to start connect or reauth, for one session (made by a POST, so never by a cross-site link). */
type Grant = { personId: string; deviceId: string; purpose: "connect" | "reauth"; next?: Next; until: number };

/** What a provider says about a person, after every ID token check. */
export type Claims = {
  iss: string;
  sub: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
  username?: string;
  locale?: string;
  groups: string[];
  /** auth_time (seconds), when the provider sends it. */
  authTime?: number;
};

export type OidcDeps = {
  id: IdentityCore;
  access: Access;
  settings: Settings;
  mail: Mail;
  log: Logger;
  /** Tests pass tools/fake-oidc's handler here. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Signs the /link page's session in; false when it is gone. */
  linkSignIn?: (sid: string, personId: string) => boolean;
};

const sha = (s: string) => createHash("sha256").update(s).digest();
const rnd = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const BROWSER: DeviceIn = { name: "Browser", platform: "web", appVersion: "" };
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((g): g is string => typeof g === "string") : undefined);

export function createOidc(deps: OidcDeps) {
  const { id, access, settings } = deps;
  const { db, audit, now } = id;
  const perIp = limiter(20, MINUTE, now);
  // shortcut: OIDC state lives in this process, lost on restart; move it to the db for several processes.
  const txs = new Map<string, Transaction>();
  const grants = new Map<string, Grant>();
  let cached: { issuer: string; as: oauth.AuthorizationServer; until: number } | undefined;

  const cfg = () => oidcSettings(settings);
  const on = () => oidcOn(cfg());
  const callbackUrl = (base: string) => `${base}${CALLBACK_PATH}`;

  /** Options for every outbound call: the 10-second timeout, http only when the issuer is http (local). */
  const http = (issuer: string) => ({
    signal: AbortSignal.timeout(TIMEOUT_MS),
    [oauth.allowInsecureRequests]: issuer.startsWith("http:"),
    ...(deps.fetch ? { [oauth.customFetch]: deps.fetch } : {}),
  });

  /** The provider's metadata, cached for an hour; its issuer must equal the setting exactly. */
  async function server(c: OidcSettings, fresh = false): Promise<oauth.AuthorizationServer> {
    if (!fresh && cached?.issuer === c.issuer && cached.until > now()) return cached.as;
    let as: oauth.AuthorizationServer;
    try {
      const url = new URL(c.issuer);
      as = await oauth.processDiscoveryResponse(
        url,
        await oauth.discoveryRequest(url, { algorithm: "oidc", ...http(c.issuer) }),
      );
    } catch (err) {
      const mismatch = err instanceof oauth.OperationProcessingError && err.code === oauth.JSON_ATTRIBUTE_COMPARISON;
      throw new Refusal(mismatch ? "issuer-mismatch" : "provider-error");
    }
    if (as.issuer !== c.issuer) throw new Refusal("issuer-mismatch");
    if (!fresh) cached = { issuer: c.issuer, as, until: now() + CACHE_MS };
    return as;
  }

  const client = (c: OidcSettings): oauth.Client => ({
    client_id: c.clientId,
    // The injected clock (tests) and two minutes of skew for exp and iat.
    [oauth.clockSkew]: Math.round((now() - Date.now()) / 1000),
    [oauth.clockTolerance]: SKEW_S,
  });

  const langOf = (c: Context) =>
    pickLanguage((c.req.header("accept-language") ?? "").split(",").map((s) => s.split(";")[0]?.trim() ?? ""));
  const t = (c: Context) => translator(langOf(c));
  /** Problems before the provider: a small translated page (the shared server-page shell), never a redirect. */
  function errorPage(c: Context, status: number, code: Key) {
    const tr = t(c);
    const product = id.product.name;
    const body = `<h1>${esc(tr("oidcPageTitle"))}</h1><p role="alert">${esc(tr(code))}</p><p><a href="/">${esc(tr("oidcPageBack", { product }))}</a></p>`;
    for (const [k, v] of Object.entries(PAGE_HEADERS)) c.header(k, v);
    return c.body(htmlPage({ lang: langOf(c), title: tr("oidcPageTitle"), product, body }), status as 400);
  }

  /** Per address, 20 a minute for start and callback together; a page over it. */
  function throttled(c: Context): Response | undefined {
    try {
      perIp(throttleKey(id.clientAddress(c.req.raw)));
    } catch (err) {
      if (!(err instanceof Problem)) throw err;
      c.header("retry-after", String(err.params.retryAfterS));
      return errorPage(c, 429, "auth.throttled");
    }
  }

  async function refuse(reason: Reason, actor = "system", ip = ""): Promise<never> {
    await audit.record(db.db, { kind: oidcActivities.refused, actor, params: { reason }, ip });
    throw new Refusal(reason, actor);
  }

  // --- Who it is (§17 "Who it is") ---

  const meets = (groups: string[], wanted: string[]) => wanted.some((g) => groups.includes(g));

  /** The (issuer, subject) link, then a waiting admin-linked e-mail (verified only), then auto-create, then deny. */
  async function resolve(claims: Claims, c: OidcSettings, ip: string): Promise<string> {
    if (c.allowed.length && !meets(claims.groups, c.allowed)) return refuse("not-allowed", "system", ip);
    const [linked] = await db.db
      .select({ personId: identity.personId })
      .from(identity)
      .where(and(eq(identity.kind, "oidc"), eq(identity.issuer, claims.iss), eq(identity.subject, claims.sub)));
    if (linked) return linked.personId;
    const email = claims.emailVerified && claims.email ? plainEmail(claims.email) : undefined;
    if (email) {
      const [waiting] = await db.db
        .update(identity)
        .set({ issuer: claims.iss, subject: claims.sub, notice: true })
        .where(and(eq(identity.kind, "oidc"), eq(identity.subject, ""), eq(identity.email, email)))
        .returning({ personId: identity.personId });
      if (waiting) {
        await audit.record(db.db, {
          kind: oidcActivities.linked,
          actor: waiting.personId,
          subject: waiting.personId,
          params: { how: "email" },
          ip,
        });
        mailLinked(waiting.personId, claims);
        return waiting.personId;
      }
    }
    if (!c.allowed.length) return refuse("no-account", "system", ip);
    return db.db.transaction(async (tx) => {
      const personId = await id.createPerson(tx, {
        name: await freeName(tx, claims),
        language: pickLanguage(claims.locale ? [claims.locale] : []),
      });
      await tx.insert(identity).values({
        personId,
        kind: "oidc",
        issuer: claims.iss,
        subject: claims.sub,
        createdAt: new Date(now()),
      });
      await access.set(
        tx,
        personId,
        { role: "viewer", flags: DEFAULT_FLAGS, libraries: null, disabled: false },
        "system",
      );
      await audit.record(tx, { kind: oidcActivities.created, actor: "system", subject: personId, ip });
      return personId;
    });
  }

  /** A name for a new person: name, else preferred_username, else the e-mail's local part; a taken one gets " 2"… */
  async function freeName(tx: Tx, claims: Claims): Promise<string> {
    const base =
      [claims.name, claims.username, claims.email?.split("@")[0]]
        .map((n) => cleanName(n ?? "").slice(0, 36))
        .find(Boolean) ?? "Person";
    for (let n = 1; n < 1000; n++) {
      const name = n === 1 ? base : `${base} ${n}`;
      const [taken] = await tx
        .select({ id: person.id })
        .from(person)
        .where(eq(sql`lower(${person.name})`, name.toLowerCase()));
      if (!taken) return name;
    }
    return `${base} ${rnd().slice(0, 6)}`;
  }

  /** Admin groups set the role at every sign-in; never the last enabled admin (logged, the sign-in goes on). */
  async function syncRole(personId: string, claims: Claims, c: OidcSettings) {
    if (!c.admins.length) return;
    const a = await access.get(personId);
    const role = meets(claims.groups, c.admins) ? "admin" : a.role === "admin" ? "viewer" : a.role;
    if (role === a.role) return;
    try {
      await db.db.transaction(async (tx) => {
        await access.set(tx, personId, { ...a, role }, "system");
        await audit.record(tx, {
          kind: oidcActivities.roleChanged,
          actor: "system",
          subject: personId,
          params: { role: role as "viewer" | "admin" },
        });
      });
    } catch (err) {
      if (!(err instanceof Problem) || err.def.code !== "access.last-admin") throw err;
      deps.log("warn", "OIDC admin groups would demote the last admin; the role stays", { code: err.def.code });
    }
  }

  /**
   * connect: links this (issuer, subject) to the signed-in person, replacing any OIDC identity they had, with the
   * account's e-mail for Settings → Security and the "… was connected" notice the apps show (identity.notice).
   */
  async function connect(personId: string, claims: Claims, ip: string) {
    const [other] = await db.db
      .select({ personId: identity.personId })
      .from(identity)
      .where(and(eq(identity.kind, "oidc"), eq(identity.issuer, claims.iss), eq(identity.subject, claims.sub)));
    if (other && other.personId !== personId) return refuse("taken", personId, ip);
    await db.db.transaction(async (tx) => {
      await tx.delete(identity).where(and(eq(identity.personId, personId), eq(identity.kind, "oidc")));
      await tx.insert(identity).values({
        personId,
        kind: "oidc",
        issuer: claims.iss,
        subject: claims.sub,
        email: shownEmail(claims),
        notice: true,
        createdAt: new Date(now()),
        lastUsedAt: new Date(now()),
      });
      await audit.record(tx, {
        kind: oidcActivities.linked,
        actor: personId,
        subject: personId,
        params: { how: "connect" },
        ip,
      });
    });
    mailLinked(personId, claims);
  }

  // The link mail runs after the answer and never fails the link; tests wait on `mailed()`.
  let mailing: Promise<unknown> = Promise.resolve();

  /**
   * The informational link mail (auth spec §17 "Mail on every new link", the one exception to D6): only when mail
   * is set up, only to the linked person's own e-mail, never to admins. Which account, when, and where to remove it;
   * no link. A failure is logged, nothing else.
   */
  function mailLinked(personId: string, claims: Claims) {
    if (!deps.mail.configured()) return;
    const when = new Date(now());
    const work = (async () => {
      const p = await id.person(personId);
      if (!p?.email) return;
      const lang = pickLanguage([p.language]);
      // ponytail: a display name that looks like an address or a URL is left out (no link-like text from the
      // provider in the mail); NFKC folds look-alike dots and slashes ("evil․com"), and line breaks and invisible
      // marks go. The e-mail is already one plain address.
      const folded = (claims.name ?? "")
        .normalize("NFKC")
        .replace(/\p{Cf}/gu, "")
        .replace(/[\p{Zl}\p{Zp}]/gu, " ");
      const name = cleanName(folded).slice(0, 64);
      const account = shownEmail(claims) ?? (/[./:\\@\u3002]/.test(name) ? "" : name);
      const at = new Intl.DateTimeFormat(lang, { dateStyle: "long", timeStyle: "long" }).format(when);
      await deps.mail.send({
        to: p.email,
        kind: "oidc-linked",
        params: { link: "", provider: cfg().name, account: account ? ` (${account})` : "", when: at },
        language: lang,
      });
    })().catch(() => deps.log("warn", "link mail not sent"));
    // One promise for `mailed()`, never a growing chain of results.
    mailing = Promise.all([mailing, work]).then(() => {});
  }

  /** The provider account's e-mail as people know it (plain, at most 254 characters), or null. */
  const shownEmail = (claims: Claims) => (claims.email ? (plainEmail(claims.email) ?? null) : null);

  // --- The protocol ---

  /** Redeems the code and checks the ID token (signature, iss, aud, azp, exp, iat, nonce, sub); the claims. */
  async function redeem(c: OidcSettings, tx: Transaction, params: URLSearchParams): Promise<Claims> {
    const as = await server(c);
    const cl = client(c);
    let result: oauth.TokenEndpointResponse;
    let claims: oauth.IDToken;
    try {
      // State is checked by the transaction lookup already; this checks RFC 9207 iss and the error parameter.
      const callback = oauth.validateAuthResponse(as, cl, params, oauth.skipStateCheck);
      const auth = c.clientSecret ? oauth.ClientSecretBasic(c.clientSecret) : oauth.None();
      const res = await oauth.authorizationCodeGrantRequest(
        as,
        cl,
        auth,
        callback,
        callbackUrl(c.publicUrl),
        tx.verifier,
        http(c.issuer),
      );
      result = await oauth.processAuthorizationCodeResponse(as, cl, res, {
        expectedNonce: tx.nonce,
        requireIdToken: true,
      });
      await signature(c, as, res);
      claims = oauth.getValidatedIdTokenClaims(result) as oauth.IDToken;
    } catch (err) {
      if (err instanceof Refusal) throw err;
      deps.log("warn", "OIDC callback refused by the protocol checks", {
        code: (err as { code?: string }).code ?? "error",
      });
      throw new Refusal("provider-error");
    }
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (aud.length > 1 && claims.azp !== c.clientId) throw new Refusal("provider-error");
    let groups = strings(claims.groups);
    if (!groups && (c.allowed.length || c.admins.length) && as.userinfo_endpoint) {
      try {
        const res = await oauth.userInfoRequest(as, cl, result.access_token, http(c.issuer));
        groups = strings((await oauth.processUserInfoResponse(as, cl, claims.sub, res)).groups);
      } catch {
        throw new Refusal("provider-error");
      }
    }
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    return {
      iss: claims.iss,
      sub: claims.sub,
      email: str(claims.email),
      emailVerified: claims.email_verified === true,
      name: str(claims.name),
      username: str(claims.preferred_username),
      locale: str(claims.locale),
      groups: groups ?? [],
      authTime: typeof claims.auth_time === "number" ? claims.auth_time : undefined,
    };
  }

  /** The signature against the provider's JWKS, asymmetric only; an unknown kid refetches the JWKS once. */
  async function signature(c: OidcSettings, as: oauth.AuthorizationServer, res: Response) {
    try {
      await oauth.validateApplicationLevelSignature(as, res, http(c.issuer));
    } catch (err) {
      if (!(err instanceof oauth.OperationProcessingError) || err.code !== oauth.KEY_SELECTION) throw err;
      // oauth4webapi keeps the JWKS per metadata object; a copy has none, so this fetches it again.
      const fresh = { ...as };
      if (cached?.as === as) cached.as = fresh;
      await oauth.validateApplicationLevelSignature(fresh, res, http(c.issuer));
    }
  }

  // --- Routes ---

  /** Where a refusal goes for a transaction's purpose (a native app only after its redirect was checked). */
  function refusedTo(tx: Transaction | undefined, code: string): string {
    if (tx?.purpose === "link") return `/link?error=${code}`;
    if (tx?.purpose === "connect" || tx?.purpose === "reauth") return `/settings/security?error=${code}`;
    if (tx?.redirectUri) {
      const to = new URL(tx.redirectUri);
      to.searchParams.set("error", code);
      if (tx.appState) to.searchParams.set("state", tx.appState);
      return to.toString();
    }
    return `/sign-in?error=${code}`;
  }

  /** A new transaction for this purpose, 10 minutes. */
  const newTx = (purpose: Purpose): Transaction => ({
    browser: Buffer.alloc(0),
    nonce: oauth.generateRandomNonce(),
    verifier: oauth.generateRandomCodeVerifier(),
    purpose,
    started: now(),
    until: now() + TX_MS,
  });

  /** Keeps the transaction, binds it to this browser (catodi_oidc) and sends the browser to the provider. */
  async function authorize(c: Context, conf: OidcSettings, tx: Transaction, extra: Record<string, string>) {
    let as: oauth.AuthorizationServer;
    try {
      as = await server(conf);
    } catch (err) {
      if (!(err instanceof Refusal)) throw err;
      return errorPage(c, 502, err.reason === "issuer-mismatch" ? "oidc.issuer-mismatch" : "oidc.provider-error");
    }
    if (!as.authorization_endpoint) return errorPage(c, 502, "oidc.provider-error");
    const state = oauth.generateRandomState();
    const browser = rnd();
    tx.browser = sha(browser);
    for (const [k, v] of txs) if (v.until <= now()) txs.delete(k);
    while (txs.size >= MAX_TX) txs.delete(txs.keys().next().value as string);
    txs.set(state, tx);
    setCookie(c, OIDC_COOKIE, browser, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      secure: conf.publicUrl.startsWith("https:"),
      maxAge: TX_MS / 1000,
    });
    const to = new URL(as.authorization_endpoint);
    const scope = ["openid", "email", "profile", ...(conf.allowed.length || conf.admins.length ? ["groups"] : [])];
    for (const [k, v] of Object.entries({
      response_type: "code",
      client_id: conf.clientId,
      redirect_uri: callbackUrl(conf.publicUrl),
      scope: scope.join(" "),
      state,
      nonce: tx.nonce,
      code_challenge: await oauth.calculatePKCECodeChallenge(tx.verifier),
      code_challenge_method: "S256",
      ...extra,
    }))
      to.searchParams.set(k, v);
    return c.redirect(to.toString(), 302);
  }

  /** The path that starts connect or reauth for this session, with a one-time grant (5 minutes). */
  function grant(me: Me, purpose: Grant["purpose"], next?: Next): string {
    for (const [k, v] of grants) if (v.until <= now()) grants.delete(k);
    while (grants.size >= MAX_TX) grants.delete(grants.keys().next().value as string);
    const key = rnd();
    grants.set(key, { personId: me.person.id, deviceId: me.deviceId, purpose, next, until: now() + GRANT_MS });
    return `/api/v1/auth/oidc/start?for=${purpose}&grant=${key}`;
  }

  /**
   * reauth's proof: the login is the linked account (issuer and subject) and fresh (auth_time since the start, with
   * the 2 minutes of skew); a provider that ignores prompt=login or sends no auth_time fails it.
   */
  async function proven(tx: Transaction, claims: Claims): Promise<boolean> {
    if (!tx.personId) return false;
    const [mine] = await db.db
      .select({ issuer: identity.issuer, subject: identity.subject })
      .from(identity)
      .where(and(eq(identity.personId, tx.personId), eq(identity.kind, "oidc")));
    const fresh = claims.authTime !== undefined && claims.authTime * 1000 >= tx.started - SKEW_S * 1000;
    return !!mine?.subject && mine.issuer === claims.iss && mine.subject === claims.sub && fresh;
  }

  function mount(app: OpenAPIHono) {
    app.openapi(contract.startOidcSignIn, async (c) => {
      const stop = throttled(c);
      if (stop) return stop as never;
      const q = c.req.valid("query");
      const conf = cfg();
      if (!oidcOn(conf)) return errorPage(c, 404, "oidc.off") as never;
      const tx = newTx(q.for);
      if (q.for === "sign-in" && (q.redirectUri !== undefined || q.codeChallenge !== undefined)) {
        if (!q.redirectUri || !id.allowedRedirect(q.redirectUri) || !CHALLENGE.test(q.codeChallenge ?? ""))
          return errorPage(c, 400, "auth.redirect-refused") as never;
        Object.assign(tx, { redirectUri: q.redirectUri, codeChallenge: q.codeChallenge, appState: q.state });
      }
      if (q.for === "link") {
        tx.linkSid = getCookie(c, "catodi_link");
        if (!tx.linkSid) return errorPage(c, 400, "oidc.state-invalid") as never;
      }
      if (q.for === "connect" || q.for === "reauth") {
        const me: Me | null = getCookie(c, SESSION_COOKIE) ? await id.resolveMe(c.req.raw).catch(() => null) : null;
        if (!me) return errorPage(c, 401, "auth.sign-in-required") as never;
        const g = grants.get(q.grant ?? "");
        grants.delete(q.grant ?? "");
        if (!g || g.until <= now() || g.purpose !== q.for || g.personId !== me.person.id || g.deviceId !== me.deviceId)
          return errorPage(c, 400, "oidc.state-invalid") as never;
        Object.assign(tx, { personId: me.person.id, deviceId: me.deviceId, next: g.next });
      }
      // reauth: a forced fresh login (OpenID Connect Core §3.1.2.1); the connect after it may pick another account.
      return authorize(c, conf, tx, q.for === "reauth" ? { prompt: "login", max_age: "0" } : {});
    });

    app.openapi(contract.oidcCallback, async (c) => {
      const stop = throttled(c);
      if (stop) return stop as never;
      const ip = id.clientAddress(c.req.raw);
      const params = new URL(c.req.url).searchParams;
      const state = params.get("state") ?? "";
      const tx = txs.get(state);
      txs.delete(state);
      const cookie = getCookie(c, OIDC_COOKIE) ?? "";
      deleteCookie(c, OIDC_COOKIE, { path: "/" });
      try {
        const conf = cfg();
        if (!oidcOn(conf)) await refuse("off", "system", ip);
        if (!tx || tx.until <= now() || !timingSafeEqual(sha(cookie), tx.browser))
          return await refuse("state-invalid", "system", ip);
        if (params.has("error")) return await refuse("provider-error", "system", ip);
        const claims = await redeem(conf, tx, params).catch((err) =>
          err instanceof Refusal ? refuse("provider-error", "system", ip) : Promise.reject(err),
        );
        // connect and reauth act for the session that asked: still signed in in this browser (not revoked or
        // switched to someone else while the provider's page was open), else nothing changes.
        if (tx.purpose === "connect" || tx.purpose === "reauth") {
          const me = getCookie(c, SESSION_COOKIE) ? await id.resolveMe(c.req.raw).catch(() => null) : null;
          if (!me || !tx.personId || me.person.id !== tx.personId || me.deviceId !== tx.deviceId)
            return await refuse("state-invalid", tx.personId ?? "system", ip);
        }
        if (tx.purpose === "connect" && tx.personId) {
          await connect(tx.personId, claims, ip);
          return c.redirect("/settings/security", 303);
        }
        if (tx.purpose === "reauth") {
          if (!(await proven(tx, claims))) return await refuse("reauth-failed", tx.personId ?? "system", ip);
          const personId = tx.personId as string;
          if (tx.next === "unlink") {
            const ok = await disconnect(personId, (await access.get(personId)).role).then(
              () => true,
              (err) =>
                err instanceof Problem && err.def.code === identityErrors.lastWayIn.code ? false : Promise.reject(err),
            );
            return c.redirect(ok ? "/settings/security" : "/settings/security?error=auth.last-way-in", 303);
          }
          // Proven: on to the new identity, whose own round trip proves nothing (prompt=login: another account).
          return await authorize(c, conf, Object.assign(newTx("connect"), { personId, deviceId: tx.deviceId }), {
            prompt: "login",
          });
        }
        const personId = await resolve(claims, conf, ip);
        if ((await access.get(personId)).disabled) await refuse("disabled", personId, ip);
        await syncRole(personId, claims, conf);
        await db.db
          .update(identity)
          .set({ lastUsedAt: new Date(now()) })
          .where(and(eq(identity.personId, personId), eq(identity.kind, "oidc")));
        if (tx.purpose === "link") {
          if (!tx.linkSid || !deps.linkSignIn?.(tx.linkSid, personId)) await refuse("state-invalid", personId, ip);
          return c.redirect("/link/confirm", 303);
        }
        if (tx.redirectUri && tx.codeChallenge) {
          const to = new URL(tx.redirectUri);
          to.searchParams.set("code", id.issueCode(personId, tx.codeChallenge, "oidc"));
          if (tx.appState) to.searchParams.set("state", tx.appState);
          return c.redirect(to.toString(), 302);
        }
        signedIn(c, id, BROWSER, await id.signIn(personId, BROWSER, ip, "oidc"));
        return c.redirect("/", 303);
      } catch (err) {
        if (!(err instanceof Refusal)) throw err;
        return c.redirect(refusedTo(tx, `oidc.${err.reason}`), tx?.redirectUri ? 302 : 303);
      }
    });

    app.openapi(contract.connectMyOidc, async (c) => {
      const me = await id.requireMe(c.req.raw);
      requireGrownUp(me);
      requireUnlocked(me);
      if (!on()) throw new Problem(identityErrors.oidcOff);
      await id.stepUp(me, c.req.valid("json"), true);
      return c.json({ path: grant(me, "connect") }, 200);
    });

    app.openapi(contract.reauthMyOidc, async (c) => {
      const me = await id.requireMe(c.req.raw);
      requireGrownUp(me);
      requireUnlocked(me);
      if (!on()) throw new Problem(identityErrors.oidcOff);
      return c.json({ path: grant(me, "reauth", c.req.valid("json").next) }, 200);
    });

    app.openapi(contract.disconnectMyOidc, async (c) => {
      const me = await id.requireMe(c.req.raw);
      requireGrownUp(me);
      requireUnlocked(me);
      await id.stepUp(me, c.req.valid("json"), true);
      await disconnect(me.person.id, me.role);
      return c.body(null, 204);
    });

    app.openapi(contract.dismissMyOidcNotice, async (c) => {
      const me = await id.requireMe(c.req.raw);
      await db.db
        .update(identity)
        .set({ notice: false })
        .where(and(eq(identity.personId, me.person.id), eq(identity.kind, "oidc")));
      return c.body(null, 204);
    });

    app.openapi(contract.testOidc, async (c) => {
      const me = await id.requireMe(c.req.raw);
      access.requireCan(me, "admin");
      return c.json(await test(new URL(c.req.url).origin), 200);
    });
  }

  /**
   * Unlinks your own OIDC identity; refused when it is your last way in (auth spec §17 "Data"): a proxy e-mail counts
   * only while proxy SSO is on, a password only when the mode lets you use it.
   */
  async function disconnect(personId: string, role: Me["role"]) {
    const ways = await db.db.select({ kind: identity.kind }).from(identity).where(eq(identity.personId, personId));
    const other = ways.some(
      (w) => (w.kind === "proxy" && id.proxy.on()) || (w.kind === "password" && id.passwordAllowed(role)),
    );
    if (!other) throw new Problem(identityErrors.lastWayIn);
    await db.db.transaction(async (tx) => {
      await tx.delete(identity).where(and(eq(identity.personId, personId), eq(identity.kind, "oidc")));
      await audit.record(tx, { kind: oidcActivities.unlinked, actor: personId, subject: personId });
    });
  }

  /** testOidc: discovery with the saved settings, uncached; never throws for a provider problem. */
  async function test(origin: string): Promise<z.infer<typeof contract.OidcTest>> {
    const conf = cfg();
    const callback = callbackUrl(conf.publicUrl || origin);
    if (!conf.issuer || !conf.clientId)
      return { ok: false, issuer: null, error: "oidc.off" as const, callbackUrl: callback };
    try {
      const as = await server(conf, true);
      return {
        ok: !!conf.publicUrl,
        issuer: as.issuer,
        error: conf.publicUrl ? null : ("oidc.off" as const),
        callbackUrl: callback,
      };
    } catch (err) {
      if (!(err instanceof Refusal)) throw err;
      return { ok: false, issuer: null, error: `oidc.${err.reason}` as "oidc.issuer-mismatch", callbackUrl: callback };
    }
  }

  const mailed = () => mailing.then(() => {});
  return { on, mount, test, disconnect, resolve, mailed, name: () => cfg().name };
}

export type Oidc = ReturnType<typeof createOidc>;
