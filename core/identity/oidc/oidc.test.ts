// OIDC (auth spec §17) against tools/fake-oidc and a real Postgres schema, with an injected clock. Every match rule
// and every refusal, never a match by name; state replay and another browser's cookie; the native code exchange;
// admin groups (never the last admin); blocked password mode with OIDC on.
import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { type Access, type AccessRow, accessErrors } from "@catodi/access";
import type { ActivityEntry, Audit } from "@catodi/audit";
import { createFakeOidc, FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, type FakeUser } from "@catodi/fake-oidc";
import { createLogger, kernelErrors, Problem, problemResponse } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createEvents, event } from "@catodi/kernel/events";
import { type Mail, type MailMessage, render } from "@catodi/mail";
import type { Settings } from "@catodi/settings";
import { OpenAPIHono } from "@hono/zod-openapi";
import { and, eq } from "drizzle-orm";
import postgres from "postgres";
import { OIDC_ISSUER } from "../defs.ts";
import { createIdentity, type Me } from "../identity.ts";
import { mountIdentityRoutes } from "../routes.ts";
import * as schema from "../schema.ts";
import { notePeer } from "../throttle.ts";
import { fromBase32, hotp, stepAt } from "../totp/totp.ts";
import { createOidc } from "./oidc.ts";

const CATODI = { name: "Catodi", appScheme: "catodi", port: 7787 };

const URL_ = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `w5_2_oidc_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = postgres(URL_, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const db = await openDb(URL_, { ...schema, event }, { searchPath: name, max: 4 });
let clock = Date.parse("2026-11-24T10:00:00Z");
const now = () => clock;
const log = createLogger("error", () => {});
const events = createEvents({ db, log, now });
await events.start({ timers: false });

// --- Fakes ---

const defaults: AccessRow = {
  role: "viewer",
  flags: { request: true, autoApprove: false, download: true, manageCollections: false },
  libraries: null,
  disabled: false,
};
const grants = new Map<string, AccessRow>();
const enabledAdmins = () => [...grants].filter(([, a]) => a.role === "admin" && !a.disabled);
const access: Access = {
  get: async (id) => grants.get(id) ?? defaults,
  can: (me, action) => (action === "admin" ? me.role === "admin" : true),
  requireCan(me, action) {
    if (!this.can(me, action)) throw new Problem(accessErrors.forbidden);
  },
  allowedScopes: () => [],
  set: async (_tx, id, change) => {
    const admins = enabledAdmins();
    if (grants.get(id)?.role === "admin" && change.role !== "admin" && admins.length <= 1)
      throw new Problem(accessErrors.lastAdmin);
    grants.set(id, change);
    return change;
  },
  forget: async (_tx, id) => void grants.delete(id),
  admins: async () => enabledAdmins().map(([id]) => id),
  useIdentity: () => {},
};
const fake = await createFakeOidc({ now });
const values: Record<string, unknown> = {};
const base: Record<string, unknown> = {
  "auth.passwordMode": "everyone",
  "auth.proxyTrusted": [],
  "auth.proxyHeader": "X-Auth-Request-Email",
  "server.publicUrl": "http://catodi.test",
  "server.name": "Home",
  "auth.oidcIssuer": fake.issuer,
  "auth.oidcClientId": FAKE_CLIENT_ID,
  "auth.oidcClientSecret": FAKE_CLIENT_SECRET,
  "auth.oidcName": "Authentik",
  "auth.oidcAllowedGroups": [],
  "auth.oidcAdminGroups": [],
};
const settings = {
  get: (key: string) => (key in values ? values[key] : base[key]),
  secret: (key: string) => ((key in values ? values[key] : base[key]) as string) || undefined,
} as unknown as Settings;
const recorded: ActivityEntry[] = [];
const audit: Audit = {
  record: async (_tx, entry) => {
    entry.kind.params.parse(entry.params ?? {});
    recorded.push(entry);
  },
  list: async () => ({ items: [], nextCursor: null }),
  prune: async () => 0,
  admin: async () => "system",
  adminWith: () => {},
  namesWith: () => {},
};

const id = await createIdentity({
  db,
  events,
  settings,
  access,
  audit,
  mail: { configured: () => false, send: async () => {} },
  log,
  product: CATODI,
  proxySecretEnv: "p".repeat(40),
  now,
});
// The mail sink: records what would go out; `mailBox.on` is mail.host set, `mailBox.fails` an SMTP refusal.
const mailBox = { on: false, fails: false, sent: [] as MailMessage[] };
const mail: Mail = {
  configured: () => mailBox.on,
  send: async (m) => {
    if (mailBox.fails) throw new Error("550 refused");
    mailBox.sent.push(m);
  },
};
const linkSessions = new Map<string, string | undefined>();
const oidc = createOidc({
  id,
  access,
  settings,
  mail,
  log,
  fetch: (url, init) => fake.fetch(url, init),
  linkSignIn: (sid, personId) => {
    if (!linkSessions.has(sid)) return false;
    linkSessions.set(sid, personId);
    return true;
  },
});
const app = new OpenAPIHono({
  defaultHook: (r) => {
    if (!r.success) throw new Problem(kernelErrors.invalidInput);
  },
});
app.onError((err) => problemResponse(err, log));
mountIdentityRoutes(app, id, (me) => access.requireCan(me, "admin"));
oidc.mount(app);

afterAll(async () => {
  await events.stop();
  await db.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
});

let ipSeq = 0;
beforeEach(() => {
  for (const k of Object.keys(values)) delete values[k];
  Object.assign(mailBox, { on: false, fails: false, sent: [] });
  fake.knobs = {};
  recorded.length = 0;
  fake.authorizes.length = 0;
  clock += 20 * 60_000;
  ipSeq++;
});

// --- Helpers ---

async function call(path: string, o: { cookie?: string; method?: string; body?: unknown; origin?: string } = {}) {
  const req = new Request(`http://catodi.test${path}`, {
    method: o.method ?? "GET",
    headers: {
      ...(o.cookie ? { cookie: o.cookie } : {}),
      ...(o.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(o.origin ? { origin: o.origin } : {}),
    },
    ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
  });
  notePeer(req, `203.0.113.${ipSeq % 250}`);
  return app.fetch(req);
}
const cookieOf = (res: Response, cookie: string) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0] ?? "")
    .find((c) => c.startsWith(`${cookie}=`) && c.length > cookie.length + 1);
const loc = (res: Response) => res.headers.get("location") ?? "";

/** The browser's round trip: start, the provider, the callback. Returns every step. */
async function flow(user: FakeUser, o: { query?: string; cookie?: string; swapCookie?: string } = {}) {
  fake.user = user;
  const start = await call(`/api/v1/auth/oidc/start${o.query ?? ""}`, { cookie: o.cookie });
  if (start.status !== 302) return { start, callback: start, url: "" };
  const browser = cookieOf(start, "catodi_oidc") ?? "";
  const provider = await fake.fetch(loc(start));
  const back = new URL(loc(provider));
  const url = `${back.pathname}${back.search}`;
  const jar = [o.swapCookie ?? browser, o.cookie].filter(Boolean).join("; ");
  const callback = await call(url, { cookie: jar });
  return { start, callback, url, jar, authorize: new URL(loc(start)) };
}
let n = 0;
const user = (extra: Partial<FakeUser> = {}): FakeUser => ({
  sub: `sub-${++n}`,
  email: `p${n}@example.org`,
  email_verified: true,
  name: `Person ${n}`,
  ...extra,
});
async function person(
  role: AccessRow["role"] = "viewer",
  o: { oidcEmail?: string; password?: string; email?: string; language?: string } = {},
) {
  const pname = `Someone ${++n}`;
  const pid = await db.db.transaction(async (tx) => {
    const pid = await id.createPerson(tx, { name: pname, language: o.language ?? "en", email: o.email });
    if (o.password) await id.setPassword(tx, pid, o.password);
    if (o.oidcEmail) await id.setOidcEmail(tx, pid, o.oidcEmail);
    return pid;
  });
  grants.set(pid, { ...defaults, role });
  return { id: pid, name: pname };
}
const meOf = async (res: Response) => {
  const s = cookieOf(res, "catodi_session");
  if (!s) return null;
  const me = await call("/api/v1/me", { cookie: s });
  return me.status === 200 ? ((await me.json()) as { person: { id: string; name: string; language: string } }) : null;
};
const refusals = () => recorded.filter((r) => r.kind.kind === "oidc.refused").map((r) => r.params?.reason);
const oidcRow = async (pid: string) =>
  (
    await db.db
      .select()
      .from(schema.identity)
      .where(and(eq(schema.identity.personId, pid), eq(schema.identity.kind, "oidc")))
  )[0];

// --- The start ---

test("start: state, nonce, S256 PKCE and scopes to the provider; the cookie is HttpOnly and 10 minutes", async () => {
  values["auth.oidcAllowedGroups"] = ["family"];
  const res = await call("/api/v1/auth/oidc/start");
  expect(res.status).toBe(302);
  const to = new URL(loc(res));
  expect(`${to.origin}${to.pathname}`).toBe(`${fake.issuer}/authorize`);
  const q = Object.fromEntries(to.searchParams);
  expect(q).toMatchObject({
    response_type: "code",
    client_id: FAKE_CLIENT_ID,
    redirect_uri: "http://catodi.test/api/v1/auth/oidc/callback",
    scope: "openid email profile groups",
    code_challenge_method: "S256",
  });
  expect(q.state?.length).toBeGreaterThanOrEqual(43);
  expect(q.nonce?.length).toBeGreaterThanOrEqual(43);
  expect(q.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(q.prompt).toBeUndefined();
  const set = res.headers.getSetCookie().join("\n");
  expect(set).toMatch(/catodi_oidc=[^;]+;.*Max-Age=600/);
  expect(set).toContain("HttpOnly");
  expect(set).toContain("SameSite=Lax");
});

test("start without groups settings asks for no groups scope", async () => {
  const res = await call("/api/v1/auth/oidc/start");
  expect(new URL(loc(res)).searchParams.get("scope")).toBe("openid email profile");
});

test("start: OIDC off, no public URL, a bad redirectUri or discovery down: a translated page, never a redirect", async () => {
  const page = async (res: Response, status: number, text: string) => {
    expect(res.status).toBe(status);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await res.text()).toContain(text);
  };
  values["auth.oidcIssuer"] = "";
  await page(await call("/api/v1/auth/oidc/start"), 404, "not set up");
  values["auth.oidcIssuer"] = fake.issuer;
  values["server.publicUrl"] = "";
  await page(await call("/api/v1/auth/oidc/start"), 404, "not set up");
  delete values["server.publicUrl"];
  const q = `?redirectUri=${encodeURIComponent("https://evil.example/cb")}&codeChallenge=${"a".repeat(43)}`;
  await page(await call(`/api/v1/auth/oidc/start${q}`), 400, "may not receive");
  values["auth.oidcIssuer"] = `${fake.issuer}/down`;
  await page(await call("/api/v1/auth/oidc/start"), 502, "did not answer");
  // German browser: the reason in German.
  values["auth.oidcIssuer"] = "";
  const req = new Request("http://catodi.test/api/v1/auth/oidc/start", { headers: { "accept-language": "de-CH" } });
  notePeer(req, "203.0.113.200");
  expect(await (await app.fetch(req)).text()).toContain("Anmeldung");
});

test("discovery naming another issuer is refused (issuer-mismatch)", async () => {
  fake.knobs = { discoveryIssuer: "http://127.0.0.1:9400/other" };
  // The cache from earlier tests holds the right metadata; testOidc reads uncached.
  expect((await oidc.test("http://catodi.test")).error).toBe("oidc.issuer-mismatch");
  fake.knobs = {};
  expect(await oidc.test("http://catodi.test")).toEqual({
    ok: true,
    issuer: fake.issuer,
    error: null,
    callbackUrl: "http://catodi.test/api/v1/auth/oidc/callback",
  });
  values["auth.oidcClientId"] = "";
  expect((await oidc.test("http://catodi.test")).error).toBe("oidc.off");
});

// --- Who it is ---

test("rule: linked (issuer, subject) signs in; the session answers like any other (rule 1)", async () => {
  const p = await person();
  const u = user();
  await db.db
    .insert(schema.identity)
    .values({ personId: p.id, kind: "oidc", issuer: fake.issuer, subject: u.sub, createdAt: new Date(clock) });
  const { callback } = await flow({ ...u, email: "someone-else@example.org", name: p.name });
  expect(callback.status).toBe(303);
  expect(loc(callback)).toBe("/");
  expect((await meOf(callback))?.person.id).toBe(p.id);
  expect(recorded.find((r) => r.kind.kind === "auth.signed-in")?.params).toEqual({ via: "oidc" });
  expect((await oidcRow(p.id))?.lastUsedAt?.getTime()).toBe(clock);
});

test("rule: an admin-linked verified e-mail links the subject once; later only the subject counts", async () => {
  const p = await person("viewer", { oidcEmail: "Mia@Example.org" });
  const u = user({ email: "mia@example.org" });
  const first = await flow(u);
  expect((await meOf(first.callback))?.person.id).toBe(p.id);
  const row = await oidcRow(p.id);
  expect(row).toMatchObject({ issuer: fake.issuer, subject: u.sub, email: "mia@example.org" });
  expect(recorded.find((r) => r.kind.kind === "oidc.linked")?.params).toEqual({ how: "email" });
  expect((await id.user(p.id)).oidc).toEqual({ email: null, linked: true });
  // Another subject with the same e-mail no longer matches (the waiting row is used up).
  const other = await flow(user({ email: "mia@example.org" }));
  expect(loc(other.callback)).toBe("/sign-in?error=oidc.no-account");
});

test("rule: an unverified or missing email_verified never matches the linked e-mail", async () => {
  const p = await person("viewer", { oidcEmail: "leo@example.org" });
  for (const u of [user({ email: "leo@example.org", email_verified: false }), user({ email: "leo@example.org" })]) {
    if (u.email_verified !== false) delete u.email_verified;
    const { callback } = await flow(u);
    expect(loc(callback)).toBe("/sign-in?error=oidc.no-account");
  }
  expect((await id.user(p.id)).oidc).toEqual({ email: "leo@example.org", linked: false });
  expect(refusals()).toEqual(["no-account", "no-account"]);
});

test("never by name: a provider name equal to a person's name gets no account", async () => {
  const p = await person();
  const { callback } = await flow(user({ name: p.name, preferred_username: p.name }));
  expect(loc(callback)).toBe("/sign-in?error=oidc.no-account");
  expect(cookieOf(callback, "catodi_session")).toBeUndefined();
});

test("rule: allowed groups gate everyone, linked people included; members without an account are made", async () => {
  values["auth.oidcAllowedGroups"] = ["family", "friends"];
  const linked = await person("viewer", { oidcEmail: "out@example.org" });
  const out = await flow(user({ email: "out@example.org", groups: ["neighbours"] }));
  expect(loc(out.callback)).toBe("/sign-in?error=oidc.not-allowed");
  expect((await oidcRow(linked.id))?.subject).toBe("");
  // A member is auto-created: a viewer with default flags and every library, named from `name`, language from locale.
  const made = await flow(user({ name: "Zoë", locale: "it-CH", groups: ["friends"] }));
  const me = await meOf(made.callback);
  expect(me?.person).toMatchObject({ name: "Zoë", language: "it" });
  expect(grants.get(me?.person.id ?? "")).toMatchObject({ role: "viewer", libraries: null, disabled: false });
  expect(recorded.some((r) => r.kind.kind === "oidc.created")).toBe(true);
});

test("auto-create: a taken name gets ' 2', never a match; preferred_username, then the e-mail's local part", async () => {
  values["auth.oidcAllowedGroups"] = ["family"];
  const taken = await person();
  const a = await meOf((await flow(user({ name: taken.name, groups: ["family"] }))).callback);
  expect(a?.person.name).toBe(`${taken.name} 2`);
  expect(a?.person.id).not.toBe(taken.id);
  const b = await meOf(
    (await flow(user({ name: undefined, preferred_username: "kiki", groups: ["family"] }))).callback,
  );
  expect(b?.person.name).toBe("kiki");
  const c = await meOf((await flow(user({ name: " ‮ ", email: "lu.na@example.org", groups: ["family"] }))).callback);
  expect(c?.person).toMatchObject({ name: "lu.na", language: "en" });
});

test("groups from userinfo when the ID token has none", async () => {
  values["auth.oidcAllowedGroups"] = ["family"];
  fake.knobs = { groupsInUserinfo: true };
  const me = await meOf((await flow(user({ groups: ["family"] }))).callback);
  expect(me).not.toBeNull();
  expect(fake.calls.at(-1)).toBe("GET /userinfo");
});

test("a disabled person is refused (oidc.disabled)", async () => {
  const p = await person("viewer", { oidcEmail: "off@example.org" });
  grants.set(p.id, { ...defaults, disabled: true });
  const { callback } = await flow(user({ email: "off@example.org" }));
  expect(loc(callback)).toBe("/sign-in?error=oidc.disabled");
  expect(refusals()).toEqual(["disabled"]);
});

// --- The ID token and the transaction ---

test("ID token checks: wrong iss, aud, nonce, azp, HS256, none, expired, unlisted key, iss on the callback", async () => {
  const p = await person("viewer", { oidcEmail: "tok@example.org" });
  const u = user({ email: "tok@example.org" });
  for (const knobs of [
    { iss: "http://127.0.0.1:9400/evil" },
    { aud: "someone-else" },
    { aud: [FAKE_CLIENT_ID, "other"] },
    { nonce: "replayed-nonce" },
    { alg: "HS256" as const },
    { alg: "none" as const },
    { expired: true },
    { unlistedKey: true },
    { callbackIss: "http://127.0.0.1:9400/evil" },
    { callbackIss: false as const }, // the provider advertises RFC 9207, so a missing iss is refused
    { deny: true },
  ]) {
    fake.knobs = knobs;
    clock += 61_000; // two calls per round, 20 a minute per address
    const { callback } = await flow(u);
    expect([JSON.stringify(knobs), loc(callback)]).toEqual([
      JSON.stringify(knobs),
      "/sign-in?error=oidc.provider-error",
    ]);
  }
  // Several audiences with azp equal to the client are fine.
  fake.knobs = { aud: [FAKE_CLIENT_ID, "other"], azp: FAKE_CLIENT_ID };
  expect((await meOf((await flow(u)).callback))?.person.id).toBe(p.id);
});

test("a rotated key: the unknown kid refetches the JWKS once", async () => {
  const p = await person("viewer", { oidcEmail: "rot@example.org" });
  const u = user({ email: "rot@example.org" });
  expect((await meOf((await flow(u)).callback))?.person.id).toBe(p.id);
  await fake.rotate();
  const before = fake.calls.filter((c) => c === "GET /jwks").length;
  expect((await meOf((await flow(u)).callback))?.person.id).toBe(p.id);
  expect(fake.calls.filter((c) => c === "GET /jwks").length).toBe(before + 1);
});

test("state replay, another browser's cookie, no cookie and an unknown state are oidc.state-invalid", async () => {
  const p = await person("viewer", { oidcEmail: "st@example.org" });
  const u = user({ email: "st@example.org" });
  const ok = await flow(u);
  expect((await meOf(ok.callback))?.person.id).toBe(p.id);
  const replay = await call(ok.url, { cookie: ok.jar });
  expect(loc(replay)).toBe("/sign-in?error=oidc.state-invalid");
  const other = await flow(u, { swapCookie: "catodi_oidc=another-browser" });
  expect(loc(other.callback)).toBe("/sign-in?error=oidc.state-invalid");
  const none = await flow(u, { swapCookie: "x=y" });
  expect(loc(none.callback)).toBe("/sign-in?error=oidc.state-invalid");
  expect(loc(await call("/api/v1/auth/oidc/callback?state=nope&code=x"))).toBe("/sign-in?error=oidc.state-invalid");
  expect(refusals()).toEqual(["state-invalid", "state-invalid", "state-invalid", "state-invalid"]);
});

test("a transaction lives 10 minutes", async () => {
  await person("viewer", { oidcEmail: "late@example.org" });
  fake.user = user({ email: "late@example.org" });
  const start = await call("/api/v1/auth/oidc/start");
  const back = new URL(loc(await fake.fetch(loc(start))));
  clock += 10 * 60_000 + 1;
  const cb = await call(`${back.pathname}${back.search}`, { cookie: cookieOf(start, "catodi_oidc") });
  expect(loc(cb)).toBe("/sign-in?error=oidc.state-invalid");
});

// --- Purposes ---

test("native: 302 back to the app with a one-time code; the exchange needs the verifier", async () => {
  const p = await person("viewer", { oidcEmail: "app@example.org" });
  const verifier = "n".repeat(43);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = `?redirectUri=${encodeURIComponent("catodi://auth")}&codeChallenge=${challenge}&state=app-state`;
  const { callback } = await flow(user({ email: "app@example.org" }), { query: q });
  expect(callback.status).toBe(302);
  const back = new URL(loc(callback));
  expect(`${back.protocol}//${back.host}`).toBe("catodi://auth");
  expect(back.searchParams.get("state")).toBe("app-state");
  const code = back.searchParams.get("code") ?? "";
  const device = { name: "Phone", platform: "ios", appVersion: "1" };
  const bad = await call("/api/v1/auth/code", { method: "POST", body: { code, codeVerifier: "w".repeat(43), device } });
  expect(bad.status).toBe(400);
  // The code went with the failed try (single use): start again and use the right verifier.
  const again = await flow(user({ email: "x" }), { query: q });
  expect(new URL(loc(again.callback)).searchParams.get("error")).toBe("oidc.no-account");
  const ok = await flow({ sub: (await oidcRow(p.id))?.subject ?? "" }, { query: q });
  const code2 = new URL(loc(ok.callback)).searchParams.get("code") ?? "";
  const res = await call("/api/v1/auth/code", {
    method: "POST",
    body: { code: code2, codeVerifier: verifier, device },
  });
  expect(res.status).toBe(200);
  expect(((await res.json()) as { me: { person: { id: string } } }).me.person.id).toBe(p.id);
});

test("native: Catodi refuses Music's app link (and look-alikes) with a page, never a redirect", async () => {
  const challenge = createHash("sha256").update("m".repeat(43)).digest("base64url");
  for (const redirect of ["catodi-music://auth", "catodi://auth.evil", "catodi://auth/x", "CATODI://auth"]) {
    const res = await call(
      `/api/v1/auth/oidc/start?redirectUri=${encodeURIComponent(redirect)}&codeChallenge=${challenge}`,
    );
    expect([redirect, res.status]).toEqual([redirect, 400]);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.text()).toContain("· Catodi</title>");
  }
});

test("link: the /link page's session is signed in and goes on to confirm; a gone session is refused", async () => {
  const p = await person("viewer", { oidcEmail: "tv@example.org" });
  linkSessions.set("link-1", undefined);
  const { callback } = await flow(user({ email: "tv@example.org" }), {
    query: "?for=link",
    cookie: "catodi_link=link-1",
  });
  expect(loc(callback)).toBe("/link/confirm");
  expect(linkSessions.get("link-1")).toBe(p.id);
  const gone = await flow(user({ email: "x@example.org" }), { query: "?for=link", cookie: "catodi_link=gone" });
  expect(loc(gone.callback)).toBe("/link?error=oidc.no-account");
  const noCookie = await call("/api/v1/auth/oidc/start?for=link");
  expect(noCookie.status).toBe(400);
});

// --- Connect (Settings → Security) and its step-up (auth spec §17 "Step-up for links") ---

const ORIGIN = "http://catodi.test";
const post = (path: string, cookie: string, body: unknown = {}, method = "POST") =>
  call(path, { method, cookie, body, origin: ORIGIN });
const DEVICE = { name: "B", platform: "web", appVersion: "1" };
async function pwSession(p: { name: string }, password = "correct horse") {
  const res = await call("/api/v1/auth/password", { method: "POST", body: { name: p.name, password, device: DEVICE } });
  return cookieOf(res, "catodi_session") ?? "";
}
/** A session of an OIDC-only person (signed in through the admin-linked e-mail, so linked as `u`). */
async function oidcOnly(u = user()) {
  const p = await person("viewer", { oidcEmail: u.email });
  const cookie = cookieOf((await flow(u)).callback, "catodi_session") ?? "";
  return { ...p, u, cookie };
}
/** The browser from a start path: through the provider once per user, following each 302 to it. */
async function browse(path: string, cookie: string, ...users: FakeUser[]) {
  let res = await call(path, { cookie });
  for (const u of users) {
    if (res.status !== 302 || !loc(res).startsWith(fake.issuer)) break;
    fake.user = u;
    const browser = cookieOf(res, "catodi_oidc") ?? "";
    const back = new URL(loc(await fake.fetch(loc(res))));
    res = await call(`${back.pathname}${back.search}`, { cookie: [browser, cookie].join("; ") });
  }
  return res;
}
/** POST connect (with a proof), then the browser through the provider as `u`. */
async function connectAs(cookie: string, u: FakeUser, proof: Record<string, string> = {}) {
  const res = await post("/api/v1/me/oidc/connect", cookie, proof);
  if (res.status !== 200) return { res, need: ((await res.json()) as { params?: { need?: string } }).params?.need };
  return { res, back: await browse(((await res.json()) as { path: string }).path, cookie, u) };
}
const meOidc = async (cookie: string) =>
  (
    (await (await call("/api/v1/me", { cookie })).json()) as {
      oidc?: { linked: boolean; email: string | null; notice: boolean };
    }
  ).oidc;
const stale = () => {
  clock += 11 * 60_000;
};

test("connect on a fresh session: no prompt; the link, its e-mail in Me, the notice until dismissed", async () => {
  const p = await person("viewer", { password: "correct horse" });
  const s = await pwSession(p);
  expect(await meOidc(s)).toEqual({ linked: false, email: null, notice: false });
  const u = user({ email: "Mine@Example.org" });
  const { back } = await connectAs(s, u);
  expect(loc(back as Response)).toBe("/settings/security");
  expect(await oidcRow(p.id)).toMatchObject({ issuer: fake.issuer, subject: u.sub, email: "mine@example.org" });
  // Settings → Security shows the account by e-mail, and every app shows the notice until it is dismissed.
  expect(await meOidc(s)).toEqual({ linked: true, email: "mine@example.org", notice: true });
  expect(recorded.find((r) => r.kind.kind === "oidc.linked")?.params).toEqual({ how: "connect" });
  expect((await post("/api/v1/me/oidc/notice", s, undefined, "DELETE")).status).toBe(204);
  expect(await meOidc(s)).toEqual({ linked: true, email: "mine@example.org", notice: false });
  // A subject of someone else is oidc.taken, and nothing is noticed.
  const q = await person("viewer", { password: "correct horse" });
  const taken = await connectAs(await pwSession(q), u);
  expect(loc(taken.back as Response)).toBe("/settings/security?error=oidc.taken");
  expect(await oidcRow(q.id)).toBeUndefined();
});

test("ADMIN-25: a locked person or a kids profile neither connects, re-authenticates nor unlinks", async () => {
  const p = await person("viewer", { password: "correct horse" });
  const s = await pwSession(p);
  const tries = [
    ["/api/v1/me/oidc/connect", "POST", {}],
    ["/api/v1/me/oidc/reauth", "POST", { next: "connect" }],
    ["/api/v1/me/oidc", "DELETE", {}],
  ] as const;
  const codes = async () => {
    const out = [];
    for (const [path, method, body] of tries) {
      const res = await post(path, s, body, method);
      out.push([res.status, ((await res.json()) as { code: string }).code]);
    }
    return out;
  };
  const real = (await (await call("/api/v1/me", { cookie: s })).json()) as Me;
  const me = spyOn(id, "requireMe").mockResolvedValue({
    ...real,
    profile: { id: "pr_x", name: "Kid", kidsMaxAge: 7 },
  } as unknown as Me);
  try {
    expect(await codes()).toEqual(tries.map(() => [403, "access.kids-profile"]));
  } finally {
    me.mockRestore();
  }
  await db.db.update(schema.person).set({ locked: true }).where(eq(schema.person.id, p.id));
  expect(await codes()).toEqual(tries.map(() => [403, "auth.account-locked"]));
});

test("connect needs its one-time grant: no grant, another session's, a replay, a reauth grant, no session", async () => {
  const p = await person("viewer", { password: "correct horse" });
  const s = await pwSession(p);
  const other = await pwSession(p);
  expect((await call("/api/v1/auth/oidc/start?for=connect", { cookie: s })).status).toBe(400);
  expect((await call("/api/v1/auth/oidc/start?for=connect")).status).toBe(401);
  const path = async () => ((await (await post("/api/v1/me/oidc/connect", s)).json()) as { path: string }).path;
  expect((await call(await path(), { cookie: other })).status).toBe(400);
  const once = await path();
  expect((await call(once, { cookie: s })).status).toBe(302);
  expect((await call(once, { cookie: s })).status).toBe(400);
  const late = await path();
  clock += 6 * 60_000;
  expect((await call(late, { cookie: s })).status).toBe(400);
  const r = (await (await post("/api/v1/me/oidc/reauth", s, { next: "connect" })).json()) as { path: string };
  expect((await call(r.path.replace("for=reauth", "for=connect"), { cookie: s })).status).toBe(400);
  // The POST is a cookie write: another page's origin is refused (so no cross-site link can start a connect).
  const csrf = await call("/api/v1/me/oidc/connect", { method: "POST", cookie: s, body: {}, origin: "https://evil" });
  expect(csrf.status).toBe(403);
  expect(await oidcRow(p.id)).toBeUndefined();
});

test("connect and reauth finish only for the session that asked: signed out or another session meanwhile, nothing", async () => {
  /** Start with the grant, through the provider as `u`, `meanwhile`, then the callback with that session cookie. */
  async function across(path: string, cookie: string, u: FakeUser, meanwhile: () => Promise<string>) {
    const start = await call(path, { cookie });
    expect(start.status).toBe(302);
    const cookieAtCallback = await meanwhile();
    fake.user = u;
    const back = new URL(loc(await fake.fetch(loc(start))));
    const jar = [cookieOf(start, "catodi_oidc"), cookieAtCallback].filter(Boolean).join("; ");
    return call(`${back.pathname}${back.search}`, { cookie: jar });
  }
  const p = await person("viewer", { password: "correct horse" });
  const s = await pwSession(p);
  const grantPath = async (cookie: string) =>
    ((await (await post("/api/v1/me/oidc/connect", cookie)).json()) as { path: string }).path;
  // Signed out while the provider's page was open: no link.
  const signOut = (cookie: string) => async () => {
    expect((await post("/api/v1/auth/sign-out", cookie)).status).toBe(204);
    return cookie;
  };
  const out = await across(await grantPath(s), s, user(), signOut(s));
  expect(loc(out)).toBe("/settings/security?error=oidc.state-invalid");
  // Someone else signed in on that browser meanwhile: no link to either of them.
  const s2 = await pwSession(p);
  const q = await person("viewer", { password: "correct horse" });
  const other = await across(await grantPath(s2), s2, user(), () => pwSession(q));
  expect(loc(other)).toBe("/settings/security?error=oidc.state-invalid");
  expect(await oidcRow(p.id)).toBeUndefined();
  expect(await oidcRow(q.id)).toBeUndefined();
  // reauth too: an OIDC-only person's proven login on a session revoked meanwhile unlinks nothing.
  const o = await oidcOnly();
  stale();
  const { path } = (await (await post("/api/v1/me/oidc/reauth", o.cookie, { next: "unlink" })).json()) as {
    path: string;
  };
  expect(loc(await across(path, o.cookie, o.u, signOut(o.cookie)))).toBe("/settings/security?error=oidc.state-invalid");
  expect((await oidcRow(o.id))?.subject).toBe(o.u.sub);
});

test("connect, stale session, two-step on: the authenticator code", async () => {
  const p = await person("viewer", { password: "correct horse" });
  const s = await pwSession(p);
  const key = fromBase32((await id.totp.start(p.id, p.name)).secret);
  await id.totp.confirm(p.id, hotp(key, stepAt(clock)));
  clock += 31_000;
  stale();
  expect((await connectAs(s, user())).need).toBe("totp");
  const { back } = await connectAs(s, user(), { totpCode: hotp(key, stepAt(clock)) });
  expect(loc(back as Response)).toBe("/settings/security");
});

test("connect, stale session, password and no two-step: the sign-in form over the page; same session, once", async () => {
  const p = await person("viewer", { password: "correct horse" });
  const s = await pwSession(p);
  const devices = async () =>
    ((await (await call("/api/v1/me/devices", { cookie: s })).json()) as { items: { id: string }[] }).items.map(
      (d) => d.id,
    );
  const before = await devices();
  stale();
  expect((await connectAs(s, user())).need).toBe("sign-in");
  // Rule 3: the link route takes no password: a sent one is dropped unread and the answer stays the same.
  expect((await connectAs(s, user(), { password: "correct horse" })).need).toBe("sign-in");
  const again = (body: Record<string, string>, cookie = s, origin = ORIGIN) =>
    call("/api/v1/me/reconfirm", { method: "POST", cookie, body, origin });
  // Wrong, unknown, someone else's right password, and another page's origin: refused, the session still stale.
  const q = await person("viewer", { password: "other horse" });
  for (const body of [
    { name: p.name, password: "wrong horse" },
    { name: "Nobody here", password: "correct horse" },
    { name: q.name, password: "other horse" },
  ])
    expect(((await (await again(body)).json()) as { code: string }).code).toBe("auth.sign-in-failed");
  expect((await again({ name: p.name, password: "correct horse" }, s, "https://evil")).status).toBe(403);
  expect((await call("/api/v1/me/reconfirm", { method: "POST", body: { name: p.name, password: "x" } })).status).toBe(
    401,
  );
  expect((await connectAs(s, user())).need).toBe("sign-in");
  // Right: 204, no new session, no cookie, nobody signed out; this session's next link step passes.
  const ok = await again({ name: p.name, password: "correct horse" });
  expect(ok.status).toBe(204);
  expect(ok.headers.getSetCookie()).toEqual([]);
  expect(await devices()).toEqual(before);
  const u = user();
  const { back } = await connectAs(s, u);
  expect(loc(back as Response)).toBe("/settings/security");
  expect((await oidcRow(p.id))?.subject).toBe(u.sub);
  // Once: the next one asks again. Another session of the same person never inherits it.
  expect((await connectAs(s, user())).need).toBe("sign-in");
  const other = await pwSession(p);
  stale();
  expect((await again({ name: p.name, password: "correct horse" })).status).toBe(204);
  expect((await connectAs(other, user())).need).toBe("sign-in");
  // And it lasts 10 minutes.
  clock += 11 * 60_000;
  expect((await connectAs(s, user())).need).toBe("sign-in");
});

test("the sign-in form over the page takes two-step like the sign-in, and obeys the password mode", async () => {
  const p = await person("viewer", { password: "correct horse" });
  const s = await pwSession(p);
  const key = fromBase32((await id.totp.start(p.id, p.name)).secret);
  await id.totp.confirm(p.id, hotp(key, stepAt(clock)));
  clock += 31_000;
  stale();
  const again = (body: Record<string, string>) =>
    call("/api/v1/me/reconfirm", { method: "POST", cookie: s, body, origin: ORIGIN });
  const code = async (res: Response) => ((await res.json()) as { code: string }).code;
  expect(await code(await again({ name: p.name, password: "correct horse" }))).toBe("auth.totp-required");
  expect(await code(await again({ name: p.name, password: "correct horse", totpCode: "000000" }))).toBe(
    "auth.totp-invalid",
  );
  expect((await again({ name: p.name, password: "correct horse", totpCode: hotp(key, stepAt(clock)) })).status).toBe(
    204,
  );
  const { back } = await connectAs(s, user());
  expect(loc(back as Response)).toBe("/settings/security");
  // Rule 4: in blocked mode the right password is the same refusal as a wrong one.
  const v = await person("viewer", { password: "correct horse" });
  const vs = await pwSession(v);
  values["auth.passwordMode"] = "blocked";
  const blocked = await call("/api/v1/me/reconfirm", {
    method: "POST",
    cookie: vs,
    body: { name: v.name, password: "correct horse" },
    origin: ORIGIN,
  });
  expect([blocked.status, await code(blocked)]).toEqual([401, "auth.sign-in-failed"]);
});

test("connect, stale session, OIDC-only: a forced fresh login through the linked provider, then the new link", async () => {
  const o = await oidcOnly();
  stale();
  // The new identity's round trip is no proof: the connect itself is refused.
  expect((await connectAs(o.cookie, user())).need).toBe("oidc");
  const reauth = await post("/api/v1/me/oidc/reauth", o.cookie, { next: "connect" });
  const { path } = (await reauth.json()) as { path: string };
  const next = user();
  const back = await browse(path, o.cookie, o.u, next);
  expect(loc(back)).toBe("/settings/security");
  const [first, second] = fake.authorizes.slice(-2);
  expect(first?.get("prompt")).toBe("login");
  expect(first?.get("max_age")).toBe("0");
  expect(second?.get("prompt")).toBe("login");
  expect(await oidcRow(o.id)).toMatchObject({ subject: next.sub, email: next.email, notice: true });
});

test("reauth refuses another account, a provider that keeps its old login, and one without auth_time", async () => {
  const cases: [string, () => void, (o: { u: FakeUser }) => FakeUser][] = [
    ["another account", () => {}, () => user()],
    [
      "stale login",
      () => {
        fake.knobs.staleLogin = true;
      },
      (o) => o.u,
    ],
    [
      "no auth_time",
      () => {
        fake.knobs.noAuthTime = true;
      },
      (o) => o.u,
    ],
  ];
  for (const [, knob, who] of cases) {
    fake.knobs = {};
    const o = await oidcOnly();
    stale();
    knob();
    const { path } = (await (await post("/api/v1/me/oidc/reauth", o.cookie, { next: "connect" })).json()) as {
      path: string;
    };
    const back = await browse(path, o.cookie, who(o), user());
    expect(loc(back)).toBe("/settings/security?error=oidc.reauth-failed");
    expect((await oidcRow(o.id))?.subject).toBe(o.u.sub);
  }
  expect(refusals()).toEqual(["reauth-failed", "reauth-failed", "reauth-failed"]);
});

test("password blocked: a password person with OIDC linked confirms through the provider, never the sign-in form", async () => {
  values["auth.passwordMode"] = "blocked";
  const u = user();
  const p = await person("admin", { password: "correct horse", oidcEmail: u.email });
  const s = cookieOf((await flow(u)).callback, "catodi_session") ?? "";
  stale();
  expect((await connectAs(s, user())).need).toBe("oidc");
  grants.delete(p.id);
});

test("proxy-only, and a person with no factor at all: the session is the proof (nothing else to ask)", async () => {
  const p = await person();
  await db.db
    .insert(schema.identity)
    .values({ personId: p.id, kind: "proxy", subject: `${p.id}@example.org`, createdAt: new Date(clock) });
  const s = `catodi_session=${(await id.signIn(p.id, DEVICE as never, "", "proxy")).token}`;
  stale();
  const { back } = await connectAs(s, user());
  expect(loc(back as Response)).toBe("/settings/security");
});

test("auto-link by e-mail only for an admin-linked, verified e-mail (with the notice); never the person's own e-mail", async () => {
  const p = await person();
  await db.db.update(schema.person).set({ email: "own@example.org" }).where(eq(schema.person.id, p.id));
  const none = await flow(user({ email: "own@example.org" }));
  expect(loc(none.callback)).toBe("/sign-in?error=oidc.no-account");
  expect(await oidcRow(p.id)).toBeUndefined();
  const q = await person("viewer", { oidcEmail: "waiting@example.org" });
  await flow(user({ email: "waiting@example.org" }));
  expect(await oidcRow(q.id)).toMatchObject({ email: "waiting@example.org", notice: true });
});

// --- Admin groups, blocked mode, unlink ---

test("admin groups promote and demote at sign-in, but never the last admin", async () => {
  values["auth.oidcAdminGroups"] = ["admins"];
  for (const [pid] of enabledAdmins()) grants.set(pid, { ...defaults });
  const a = await person("viewer", { oidcEmail: "a@example.org" });
  const ua = user({ email: "a@example.org", groups: ["admins"] });
  await flow(ua);
  expect(grants.get(a.id)?.role).toBe("admin");
  expect(recorded.find((r) => r.kind.kind === "oidc.role-changed")?.params).toEqual({ role: "admin" });
  // Out of the group, but the last admin: stays admin, signs in.
  const last = await flow({ ...ua, groups: [] });
  expect((await meOf(last.callback))?.person.id).toBe(a.id);
  expect(grants.get(a.id)?.role).toBe("admin");
  const b = await person("admin");
  await flow({ ...ua, groups: [] });
  expect(grants.get(a.id)?.role).toBe("viewer");
  grants.set(b.id, { ...defaults });
  // A manager outside the group stays a manager.
  const m = await person("manager", { oidcEmail: "m@example.org" });
  await flow(user({ email: "m@example.org" }));
  expect(grants.get(m.id)?.role).toBe("manager");
  values["auth.oidcAdminGroups"] = [];
  await flow({ ...ua, groups: ["admins"] });
  expect(grants.get(a.id)?.role).toBe("viewer");
});

test("blocked mode with OIDC on: everyone in through OIDC, nobody through a password (rule 4)", async () => {
  values["auth.passwordMode"] = "blocked";
  const admin = await person("admin", { password: "correct horse", oidcEmail: "boss@example.org" });
  const pw = await call("/api/v1/auth/password", {
    method: "POST",
    body: { name: admin.name, password: "correct horse", device: { name: "B", platform: "web", appVersion: "1" } },
  });
  expect(pw.status).toBe(401);
  expect((await meOf((await flow(user({ email: "boss@example.org" }))).callback))?.person.id).toBe(admin.id);
  const methods = (await (await call("/api/v1/auth/methods")).json()) as Record<string, unknown>;
  expect(methods).toMatchObject({ password: "blocked", oidc: { name: "Authentik" } });
  grants.delete(admin.id);
});

test("methods: oidc is null when off or without a public URL", async () => {
  values["server.publicUrl"] = "";
  expect(((await (await call("/api/v1/auth/methods")).json()) as { oidc: unknown }).oidc).toBeNull();
});

test("unlink: step-up route refuses the last way in; with a password it unlinks; admins unlink with null", async () => {
  const only = await person("viewer", { oidcEmail: "only@example.org" });
  const res = await flow(user({ email: "only@example.org" }));
  const s = cookieOf(res.callback, "catodi_session") ?? "";
  const del = await call("/api/v1/me/oidc", { method: "DELETE", cookie: s, body: {}, origin: "http://catodi.test" });
  expect(del.status).toBe(409);
  expect(((await del.json()) as { code: string }).code).toBe("auth.last-way-in");
  // A proxy e-mail while proxy SSO is off is no way in either (a household that moved from the proxy to OIDC).
  await db.db
    .insert(schema.identity)
    .values({ personId: only.id, kind: "proxy", subject: "only@example.org", createdAt: new Date() });
  const proxyOff = await call("/api/v1/me/oidc", {
    method: "DELETE",
    cookie: s,
    body: {},
    origin: "http://catodi.test",
  });
  expect(proxyOff.status).toBe(409);
  await db.db
    .delete(schema.identity)
    .where(and(eq(schema.identity.personId, only.id), eq(schema.identity.kind, "proxy")));
  await db.db.transaction((tx) => id.setPassword(tx, only.id, "correct horse"));
  // A password the mode forbids does not count.
  values["auth.passwordMode"] = "admins";
  const again = await call("/api/v1/me/oidc", { method: "DELETE", cookie: s, body: {}, origin: "http://catodi.test" });
  expect(again.status).toBe(409);
  delete values["auth.passwordMode"];
  const ok = await call("/api/v1/me/oidc", { method: "DELETE", cookie: s, body: {}, origin: "http://catodi.test" });
  expect(ok.status).toBe(204);
  expect(await oidcRow(only.id)).toBeUndefined();
  // Admin: link an e-mail, then unlink with null; a second person cannot wait on the same e-mail.
  const other = await person();
  await id.changeUser(other.id, { oidcEmail: "w@example.org" }, "system");
  expect((await id.user(other.id)).oidc).toEqual({ email: "w@example.org", linked: false });
  const third = await person();
  await expect(id.changeUser(third.id, { oidcEmail: "W@example.org" }, "system")).rejects.toThrow();
  await id.changeUser(other.id, { oidcEmail: null }, "system");
  expect((await id.user(other.id)).oidc).toEqual({ email: null, linked: false });
});

test("unlink takes the same step-up: a stale password person confirms on the form over the page; OIDC-only goes through reauth", async () => {
  const p = await person("viewer", { password: "correct horse" });
  const s = await pwSession(p);
  await connectAs(s, user());
  stale();
  const del = (cookie: string, body: unknown = {}) => post("/api/v1/me/oidc", cookie, body, "DELETE");
  const asked = await del(s);
  expect([asked.status, ((await asked.json()) as { params: { need: string } }).params.need]).toEqual([403, "sign-in"]);
  const again = { name: p.name, password: "correct horse" };
  expect((await post("/api/v1/me/reconfirm", s, again)).status).toBe(204);
  expect((await del(s)).status).toBe(204);
  expect(await oidcRow(p.id)).toBeUndefined();
  // OIDC-only: need oidc; the reauth unlinks, but not the last way in.
  const o = await oidcOnly();
  stale();
  expect(((await (await del(o.cookie)).json()) as { params: { need: string } }).params.need).toBe("oidc");
  const go = async () =>
    browse(
      ((await (await post("/api/v1/me/oidc/reauth", o.cookie, { next: "unlink" })).json()) as { path: string }).path,
      o.cookie,
      o.u,
    );
  expect(loc(await go())).toBe("/settings/security?error=auth.last-way-in");
  expect((await oidcRow(o.id))?.subject).toBe(o.u.sub);
  // With proxy sign-in on (CATODI_PROXY_SECRET is set above) and a proxy e-mail, the reauth unlinks.
  values["auth.proxyTrusted"] = ["127.0.0.1/32"];
  await db.db
    .insert(schema.identity)
    .values({ personId: o.id, kind: "proxy", subject: `${o.id}@example.org`, createdAt: new Date(clock) });
  expect(loc(await go())).toBe("/settings/security");
  expect(await oidcRow(o.id)).toBeUndefined();
});

test("the issuer setting: https, or http only for a local address", () => {
  const ok = (v: string) => OIDC_ISSUER.schema.safeParse(v).success;
  expect(ok("")).toBe(true);
  expect(ok("https://auth.example.org/application/o/catodi/")).toBe(true);
  expect(ok("http://127.0.0.1:9000")).toBe(true);
  expect(ok("http://192.168.1.5/realms/home")).toBe(true);
  expect(ok("http://authentik:9000")).toBe(true);
  expect(ok("http://auth.example.org")).toBe(false);
  expect(ok("https://auth.example.org/?x=1")).toBe(false);
  expect(ok("ftp://auth.example.org")).toBe(false);
});

test("start and callback are throttled to 20 a minute per address", async () => {
  let last: Response | undefined;
  for (let i = 0; i < 21; i++) last = await call("/api/v1/auth/oidc/start");
  expect(last?.status).toBe(429);
  expect(last?.headers.get("retry-after")).toBeTruthy();
});

// --- The link mail (auth spec §17 "Mail on every new link", the D6 exception) ---

/** What the person would read: subject, text and HTML as core/mail renders them. */
const rendered = (m: MailMessage) => render(m, "Home");

test("link mail: connect mails the linked person at their own address, with account, time and no link", async () => {
  mailBox.on = true;
  await person("admin", { password: "correct horse", email: "boss@example.org" });
  const p = await person("viewer", { password: "correct horse", email: "anna@example.org" });
  const { back } = await connectAs(await pwSession(p), user({ email: "Anna.G@Example.org" }));
  expect(loc(back as Response)).toBe("/settings/security");
  await oidc.mailed();
  expect(mailBox.sent.map((m) => m.to)).toEqual(["anna@example.org"]);
  expect(mailBox.sent.some((m) => m.to === "boss@example.org")).toBe(false);
  const m = mailBox.sent[0] as MailMessage;
  expect(m.kind).toBe("oidc-linked");
  const r = rendered(m);
  expect(r.subject).toBe("Authentik account linked to your account on Home");
  expect(r.text).toContain("The Authentik account (anna.g@example.org) was linked to your account on Home on ");
  expect(r.text).toContain(new Intl.DateTimeFormat("en", { dateStyle: "long" }).format(new Date(clock)));
  expect(r.text).toContain("If this wasn't you, remove it under Settings → Security and tell your admin.");
  // No action links, buttons or tokens: no URL in the text, no anchor in the HTML.
  expect(r.text).not.toMatch(/https?:|\/\/|token|code=/i);
  expect(r.html).not.toMatch(/<a |href|https?:/i);
});

test("link mail: the admin-linked e-mail's first sign-in mails too, in the person's language; a name stands in for no e-mail", async () => {
  mailBox.on = true;
  const p = await person("viewer", { oidcEmail: "lea@example.org", email: "lea.home@example.org", language: "de" });
  await flow(user({ email: "lea@example.org" }));
  await oidc.mailed();
  expect(mailBox.sent).toHaveLength(1);
  const r = rendered(mailBox.sent[0] as MailMessage);
  expect(mailBox.sent[0]?.to).toBe("lea.home@example.org");
  expect(r.subject).toBe("Ein Authentik-Konto wurde mit deinem Konto auf Home verknüpft");
  expect(r.text).toContain("Das Authentik-Konto (lea@example.org) wurde am ");
  expect(r.text).toContain("Einstellungen → Sicherheit");
  // A later sign-in with the same subject is no new link: no second mail.
  await flow(user({ sub: (await oidcRow(p.id))?.subject, email: "lea@example.org" }));
  await oidc.mailed();
  expect(mailBox.sent).toHaveLength(1);
  // No e-mail claim: the display name, unless it looks like an address or a URL.
  const q = await person("viewer", { password: "correct horse", email: "q@example.org" });
  await connectAs(await pwSession(q), user({ email: undefined, name: "Quinn" }));
  const z = await person("viewer", { password: "correct horse", email: "z@example.org" });
  await connectAs(await pwSession(z), user({ email: undefined, name: "visit evil.example/now" }));
  // Look-alike dots (one dot leader, ideographic and fullwidth stops) and a line break count too.
  const odd = ["evil\u2024example", "evil\u3002example", "evil\uff0eexample", "Quinn\u2028call evil"];
  for (const [i, name] of odd.entries()) {
    const o = await person("viewer", { password: "correct horse", email: `odd${i}@example.org` });
    await connectAs(await pwSession(o), user({ email: undefined, name }));
  }
  await oidc.mailed();
  const [quinn, zed, ...odds] = mailBox.sent.slice(1).map((m) => rendered(m).text);
  expect(quinn).toContain("The Authentik account (Quinn) was linked");
  expect(zed).toContain("The Authentik account was linked");
  expect(zed).not.toContain("evil");
  expect(odds.slice(0, 3).every((t) => t.includes("The Authentik account was linked") && !t.includes("evil"))).toBe(
    true,
  );
  expect(odds[3]).toContain("The Authentik account (Quinn call evil) was linked");
});

test("link mail: nothing without mail set up or without the person's own address; a failed send keeps the link", async () => {
  const off = await person("viewer", { password: "correct horse", email: "off@example.org" });
  await connectAs(await pwSession(off), user());
  const none = await person("viewer", { password: "correct horse" });
  mailBox.on = true;
  await connectAs(await pwSession(none), user());
  await oidc.mailed();
  expect(mailBox.sent).toEqual([]);
  expect((await oidcRow(off.id))?.notice).toBe(true);
  expect((await oidcRow(none.id))?.notice).toBe(true);
  // The mail server refuses: the link stands, the redirect is the usual one, the failure is only logged.
  mailBox.fails = true;
  const p = await person("viewer", { password: "correct horse", email: "fail@example.org" });
  const u = user();
  const { back } = await connectAs(await pwSession(p), u);
  await oidc.mailed();
  expect(loc(back as Response)).toBe("/settings/security");
  expect(await oidcRow(p.id)).toMatchObject({ subject: u.sub, notice: true });
  expect(recorded.filter((r) => r.kind.kind === "oidc.linked")).toHaveLength(3);
});
