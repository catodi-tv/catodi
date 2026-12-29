// Identity against a real Postgres schema with an injected clock; access, settings, audit and mail are fakes that
// keep to their module's handle. Covers the auth spec's eight rules (§2) as far as W1.2 owns them, and §§4, 7, 12.
import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { type Access, type AccessRow, accessErrors } from "@catodi/access";
import type { ActivityEntry, Audit } from "@catodi/audit";
import * as contractAll from "@catodi/contract";
import { identity as contract } from "@catodi/contract";
import { newSecret } from "@catodi/ids";
import { createLogger, kernelErrors, Problem, problemResponse } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createEvents, event } from "@catodi/kernel/events";
import type { Settings } from "@catodi/settings";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { allowedRedirect, createIdentity, IDLE_MS, type Me } from "./identity.ts";
import { identityModule } from "./index.ts";
import { createProxy, plainEmail } from "./proxy.ts";
import { mountIdentityRoutes } from "./routes.ts";
import * as schema from "./schema.ts";
import { notePeer } from "./throttle.ts";

const CATODI = { name: "Catodi", appScheme: "catodi", port: 7787 };

const URL_ = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `w1_2_identity_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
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
const access: Access = {
  get: async (id) => grants.get(id) ?? defaults,
  can: (me, action) =>
    action === "admin"
      ? me.role === "admin" && !me.profile?.kidsMaxAge
      : action === "requests.manage"
        ? me.role !== "viewer"
        : true,
  requireCan(me, action) {
    if (!this.can(me, action)) throw new Problem(accessErrors.forbidden);
  },
  allowedScopes: () => [],
  set: async (_tx, id, change) => {
    grants.set(id, change);
    return change;
  },
  forget: async (_tx, id) => {
    const admins = [...grants].filter(([, a]) => a.role === "admin" && !a.disabled);
    if (admins.length === 1 && admins[0]?.[0] === id) throw new Problem(accessErrors.lastAdmin);
    grants.delete(id);
  },
  admins: async () => [...grants].filter(([, a]) => a.role === "admin").map(([id]) => id),
  useIdentity: () => {},
};
const values: Record<string, unknown> = {};
const settingDefaults: Record<string, unknown> = {
  "auth.passwordMode": "everyone",
  "auth.proxyTrusted": [],
  "auth.proxyHeader": "X-Auth-Request-Email",
  "server.publicUrl": "",
  "server.name": "Home",
};
const settings = {
  get: (key: string) => values[key] ?? settingDefaults[key],
  secret: (key: string) => values[key] as string | undefined,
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

/** CATODI_PROXY_SECRET, the only source of the proxy secret (ADMIN-18). */
const SECRET = "p".repeat(40);
const deps = {
  db,
  events,
  settings,
  access,
  audit,
  mail: { configured: () => false, send: async () => {} },
  log,
  product: CATODI,
  now,
};
const id = await createIdentity({ ...deps, proxySecretEnv: SECRET });
/** The same server without CATODI_PROXY_SECRET: proxy sign-in stays off whatever the settings say. */
const noEnv = await createIdentity({ ...deps, proxySecretEnv: "" });
const app = new OpenAPIHono({
  defaultHook: (r) => {
    if (!r.success) throw new Problem(kernelErrors.invalidInput);
  },
});
app.onError((err) => problemResponse(err, log));
mountIdentityRoutes(app, id, (me) => access.requireCan(me, "admin"));
// The same core as Catodi Music builds it: same database, the music product.
const MUSIC = { name: "Catodi Music", appScheme: "catodi-music", port: 8097 };
const musicId = await createIdentity({
  db,
  events,
  settings,
  access,
  audit,
  mail: { configured: () => false, send: async () => {} },
  log,
  product: MUSIC,
  proxySecretEnv: SECRET,
  now,
});
const musicApp = new OpenAPIHono({
  defaultHook: (r) => {
    if (!r.success) throw new Problem(kernelErrors.invalidInput);
  },
});
musicApp.onError((err) => problemResponse(err, log));
mountIdentityRoutes(musicApp, musicId, (me) => access.requireCan(me, "admin"));
app.get("/api/v1/events", (c) => events.handler(c.req.raw));

afterAll(async () => {
  await events.stop();
  await db.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
});

let ipSeq = 0;
beforeEach(() => {
  for (const k of Object.keys(values)) delete values[k];
  // A fresh address and two minutes later each test, so throttles from earlier tests do not bleed in.
  clock += 2 * 60_000 + 16 * 60_000;
  ipSeq++;
});

type Call = {
  body?: unknown;
  token?: string;
  cookie?: string;
  origin?: string;
  ip?: string;
  headers?: object;
  /** Catodi's routes by default; `musicApp` for Catodi Music's. */
  on?: OpenAPIHono;
};
async function call(method: string, path: string, o: Call = {}) {
  const req = new Request(`http://catodi.local${path}`, {
    method,
    headers: {
      ...(o.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
      ...(o.cookie ? { cookie: `catodi_session=${o.cookie}` } : {}),
      ...(o.origin ? { origin: o.origin } : {}),
      ...o.headers,
    },
    ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
  });
  notePeer(req, o.ip ?? `198.51.100.${ipSeq % 250}`);
  return (o.on ?? app).fetch(req);
}
const json = async (res: Response) => (await res.json()) as Record<string, unknown> & { code?: string };
const tv = { name: "Living room TV", platform: "webos", appVersion: "0.1.0" } as const;
const web = { name: "Browser", platform: "web", appVersion: "0.1.0" } as const;

let n = 0;
/** A person with a password and the given role. */
async function person(role: AccessRow["role"] = "viewer", password = "correct horse") {
  const pname = `Person ${++n}`;
  const pid = await db.db.transaction(async (tx) => {
    const pid = await id.createPerson(tx, { name: pname, language: "en" });
    await id.setPassword(tx, pid, password);
    return pid;
  });
  grants.set(pid, { ...defaults, role });
  return { id: pid, name: pname, password };
}
const signIn = async (p: { name: string; password: string }, device: object = tv, o: Call = {}) =>
  call("POST", "/api/v1/auth/password", { body: { name: p.name, password: p.password, device }, ...o });
async function token(p: { name: string; password: string }) {
  const res = await signIn(p);
  expect(res.status).toBe(200);
  return (await json(res)).token as string;
}

// --- Passwords and sessions ---

test("password sign-in: apps get a bearer token, web only an HttpOnly cookie; both give the same Me", async () => {
  const p = await person();
  const t = await token(p);
  expect(t).toMatch(/^ctk_s_/);
  const res = await signIn(p, web);
  const body = await json(res);
  expect(body.token).toBeUndefined();
  const cookie = res.headers.get("set-cookie") ?? "";
  expect(cookie).toMatch(/catodi_session=ctk_s_[\w-]+; Max-Age=\d+; Path=\/; HttpOnly; SameSite=Lax/);
  const c = cookie.match(/catodi_session=([^;]+)/)?.[1] ?? "";
  const a = (await json(await call("GET", "/api/v1/me", { token: t }))) as Me;
  const b = (await json(await call("GET", "/api/v1/me", { cookie: c }))) as Me;
  expect({ ...a, deviceId: "" }).toEqual({ ...b, deviceId: "" });
  expect(a.person.id).toBe(p.id);
  // Only a hash is stored.
  const rows = await db.db.select().from(schema.session).where(eq(schema.session.personId, p.id));
  expect(rows.map((r) => r.tokenHash)).toContain(createHash("sha256").update(t).digest("hex"));
  expect(JSON.stringify(rows)).not.toContain(t);
});

test("the language header changes a request's texts, never the saved language", async () => {
  const p = await person();
  const t = await token(p);
  const saved = ((await json(await call("GET", "/api/v1/me", { token: t }))) as Me).person.language;
  const asked = (l: string) =>
    new Request("http://catodi.local/", { headers: { authorization: `Bearer ${t}`, "x-catodi-language": l } });
  expect((await id.requireMe(asked("it"))).person.language).toBe("it");
  expect((await id.requireMe(asked("xx"))).person.language).toBe(saved);
  const me = await call("GET", "/api/v1/me", { token: t, headers: { "x-catodi-language": "it" } });
  expect(((await json(me)) as Me).person.language).toBe(saved);
});

test("the session cookie is Secure only when the request came over https", async () => {
  const p = await person();
  const cookie = async (o: Call) => (await signIn(p, web, o)).headers.get("set-cookie") ?? "";
  // Plain LAN http keeps a cookie the browser can send back, even with an https public address elsewhere.
  values["server.publicUrl"] = "https://media.example.org";
  expect(await cookie({})).not.toMatch(/; Secure/);
  // Forwarded https from the trusted proxy, or a header from anyone else.
  values["auth.proxyTrusted"] = [PROXY];
  expect(await cookie({ ip: PROXY, headers: { "x-forwarded-proto": "https" } })).toMatch(/; Secure/);
  expect(await cookie({ headers: { "x-forwarded-proto": "https" } })).not.toMatch(/; Secure/);
});

test("a cookie write needs our own origin; a bearer write does not", async () => {
  const p = await person();
  const res = await signIn(p, web);
  const c = res.headers.get("set-cookie")?.match(/catodi_session=([^;]+)/)?.[1] ?? "";
  const patch = (o: Call) => call("PATCH", "/api/v1/me", { body: { language: "de" }, ...o });
  expect((await json(await patch({ cookie: c }))).code).toBe("auth.origin-refused");
  expect((await json(await patch({ cookie: c, origin: "https://evil.example" }))).code).toBe("auth.origin-refused");
  expect((await patch({ cookie: c, origin: "http://catodi.local" })).status).toBe(200);
  values["server.publicUrl"] = "https://media.example.org";
  expect((await patch({ cookie: c, origin: "https://media.example.org" })).status).toBe(200);
  expect((await patch({ token: await token(p) })).status).toBe(200);
  // Behind a proxy on a new domain (ADMIN-5): the forwarded origin counts only from a trusted proxy's address.
  const fwd = { "x-forwarded-proto": "https", "x-forwarded-host": "new.example.org" };
  const next = "https://new.example.org";
  values["auth.proxyTrusted"] = [];
  expect((await json(await patch({ cookie: c, origin: next, ip: PROXY, headers: fwd }))).code).toBe(
    "auth.origin-refused",
  );
  values["auth.proxyTrusted"] = [PROXY];
  expect((await patch({ cookie: c, origin: next, ip: PROXY, headers: fwd })).status).toBe(200);
  // The same headers from any other address, a mismatched origin, or a host with a path or credentials: refused.
  expect((await json(await patch({ cookie: c, origin: next, headers: fwd }))).code).toBe("auth.origin-refused");
  expect((await json(await patch({ cookie: c, origin: "https://evil.example", ip: PROXY, headers: fwd }))).code).toBe(
    "auth.origin-refused",
  );
  for (const host of ["new.example.org/x", "a@new.example.org", "new.example.org, evil.example"])
    expect(
      (
        await json(
          await patch({
            cookie: c,
            origin: `https://${host}`,
            ip: PROXY,
            headers: { "x-forwarded-proto": "https", "x-forwarded-host": host },
          }),
        )
      ).code,
    ).toBe("auth.origin-refused");
  expect(
    (
      await json(
        await patch({ cookie: c, origin: next, ip: PROXY, headers: { ...fwd, "x-forwarded-proto": "javascript" } }),
      )
    ).code,
  ).toBe("auth.origin-refused");
  values["auth.proxyTrusted"] = [];
  // Reads need no origin.
  expect((await call("GET", "/api/v1/me", { cookie: c })).status).toBe(200);
});

test("a session ends after 180 idle days, not before; lastSeenAt moves at most once a minute", async () => {
  const p = await person();
  const t = await token(p);
  const [s0] = await db.db.select().from(schema.session).where(eq(schema.session.personId, p.id));
  clock += 30_000;
  await call("GET", "/api/v1/me", { token: t });
  const [s1] = await db.db.select().from(schema.session).where(eq(schema.session.personId, p.id));
  expect(s1?.lastSeenAt).toEqual(s0?.lastSeenAt as Date);
  clock += IDLE_MS - 60_000;
  expect((await call("GET", "/api/v1/me", { token: t })).status).toBe(200);
  clock += IDLE_MS + 1;
  const res = await call("GET", "/api/v1/me", { token: t });
  expect(res.status).toBe(401);
  expect((await json(res)).code).toBe("auth.sign-in-required");
  await id.prune();
  expect(await db.db.select().from(schema.session).where(eq(schema.session.personId, p.id))).toEqual([]);
});

test("the daily prune drops expired recovery links and invites that can no longer be used", async () => {
  const p = await person();
  const t = (ms: number) => new Date(clock + ms);
  const inv = (id: string, ms: number, usesLeft = 1, revokedAt: Date | null = null) => ({
    id,
    tokenHash: `h-${id}`,
    role: "viewer" as const,
    flags: {},
    usesLeft,
    createdAt: t(-1),
    expiresAt: t(ms),
    revokedAt,
  });
  await db.db
    .insert(schema.invite)
    .values([inv("iv_open", 60_000), inv("iv_old", -1), inv("iv_used", 60_000, 0), inv("iv_rev", 60_000, 1, t(-1))]);
  await db.db.insert(schema.recoveryToken).values([
    { tokenHash: "r-open", personId: p.id, madeBy: "mail", createdAt: t(-1), expiresAt: t(60_000) },
    { tokenHash: "r-old", personId: p.id, madeBy: "mail", createdAt: t(-2), expiresAt: t(-1) },
  ]);
  await id.prune();
  const ivs = (await db.db.select().from(schema.invite)).map((r) => r.id);
  expect(ivs.filter((x) => ["iv_open", "iv_old", "iv_used", "iv_rev"].includes(x))).toEqual(["iv_open"]);
  const rts = await db.db.select().from(schema.recoveryToken).where(eq(schema.recoveryToken.personId, p.id));
  expect(rts.map((r) => r.tokenHash)).toEqual(["r-open"]);
});

test("a disabled person has no Me on any session, read fresh on the next call", async () => {
  const p = await person();
  const t = await token(p);
  grants.set(p.id, { ...defaults, disabled: true });
  expect((await call("GET", "/api/v1/me", { token: t })).status).toBe(401);
  grants.set(p.id, defaults);
  expect((await call("GET", "/api/v1/me", { token: t })).status).toBe(200);
});

test("devices: listed with the current one marked; signing one out, signing out, and a password change", async () => {
  const p = await person();
  const [a, b, c] = [await token(p), await token(p), await token(p)];
  const list = (await json(await call("GET", "/api/v1/me/devices", { token: a }))).items as {
    id: string;
    current: boolean;
    name: string;
  }[];
  expect(list).toHaveLength(3);
  expect(list.filter((d) => d.current)).toHaveLength(1);
  expect(list[0]?.name).toBe("Living room TV");
  const meB = (await json(await call("GET", "/api/v1/me", { token: b }))) as Me;
  expect((await call("DELETE", `/api/v1/me/devices/${meB.deviceId}`, { token: a })).status).toBe(204);
  expect((await call("GET", "/api/v1/me", { token: b })).status).toBe(401);
  expect((await json(await call("DELETE", `/api/v1/me/devices/${meB.deviceId}`, { token: a }))).code).toBe(
    "device.not-found",
  );
  // Someone else's device is not found either.
  const other = await token(await person());
  const meO = (await json(await call("GET", "/api/v1/me", { token: other }))) as Me;
  expect((await call("DELETE", `/api/v1/me/devices/${meO.deviceId}`, { token: a })).status).toBe(404);
  // A password change signs out every other device, keeps this one.
  const d = await token(p);
  expect((await call("PUT", "/api/v1/me/password", { token: a, body: { password: "new password!" } })).status).toBe(
    204,
  );
  expect((await call("GET", "/api/v1/me", { token: c })).status).toBe(401);
  expect((await call("GET", "/api/v1/me", { token: d })).status).toBe(401);
  expect((await call("GET", "/api/v1/me", { token: a })).status).toBe(200);
  expect((await signIn({ name: p.name, password: "new password!" })).status).toBe(200);
  expect((await call("POST", "/api/v1/auth/sign-out", { token: a })).status).toBe(204);
  expect((await call("GET", "/api/v1/me", { token: a })).status).toBe(401);
  expect(recorded.some((r) => r.kind.kind === "auth.signed-out" && r.actor === p.id)).toBe(true);
});

test("devices: last used first; signing out every other device keeps this one and nobody else's (ADMIN-24)", async () => {
  const p = await person();
  const [a, b, c] = [await token(p), await token(p), await token(p)];
  const other = await token(await person());
  clock += 120_000;
  await call("GET", "/api/v1/me", { token: b });
  const meB = (await json(await call("GET", "/api/v1/me", { token: b }))) as Me;
  // c last used at sign-in, b just now (a, asking, is touched now too).
  const list = (await json(await call("GET", "/api/v1/me/devices", { token: a }))).items as { id: string }[];
  const meC = (await json(await call("GET", "/api/v1/me", { token: c }))) as Me;
  expect(list.map((d) => d.id).indexOf(meB.deviceId)).toBeLessThan(list.map((d) => d.id).indexOf(meC.deviceId));
  expect((await call("DELETE", "/api/v1/me/devices", { token: a })).status).toBe(204);
  expect((await call("GET", "/api/v1/me", { token: b })).status).toBe(401);
  expect((await call("GET", "/api/v1/me", { token: c })).status).toBe(401);
  expect((await call("GET", "/api/v1/me", { token: a })).status).toBe(200);
  expect((await call("GET", "/api/v1/me", { token: other })).status).toBe(200);
  expect((await json(await call("GET", "/api/v1/me/devices", { token: a }))).items).toHaveLength(1);
  expect(recorded.filter((r) => r.kind.kind === "device.revoked" && r.actor === p.id)).toHaveLength(2);
});

test("a revoked session's live-update stream closes at once; another session's stays open", async () => {
  const p = await person();
  const [a, b] = [await token(p), await token(p)];
  const res = await call("GET", "/api/v1/events", { token: b });
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  const keep = await call("GET", "/api/v1/events", { token: a });
  expect(events.size).toBeGreaterThanOrEqual(2);
  const meB = (await json(await call("GET", "/api/v1/me", { token: b }))) as Me;
  await call("DELETE", `/api/v1/me/devices/${meB.deviceId}`, { token: a });
  await events.wake();
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  let done = false;
  const deadline = setTimeout(() => reader.cancel(), 2000);
  while (!done) done = (await reader.read()).done;
  clearTimeout(deadline);
  expect(done).toBe(true);
  // The other session's stream is still open; a re-check keeps it.
  await events.recheck();
  expect(events.size).toBe(1);
  await keep.body?.cancel();
  // Without a session there is no stream.
  expect((await call("GET", "/api/v1/events")).status).toBe(401);
});

test("a stream narrows on the next re-check when its person is demoted: admin events stop", async () => {
  const p = await person("admin");
  const res = await call("GET", "/api/v1/events", { token: await token(p) });
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const emit = async (subject: string, audience: string) => {
    await db.db.transaction((tx) => events.emit(tx, { type: "test.ping", subject, audience }));
    await events.wake();
  };
  const read = async (until: string) => {
    let text = "";
    const deadline = setTimeout(() => reader.cancel(), 2000);
    while (!text.includes(until)) {
      const r = await reader.read();
      if (r.done) break;
      text += new TextDecoder().decode(r.value);
    }
    clearTimeout(deadline);
    return text;
  };
  await emit("ev_admin_before", "admins");
  expect(await read("ev_admin_before")).toContain("ev_admin_before");
  grants.set(p.id, { ...defaults, role: "viewer" });
  await events.recheck();
  await emit("ev_admin_after", "admins");
  await emit("ev_everyone", "everyone");
  const text = await read("ev_everyone");
  expect(text).toContain("ev_everyone");
  expect(text).not.toContain("ev_admin_after");
  await reader.cancel();
});

test("names are unique without regard to case and refuse control and direction marks", async () => {
  const p = await person();
  const t = await token(p);
  const other = await person();
  const res = await call("PATCH", "/api/v1/me", { token: t, body: { name: other.name.toUpperCase() } });
  expect(res.status).toBe(409);
  expect((await json(res)).code).toBe("auth.name-taken");
  expect((await call("PATCH", "/api/v1/me", { token: t, body: { name: "Anna‮" } })).status).toBe(400);
  const ok = await call("PATCH", "/api/v1/me", { token: t, body: { name: `  ${p.name} B ` } });
  expect(((await json(ok)) as Me).person.name).toBe(`${p.name} B`);
});

test("device names lose control and direction marks and stop at 60 characters", async () => {
  const p = await person();
  await signIn(p, { ...tv, name: `TV‮\u0007 ${"x".repeat(80)}`.slice(0, 60) });
  const [s] = await db.db.select().from(schema.session).where(eq(schema.session.personId, p.id));
  expect(s?.deviceName.startsWith("TV x")).toBe(true);
  expect(s?.deviceName.length).toBeLessThanOrEqual(60);
});

// --- Throttling (§12) ---

test("10 password attempts a minute per address, then 429 with Retry-After; IPv6 counts by /64", async () => {
  const p = await person();
  for (let i = 0; i < 10; i++)
    expect((await signIn({ name: `nobody${i}`, password: "wrong pass" }, tv, { ip: "2001:db8:5:6::1" })).status).toBe(
      401,
    );
  const res = await signIn(p, tv, { ip: "2001:db8:5:6:ffff::9" });
  expect(res.status).toBe(429);
  expect((await json(res)).code).toBe("auth.throttled");
  expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  expect((await signIn(p, tv, { ip: "2001:db8:5:7::1" })).status).toBe(200);
});

test("5 wrong passwords for a name slow that name to one try a minute, and never lock it", async () => {
  const p = await person();
  for (let i = 0; i < 5; i++)
    expect((await signIn({ name: p.name, password: "wrong pass" }, tv, { ip: `203.0.113.${i}` })).status).toBe(401);
  expect((await signIn(p, tv, { ip: "203.0.113.50" })).status).toBe(429);
  clock += 61_000;
  expect((await signIn(p, tv, { ip: "203.0.113.51" })).status).toBe(200);
});

// --- Code exchange (§6) ---

test("a one-time code works once, for 60 s, with the right PKCE verifier only", async () => {
  const p = await person();
  const verifier = "v".repeat(43);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const ex = (code: string, codeVerifier = verifier) =>
    call("POST", "/api/v1/auth/code", { body: { code, codeVerifier, device: tv } });
  const code = id.issueCode(p.id, challenge, "proxy");
  expect((await json(await ex(code, "w".repeat(43)))).code).toBe("auth.code-invalid");
  const code2 = id.issueCode(p.id, challenge, "proxy");
  const ok = await ex(code2);
  expect(ok.status).toBe(200);
  expect(((await json(ok)).me as Me).person.id).toBe(p.id);
  expect((await ex(code2)).status).toBe(400);
  const late = id.issueCode(p.id, challenge, "proxy");
  clock += 61_000;
  expect((await ex(late)).status).toBe(400);
  expect(recorded.at(-1)).toMatchObject({ kind: { kind: "auth.signed-in" }, params: { via: "proxy" } });
});

// --- People (admin) ---

test("admins add, rename, link, list and delete people; others get 403", async () => {
  const admin = await person("admin");
  const at = await token(admin);
  const vt = await token(await person());
  expect((await call("GET", "/api/v1/users", { token: vt })).status).toBe(403);
  const add = await call("POST", "/api/v1/users", {
    token: at,
    body: {
      name: "Carla",
      language: "it",
      proxyEmail: "Carla@Example.org",
      access: { ...defaults, disabled: undefined },
    },
  });
  expect(add.status).toBe(201);
  const carla = await json(add);
  expect(carla).toMatchObject({ name: "Carla", proxyEmail: "carla@example.org", hasPassword: false, devices: 0 });
  expect(
    (
      await call("POST", "/api/v1/users", {
        token: at,
        body: { name: "CARLA", language: "it", access: { ...defaults, disabled: undefined } },
      })
    ).status,
  ).toBe(409);
  const upd = await call("PATCH", `/api/v1/users/${carla.id}`, {
    token: at,
    body: { name: "Carla R", proxyEmail: null },
  });
  expect(await json(upd)).toMatchObject({ name: "Carla R", proxyEmail: null });
  const one = await json(await call("GET", `/api/v1/users/${admin.id}`, { token: at }));
  expect(one).toMatchObject({ hasPassword: true, devices: 1, access: { role: "admin" } });
  // Pages by name.
  const page1 = await json(await call("GET", "/api/v1/users?limit=1", { token: at }));
  expect((page1.items as unknown[]).length).toBe(1);
  expect(page1.nextCursor).toBeString();
  // Deleting ends every session of that person.
  const victim = await person();
  const victimToken = await token(victim);
  expect((await call("DELETE", `/api/v1/users/${victim.id}`, { token: at })).status).toBe(204);
  expect((await call("GET", "/api/v1/me", { token: victimToken })).status).toBe(401);
  expect((await call("GET", `/api/v1/users/${victim.id}`, { token: at })).status).toBe(404);
  // An admin signs out someone's device.
  const v2 = await person();
  const v2t = await token(v2);
  const dev = (
    (await json(await call("GET", `/api/v1/users/${v2.id}/devices`, { token: at }))).items as { id: string }[]
  )[0];
  expect((await call("DELETE", `/api/v1/users/${v2.id}/devices/${dev?.id}`, { token: at })).status).toBe(204);
  expect((await call("GET", "/api/v1/me", { token: v2t })).status).toBe(401);
});

test("deleting the last enabled admin is refused by core/access's guard and changes nothing", async () => {
  for (const [k, a] of grants) if (a.role === "admin") grants.set(k, { ...a, role: "viewer" });
  const admin = await person("admin");
  const t = await token(admin);
  const res = await call("DELETE", `/api/v1/users/${admin.id}`, { token: t });
  expect((await json(res)).code).toBe("access.last-admin");
  expect((await call("GET", "/api/v1/me", { token: t })).status).toBe(200);
});

// --- Deleting your own account (APP-54) ---

test("APP-54: a fresh session deletes its own person; the hooks run in the transaction; others stay", async () => {
  const p = await person();
  const other = await person();
  const t = await token(p);
  const ot = await token(other);
  const seen: string[] = [];
  id.onDeletePerson(async (_tx, pid) => void seen.push(pid));
  const res = await call("DELETE", "/api/v1/me", { token: t, body: {} });
  expect(res.status).toBe(204);
  expect(res.headers.get("set-cookie")).toMatch(/catodi_session=;/);
  expect(seen).toEqual([p.id]);
  expect(await db.db.select().from(schema.person).where(eq(schema.person.id, p.id))).toEqual([]);
  expect(await db.db.select().from(schema.session).where(eq(schema.session.personId, p.id))).toEqual([]);
  expect(await db.db.select().from(schema.identity).where(eq(schema.identity.personId, p.id))).toEqual([]);
  expect((await call("GET", "/api/v1/me", { token: t })).status).toBe(401);
  expect((await call("GET", "/api/v1/me", { token: ot })).status).toBe(200);
  expect(recorded.at(-1)).toMatchObject({ kind: { kind: "person.deleted" }, actor: p.id, subject: p.id });
});

test("APP-54: after 10 minutes a password person confirms on the sign-in form first; two-step asks the code", async () => {
  const p = await person();
  const t = await token(p);
  clock += 11 * 60_000;
  const del = () => call("DELETE", "/api/v1/me", { token: t, body: {} });
  const refused = await json(await del());
  expect(refused).toMatchObject({ code: "auth.step-up-required", params: { need: "sign-in" } });
  expect((await call("GET", "/api/v1/me", { token: t })).status).toBe(200);
  const again = { name: p.name, password: p.password };
  expect((await call("POST", "/api/v1/me/reconfirm", { token: t, body: again })).status).toBe(204);
  expect((await del()).status).toBe(204);

  // With two-step on, the code is the proof (the stepUp helper's own rule).
  const q = await person();
  const qt = await token(q);
  const on = spyOn(id.totp, "isOn").mockResolvedValue(true);
  const check = spyOn(id.totp, "check").mockImplementation(async (_p, code) => code === "123456");
  try {
    clock += 11 * 60_000;
    const res = await call("DELETE", "/api/v1/me", { token: qt, body: { totpCode: "000000" } });
    expect(await json(res)).toMatchObject({ code: "auth.step-up-required", params: { need: "totp" } });
    expect((await call("DELETE", "/api/v1/me", { token: qt, body: { totpCode: "123456" } })).status).toBe(204);
  } finally {
    on.mockRestore();
    check.mockRestore();
  }
});

test("APP-54: a proxy-only person's session is the proof; the last admin, kids profiles and shared accounts are refused", async () => {
  const pid = await db.db.transaction((tx) => id.createPerson(tx, { name: `Proxy ${++n}`, language: "en" }));
  grants.set(pid, defaults);
  const s = await id.signIn(pid, tv, "", "proxy");
  clock += 11 * 60_000;
  expect((await call("DELETE", "/api/v1/me", { token: s.token, body: {} })).status).toBe(204);

  for (const [k, a] of grants) if (a.role === "admin") grants.set(k, { ...a, role: "viewer" });
  const admin = await person("admin");
  const at = await token(admin);
  expect((await json(await call("DELETE", "/api/v1/me", { token: at, body: {} }))).code).toBe("access.last-admin");
  expect((await call("GET", "/api/v1/me", { token: at })).status).toBe(200);

  const k = await person();
  const kt = await token(k);
  const me = spyOn(id, "requireMe");
  try {
    const real = (await json(await call("GET", "/api/v1/me", { token: kt }))) as Me;
    me.mockResolvedValue({ ...real, profile: { id: "pr_x", name: "Kid", kidsMaxAge: 7 } } as unknown as Me);
    expect((await json(await call("DELETE", "/api/v1/me", { token: kt, body: {} }))).code).toBe("access.kids-profile");
    me.mockResolvedValue({ ...real, locked: true } as Me);
    expect((await json(await call("DELETE", "/api/v1/me", { token: kt, body: {} }))).code).toBe("auth.account-locked");
  } finally {
    me.mockRestore();
  }
  expect((await call("GET", "/api/v1/me", { token: kt })).status).toBe(200);
});

// --- The eight rules (auth spec §2) ---

test("rule 1: one session, one Me, however it was made", async () => {
  const admin = await person("admin");
  const byPassword = await token(admin);
  const answers = async (t: string) => {
    const me = (await json(await call("GET", "/api/v1/me", { token: t }))) as Me;
    const step = await call("PUT", "/api/v1/me/password", { token: t, body: { password: admin.password } });
    const adm = await call("GET", "/api/v1/users?limit=1", { token: t });
    return { me: { ...me, deviceId: "" }, step: step.status, admin: adm.status };
  };
  const first = await answers(byPassword);
  // Setup, invites, device codes, recovery (W1.4) and the proxy all sign in through the same createSession. Each is
  // made just before its check, because the password change signs the other sessions out.
  for (const via of ["setup", "invite", "device-code", "recovery", "proxy"] as const)
    expect(await answers((await id.signIn(admin.id, tv, "", via)).token)).toEqual(first);
  expect(first).toEqual({ me: expect.anything(), step: 204, admin: 200 });
  // The session row records nothing about how it was made.
  expect(Object.keys(schema.session)).not.toContain("via");
  // Six argon2id hashes for the password changes: over Bun's 5 s at load 50 (28 Nov), work, not a wait.
}, 30_000);

test("rule 2: the step-up route goes through the one stepUp helper", async () => {
  const p = await person();
  const t = await token(p);
  const real = id.stepUp;
  const seen: (string | undefined)[] = [];
  id.stepUp = async (me, input) => {
    seen.push(me.person.id, input.totpCode);
    return real(me, input);
  };
  try {
    await call("PUT", "/api/v1/me/password", { token: t, body: { password: "another one" } });
    id.stepUp = async () => {
      throw new Problem({ code: "auth.step-up-required", status: 403, title: "x" });
    };
    expect((await call("PUT", "/api/v1/me/password", { token: t, body: { password: "third one!" } })).status).toBe(403);
  } finally {
    id.stepUp = real;
  }
  expect(seen).toEqual([p.id, undefined]);
});

test("rule 3: no password outside the sign-in form: the change needs no current one, no input has one", async () => {
  const p = await person();
  const t = await token(p);
  expect((await call("PUT", "/api/v1/me/password", { token: t, body: { password: "brand new pw" } })).status).toBe(204);
  const signInSurfaces = new Set([
    "signInWithPassword",
    "completeSetup",
    "acceptInvite",
    "redeemRecovery",
    "changeMyPassword",
    // The named exception (auth spec §17, owner 28 Nov 2026): the sign-in form over the page for the link step-up.
    "reconfirmMe",
  ]);
  const found: string[] = [];
  for (const area of Object.values(contractAll))
    for (const r of Object.values(area as Record<string, unknown>)) {
      const route = r as {
        operationId?: string;
        request?: { body?: { content: Record<string, { schema: unknown }> } };
      };
      const body = route?.request?.body?.content?.["application/json"]?.schema as { shape?: object } | undefined;
      if (!route?.operationId || !body?.shape) continue;
      for (const key of Object.keys(body.shape))
        if (
          /password|pass(code|phrase)/i.test(key) &&
          (!signInSurfaces.has(route.operationId) || /current|old/i.test(key))
        )
          found.push(`${route.operationId}.${key}`);
    }
  expect(found).toEqual([]);
  expect(Object.keys(contract.changeMyPassword.request.body.content["application/json"].schema.shape)).toEqual([
    "password",
    "totpCode",
  ]);
});

test("rule 4: blocked means blocked, admins included; in admins mode a viewer's right password fails the same", async () => {
  const admin = await person("admin");
  const viewer = await person();
  const wrong = async (p: { name: string }) => signIn({ name: p.name, password: "definitely wrong" });
  const shape = async (res: Response) => ({ status: res.status, body: await res.text() });
  values["auth.passwordMode"] = "blocked";
  const refused = await shape(await wrong(admin));
  expect(refused.status).toBe(401);
  expect(await shape(await signIn(admin))).toEqual(refused);
  expect(await shape(await signIn(viewer))).toEqual(await shape(await wrong(viewer)));
  values["auth.passwordMode"] = "admins";
  expect(await shape(await signIn(viewer))).toEqual(refused);
  expect((await signIn(admin)).status).toBe(200);
  // Setting a password this person may not use is refused (not a sign-in, so it may say why).
  const vt = (await id.signIn(viewer.id, tv, "", "invite")).token;
  const res = await call("PUT", "/api/v1/me/password", { token: vt, body: { password: "whatever!!" } });
  expect((await json(res)).code).toBe("auth.password-off");
  expect(recorded.filter((r) => r.kind.kind === "auth.sign-in-refused").at(-1)?.params).toEqual({ reason: "mode" });
});

test("rule 6: step-up never ends in a dead end: it passes for a person without TOTP on any session age", async () => {
  const p = await person();
  const t = await token(p);
  clock += 170 * 24 * 3600_000;
  const me = (await json(await call("GET", "/api/v1/me", { token: t }))) as Me;
  expect(await id.stepUp(me, {})).toBeUndefined();
  expect((await call("PUT", "/api/v1/me/password", { token: t, body: { password: "old session ok" } })).status).toBe(
    204,
  );
});

test("rule 7: unknown name, wrong password, disabled and mode refusals answer the same, with the same work", async () => {
  const p = await person();
  const off = await person();
  grants.set(off.id, { ...defaults, disabled: true });
  const shape = async (res: Response) => ({
    status: res.status,
    type: res.headers.get("content-type"),
    body: await res.text(),
  });
  const unknown = await shape(await signIn({ name: "Nobody At All", password: "whatever1" }));
  expect(unknown.status).toBe(401);
  expect(JSON.parse(unknown.body).code).toBe("auth.sign-in-failed");
  expect(await shape(await signIn({ name: p.name, password: "whatever1" }))).toEqual(unknown);
  expect(await shape(await signIn(off))).toEqual(unknown);
  values["auth.passwordMode"] = "admins";
  expect(await shape(await signIn(p))).toEqual(unknown);
  values["auth.passwordMode"] = "everyone";

  // Same work on every refusal, counted (deterministic, so an extra query or hash on one path fails here whatever the
  // runner's load): one argon2id verify and the same database round trips.
  const work = async (who: { name: string; password: string }) => {
    clock += 61_000;
    const queries = spyOn(db.sql, "unsafe");
    const hashes = spyOn(Bun.password, "verify");
    try {
      expect((await signIn(who)).status).toBe(401);
      // The event bus polls in the background; its reads are not sign-in work.
      const own = queries.mock.calls.filter(([q]) => !String(q).includes('from "event"'));
      return { queries: own.length, hashes: hashes.mock.calls.length };
    } finally {
      queries.mockRestore();
      hashes.mockRestore();
    }
  };
  const unknownWork = await work({ name: "Nobody At All", password: "whatever1" });
  expect(unknownWork.hashes).toBe(1);
  expect(unknownWork.queries).toBeGreaterThan(0);
  expect(await work({ name: p.name, password: "whatever1" })).toEqual(unknownWork);
  expect(await work(off)).toEqual(unknownWork);
  values["auth.passwordMode"] = "admins";
  expect(await work(p)).toEqual(unknownWork);
  values["auth.passwordMode"] = "everyone";
}, 120_000);

// Wall-clock timing on a shared CI runner fails now and then (0.25 against 0.2); the counted work above already
// catches a second hash or query on one path, so the timing runs in the local check only.
test.skipIf(!process.env.CATODI_LOCAL_CHECK)(
  "rule 7 timing: a wrong password takes as long as an unknown name [local]",
  async () => {
    const p = await person();
    // Timing: unknown-name and wrong-password tries in adjacent pairs with the order alternating, so load on a shared
    // runner hits both alike; the median paired difference stays within 20 % of the median try. A second hash on one
    // path doubles it.
    const time = async (who: string) => {
      clock += 61_000; // past the per-name and per-address throttles
      const t0 = performance.now();
      const res = await signIn({ name: who, password: "wrong password" }, tv, { ip: "192.0.2.77" });
      const ms = performance.now() - t0;
      expect(res.status).toBe(401);
      return ms;
    };
    const median = (xs: number[]) => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)] as number;
    const diffs: number[] = [];
    const all: number[] = [];
    for (let i = 0; i < 45; i++) {
      const first = i % 2 ? p.name : "Nobody At All";
      const a = await time(first);
      const b = await time(first === p.name ? "Nobody At All" : p.name);
      if (i < 5) continue; // warm-up
      const [w, u] = first === p.name ? [a, b] : [b, a];
      diffs.push(w - u);
      all.push(w, u);
    }
    expect(Math.abs(median(diffs)) / median(all)).toBeLessThan(0.2);
  },
  120_000,
);

test("rule 8: only a session token opens the REST API; the proxy headers never sign anyone in there", async () => {
  for (const kind of ["a", "w", "d", "r", "p"] as const) {
    const res = await call("GET", "/api/v1/me", { token: newSecret(kind) });
    expect(res.status).toBe(401);
  }
  const p = await person();
  const t = await token(p);
  // A real session token with a different prefix is still refused.
  expect((await call("GET", "/api/v1/me", { token: t.replace("ctk_s_", "ctk_a_") })).status).toBe(401);
  // Proxy headers on a non-proxy path, even with a linked e-mail, sign nobody in.
  await db.db.transaction((tx) => id.setProxyEmail(tx, p.id, "linked@example.org"));
  const res = await call("GET", "/api/v1/me", {
    headers: { "x-auth-request-email": "linked@example.org", "x-catodi-proxy-secret": "s".repeat(40) },
  });
  expect(res.status).toBe(401);
  // ... and never change who an existing session is.
  const other = await person();
  const withHeader = await call("GET", "/api/v1/me", {
    token: await token(other),
    headers: { "x-auth-request-email": "linked@example.org" },
  });
  expect(((await json(withHeader)) as Me).person.id).toBe(other.id);
});

test("reconfirm: another person's right password is refused like a wrong one, counted and with the same work", async () => {
  const p = await person();
  const q = await person();
  const t = await token(p);
  const again = (who: { name: string; password: string }) =>
    call("POST", "/api/v1/me/reconfirm", { token: t, body: { name: who.name, password: who.password } });
  const work = async (who: { name: string; password: string }) => {
    clock += 61_000;
    const queries = spyOn(db.sql, "unsafe");
    const hashes = spyOn(Bun.password, "verify");
    try {
      const res = await again(who);
      const own = queries.mock.calls.filter(([q]) => !String(q).includes('from "event"'));
      return { status: res.status, body: await res.text(), queries: own.length, hashes: hashes.mock.calls.length };
    } finally {
      queries.mockRestore();
      hashes.mockRestore();
    }
  };
  const wrong = await work({ name: q.name, password: "definitely wrong" });
  expect(wrong.status).toBe(401);
  expect(await work(q)).toEqual(wrong);
  expect(recorded.at(-1)).toMatchObject({ actor: q.id, params: { reason: "other" } });
  expect((await again(p)).status).toBe(204);
});

test("sign-in methods say what the sign-in screen may offer", async () => {
  const m = await json(await call("GET", "/api/v1/auth/methods"));
  expect(m).toEqual({
    serverName: "Home",
    setupNeeded: false,
    password: "everyone",
    proxy: false,
    proxyHere: false,
    recovery: false,
    oidc: null,
  });
  values["auth.proxyTrusted"] = ["10.0.0.2"];
  // On: the button shows only through the proxy, not on a LAN address that skips it (APP-54).
  expect(await json(await call("GET", "/api/v1/auth/methods", { ip: "10.0.0.2" }))).toMatchObject({
    proxy: true,
    proxyHere: true,
  });
  expect(await json(await call("GET", "/api/v1/auth/methods", { ip: "192.168.1.20" }))).toMatchObject({
    proxy: true,
    proxyHere: false,
  });
  // Without CATODI_PROXY_SECRET there is no secret in force: off, however the settings look.
  const lan = new Request("http://h/api/v1/auth/methods");
  expect(await noEnv.methods(lan)).toMatchObject({ proxy: false, proxyHere: false });
});

// --- Proxy SSO (auth spec §5) ---

const PROXY = "10.0.0.2";
function proxyOn() {
  values["auth.proxyTrusted"] = [PROXY];
}
/** A request as the proxy sends it on the gated path. */
const viaProxy = (email: string | undefined, o: Call & { path?: string; method?: string } = {}) =>
  call(o.method ?? "POST", o.path ?? "/api/v1/auth/proxy", {
    ip: PROXY,
    ...(o.method === "GET" ? {} : { body: { device: tv } }),
    ...o,
    headers: {
      "x-catodi-proxy-secret": SECRET,
      ...(email !== undefined ? { "x-auth-request-email": email } : {}),
      ...o.headers,
    },
  });
async function linked(role: AccessRow["role"] = "viewer") {
  const p = await person(role);
  const email = `p${n}@example.org`;
  await db.db.transaction((tx) => id.setProxyEmail(tx, p.id, email));
  return { ...p, email };
}
const lastProxyRefusal = () => recorded.filter((r) => r.kind.kind === "auth.proxy-refused").at(-1)?.params;

test("rule 5: an admin with a linked proxy e-mail signs in through the proxy in every password mode, role unchanged", async () => {
  proxyOn();
  const admin = await linked("admin");
  for (const mode of ["everyone", "admins", "blocked"]) {
    values["auth.passwordMode"] = mode;
    const res = await viaProxy(admin.email.toUpperCase());
    expect(res.status).toBe(200);
    const body = (await json(res)) as { token: string; me: Me };
    expect(body.me.person.id).toBe(admin.id);
    expect(body.me.role).toBe("admin");
    expect((await call("GET", "/api/v1/users?limit=1", { token: body.token })).status).toBe(200);
  }
  expect(grants.get(admin.id)?.role).toBe("admin");
  expect(recorded.filter((r) => r.kind.kind === "auth.signed-in").at(-1)?.params).toEqual({ via: "proxy" });
});

test("proxy trust checks: each refusal is the same 401 and writes its reason", async () => {
  const p = await linked();
  const refused = async (res: Response, reason: string) => {
    expect(res.status).toBe(401);
    expect((await json(res)).code).toBe("auth.sign-in-failed");
    expect(lastProxyRefusal()).toEqual({ reason });
  };
  await refused(await viaProxy(p.email), "off"); // no trusted proxy
  proxyOn();
  // The TCP peer decides; X-Forwarded-For never makes an untrusted peer trusted.
  await refused(
    await viaProxy(p.email, { ip: "203.0.113.9", headers: { "x-forwarded-for": PROXY } }),
    "untrusted-peer",
  );
  values["auth.proxyTrusted"] = ["10.0.0.0/24"];
  expect((await viaProxy(p.email)).status).toBe(200);
  await refused(await viaProxy(p.email, { headers: { "x-catodi-proxy-secret": `${SECRET}x` } }), "bad-secret");
  await refused(await viaProxy(p.email, { headers: { "x-catodi-proxy-secret": "" } }), "bad-secret");
  await refused(await viaProxy(undefined), "no-header");
  for (const bad of [
    `${p.email}, other@example.org`,
    "Anna <a@example.org>",
    "ä@example.org",
    `${"a".repeat(250)}@x.org`,
  ])
    await refused(await viaProxy(bad), "no-header");
  await refused(await viaProxy("stranger@example.org"), "no-account");
  // No match by name or by another kind of e-mail.
  await refused(await viaProxy(`${p.name.replace(" ", "")}@example.org`), "no-account");
  grants.set(p.id, { ...defaults, disabled: true });
  await refused(await viaProxy(p.email), "disabled");
  // The header name follows the setting.
  grants.set(p.id, { ...defaults });
  values["auth.proxyHeader"] = "Remote-Email";
  await refused(await viaProxy(p.email), "no-header");
  expect((await viaProxy(undefined, { headers: { "remote-email": p.email } })).status).toBe(200);
});

test("a bad CATODI_PROXY_SECRET fails closed as misconfigured; the identity counts only on the gated path", async () => {
  proxyOn();
  const p = await linked();
  const proxy = createProxy({ db, settings, access, audit, now, secret: () => undefined, envBad: true });
  const req = (path: string) => {
    const r = new Request(`http://catodi.local${path}`, {
      headers: { "x-catodi-proxy-secret": SECRET, "x-auth-request-email": p.email },
    });
    notePeer(r, PROXY);
    return r;
  };
  await expect(proxy.person(req("/api/v1/auth/proxy"))).rejects.toThrow(Problem);
  expect(lastProxyRefusal()).toEqual({ reason: "misconfigured" });
  const ok = createProxy({ db, settings, access, audit, now, secret: () => SECRET, envBad: false });
  expect(await ok.person(req("/api/v1/auth/proxy/start"))).toBe(p.id);
  await expect(ok.person(req("/api/v1/auth/proxyx"))).rejects.toThrow(Problem);
  await expect(ok.person(req("/api/v1/me"))).rejects.toThrow(Problem);
});

test("ADMIN-18: the proxy secret comes only from CATODI_PROXY_SECRET", async () => {
  proxyOn();
  const p = await linked();
  const req = (secret: string) => {
    const r = new Request("http://catodi.local/api/v1/auth/proxy", {
      headers: { "x-catodi-proxy-secret": secret, "x-auth-request-email": p.email },
    });
    notePeer(r, PROXY);
    return r;
  };
  // The env value signs in; a stored secret of old is never asked for (the setting is gone).
  expect(id.proxySecret()).toBe(SECRET);
  expect(await id.proxy.person(req(SECRET))).toBe(p.id);
  values["auth.proxySecret"] = "q".repeat(40);
  await expect(id.proxy.person(req("q".repeat(40)))).rejects.toThrow(Problem);
  expect(lastProxyRefusal()).toEqual({ reason: "bad-secret" });
  // No env: off, even with a trusted proxy and the right header.
  expect(noEnv.proxySecret()).toBeUndefined();
  await expect(noEnv.proxy.person(req(SECRET))).rejects.toThrow(Problem);
  expect(lastProxyRefusal()).toEqual({ reason: "off" });
  // An env value outside 32-256 characters fails closed through the real wiring.
  for (const bad of ["short", "x".repeat(257)]) {
    const badEnv = await createIdentity({ ...deps, proxySecretEnv: bad });
    expect(badEnv.proxySecret()).toBeUndefined();
    await expect(badEnv.proxy.person(req(bad))).rejects.toThrow(Problem);
    expect(lastProxyRefusal()).toEqual({ reason: "misconfigured" });
  }
  expect(identityModule.settings?.map((d) => d.key)).not.toContain("auth.proxySecret");
});

test("proxy sign-in is throttled at 20 a minute per address", async () => {
  proxyOn();
  const p = await linked();
  for (let i = 0; i < 20; i++) expect((await viaProxy(p.email)).status).toBe(200);
  const res = await viaProxy(p.email);
  expect(res.status).toBe(429);
  expect(res.headers.get("retry-after")).toBeTruthy();
});

test("proxy start: native apps get a one-time code, browsers a cookie, failures an HTML page without a redirect", async () => {
  proxyOn();
  const p = await linked();
  const verifier = "v".repeat(50);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const start = (q: string, email: string | undefined = p.email) =>
    viaProxy(email, { method: "GET", path: `/api/v1/auth/proxy/start${q}` });
  const res = await start(`?redirectUri=catodi://auth&codeChallenge=${challenge}&state=xyz`);
  expect(res.status).toBe(302);
  const to = new URL(res.headers.get("location") ?? "");
  expect(res.headers.get("location")).toStartWith("catodi://auth?code=");
  expect(to.searchParams.get("state")).toBe("xyz");
  expect(res.headers.get("set-cookie")).toBeNull();
  const ex = await call("POST", "/api/v1/auth/code", {
    body: { code: to.searchParams.get("code"), codeVerifier: verifier, device: tv },
  });
  expect(((await json(ex)) as { me: Me }).me.person.id).toBe(p.id);

  const web = await start("");
  expect(web.status).toBe(303);
  expect(web.headers.get("location")).toBe("/");
  expect(web.headers.get("set-cookie")).toMatch(/catodi_session=ctk_s_/);

  for (const [q, status] of [
    [`?redirectUri=https://evil.example/&codeChallenge=${challenge}`, 400],
    [`?redirectUri=catodi://auth`, 400],
    [`?codeChallenge=${challenge}`, 400],
    [`?redirectUri=catodi://auth&codeChallenge=short`, 400],
  ] as const) {
    const bad = await start(q);
    expect(bad.status).toBe(status);
    expect(bad.headers.get("location")).toBeNull();
    expect(bad.headers.get("content-type")).toContain("text/html");
  }
  const refused = await start(`?redirectUri=catodi://auth&codeChallenge=${challenge}`, "stranger@example.org");
  expect(refused.status).toBe(401);
  expect(refused.headers.get("location")).toBeNull();
  expect(refused.headers.get("content-security-policy")).toContain("default-src 'none'");
});

test("native return address: exactly the product's own app link (or loopback); every look-alike is refused", () => {
  const tricks = (scheme: string) => [
    `${scheme}://auth.evil`,
    `${scheme}://auth/x`,
    `${scheme}://auth/`,
    `${scheme}://evil`,
    `${scheme}://auth?x=1`,
    `${scheme}://auth#x`,
    `${scheme}://auth@evil.example`,
    `${scheme}://evil@auth`,
    `${scheme.toUpperCase()}://auth`,
    `${scheme}://AUTH`,
    ` ${scheme}://auth`,
    `${scheme}://auth `,
    `${scheme}:auth`,
    `${scheme}:///auth`,
    `${scheme}://auth%2F`,
    `x-${scheme}://auth`,
  ];
  expect(allowedRedirect("catodi://auth", "catodi")).toBe(true);
  expect(allowedRedirect("catodi-music://auth", "catodi-music")).toBe(true);
  // Each product refuses the other's app link.
  expect(allowedRedirect("catodi-music://auth", "catodi")).toBe(false);
  expect(allowedRedirect("catodi://auth", "catodi-music")).toBe(false);
  for (const scheme of ["catodi", "catodi-music"]) {
    for (const bad of tricks(scheme)) expect([scheme, bad, allowedRedirect(bad, scheme)]).toEqual([scheme, bad, false]);
    expect(allowedRedirect("http://127.0.0.1:53682/cb", scheme)).toBe(true);
    expect(allowedRedirect("http://localhost:53682/cb", scheme)).toBe(false);
    expect(allowedRedirect("https://evil.example/", scheme)).toBe(false);
  }
  // The handles are bound to their product's scheme.
  expect(id.allowedRedirect("catodi://auth")).toBe(true);
  expect(id.allowedRedirect("catodi-music://auth")).toBe(false);
  expect(musicId.allowedRedirect("catodi-music://auth")).toBe(true);
  expect(musicId.allowedRedirect("catodi://auth")).toBe(false);
});

test("Music's proxy start returns to catodi-music://auth and refuses catodi://auth; Catodi the other way round", async () => {
  proxyOn();
  const p = await linked();
  const verifier = "w".repeat(50);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const start = (redirect: string, on?: OpenAPIHono) =>
    viaProxy(p.email, {
      method: "GET",
      path: `/api/v1/auth/proxy/start?redirectUri=${encodeURIComponent(redirect)}&codeChallenge=${challenge}&state=s1`,
      on,
    });
  const ok = await start("catodi-music://auth", musicApp);
  expect(ok.status).toBe(302);
  const to = new URL(ok.headers.get("location") ?? "");
  expect(ok.headers.get("location")).toStartWith("catodi-music://auth?code=");
  expect(to.searchParams.get("state")).toBe("s1");
  const ex = await call("POST", "/api/v1/auth/code", {
    body: { code: to.searchParams.get("code"), codeVerifier: verifier, device: tv },
    on: musicApp,
  });
  expect(((await json(ex)) as { me: Me }).me.person.id).toBe(p.id);
  for (const [redirect, on] of [
    ["catodi://auth", musicApp],
    ["catodi-music://auth.evil", musicApp],
    ["catodi-music://auth/x", musicApp],
    ["catodi-music://evil", musicApp],
    ["Catodi-Music://auth", musicApp],
    ["catodi-music://auth", undefined],
  ] as const) {
    const bad = await start(redirect, on);
    expect([redirect, bad.status]).toEqual([redirect, 400]);
    expect(bad.headers.get("location")).toBeNull();
    // The error page carries the product's name.
    const html = await bad.text();
    expect(html).toContain(on ? "· Catodi Music</title>" : "· Catodi</title>");
    expect(html).toContain(on ? "Back to Catodi Music" : "Back to Catodi<");
  }
});

test("a linked proxy e-mail is one plain ASCII address, lower-cased, the same rule as the header", async () => {
  expect(plainEmail("Anna@Example.ORG")).toBe("anna@example.org");
  for (const bad of [
    "",
    "anna",
    "a@b,c@d",
    "Anna <a@b.org>",
    "ánna@b.org",
    "a b@c.org",
    "a@b@c.org",
    `${"a".repeat(64)}@${"b".repeat(190)}.org`,
  ])
    expect(plainEmail(bad)).toBeUndefined();
  const admin = await person("admin");
  const t = await token(admin);
  const other = await person();
  const res = await call("PATCH", `/api/v1/users/${other.id}`, { token: t, body: { proxyEmail: "Other@Example.org" } });
  expect(((await json(res)) as { proxyEmail: string }).proxyEmail).toBe("other@example.org");
  // Taken by someone else: refused, not moved.
  const third = await person();
  const clash = await call("PATCH", `/api/v1/users/${third.id}`, {
    token: t,
    body: { proxyEmail: "other@example.org" },
  });
  expect(clash.status).toBe(400);
});

test("ADMIN-25: a locked person signs in anywhere but changes no credential; unlocked, the same calls work", async () => {
  const at = await token(await person("admin"));
  const shared = await person();
  const locked = await call("PATCH", `/api/v1/users/${shared.id}`, { token: at, body: { locked: true } });
  expect(await json(locked)).toMatchObject({ id: shared.id, locked: true });
  // New devices still sign in (a shared demo login), and Me says it is locked.
  const a = await token(shared);
  const b = await token(shared);
  const meB = await json(await call("GET", "/api/v1/me", { token: b }));
  expect(meB.locked).toBe(true);
  const refused = async (method: string, path: string, body?: unknown) => {
    const res = await call(method, path, { token: a, body });
    expect([path, res.status, (await json(res)).code]).toEqual([path, 403, "auth.account-locked"]);
  };
  await refused("PUT", "/api/v1/me/password", { password: "taken over!" });
  await refused("POST", "/api/v1/me/totp", {});
  await refused("POST", "/api/v1/me/totp/confirm", { code: "123456" });
  await refused("DELETE", "/api/v1/me/totp", {});
  await refused("POST", "/api/v1/me/totp/recovery-codes", {});
  await refused("PATCH", "/api/v1/me", { name: "Mine now" });
  await refused("PATCH", "/api/v1/me", { email: "me@example.org" });
  await refused("DELETE", "/api/v1/me/devices");
  await refused("DELETE", `/api/v1/me/devices/${meB.deviceId}`);
  // The language is the visitor's own choice, and signing yourself out always works.
  expect((await call("PATCH", "/api/v1/me", { token: a, body: { language: "de" } })).status).toBe(200);
  expect((await call("DELETE", `/api/v1/me/devices/${meB.deviceId}`, { token: b })).status).toBe(204);
  expect((await signIn(shared)).status).toBe(200);

  // Unlocked by the admin: the same calls go through.
  await call("PATCH", `/api/v1/users/${shared.id}`, { token: at, body: { locked: false } });
  expect((await json(await call("GET", "/api/v1/me", { token: a }))).locked).toBe(false);
  expect((await call("PATCH", "/api/v1/me", { token: a, body: { email: "me@example.org" } })).status).toBe(200);
  expect((await call("POST", "/api/v1/me/totp", { token: a, body: {} })).status).toBe(201);
  expect((await call("DELETE", "/api/v1/me/devices", { token: a })).status).toBe(204);
  expect((await call("PUT", "/api/v1/me/password", { token: a, body: { password: "mine again" } })).status).toBe(204);
});

test("X-Forwarded-For from a peer that is not in auth.proxyTrusted is logged once; a listed proxy's never", async () => {
  const lines: string[] = [];
  const own = await createIdentity({ ...deps, proxySecretEnv: "", log: createLogger("warn", (l) => lines.push(l)) });
  const from = (peer: string, forwarded = true) => {
    const req = new Request("http://x/", { headers: forwarded ? { "x-forwarded-for": "198.51.100.9" } : {} });
    notePeer(req, peer);
    return own.clientAddress(req);
  };
  values["auth.proxyTrusted"] = ["10.0.0.2"];
  expect(from("10.0.0.2")).toBe("198.51.100.9");
  expect(from("192.0.2.5", false)).toBe("192.0.2.5");
  expect(lines).toEqual([]);
  expect([from("192.0.2.5"), from("192.0.2.6")]).toEqual(["192.0.2.5", "192.0.2.6"]);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain("192.0.2.5");
  expect(lines[0]).not.toContain("198.51.100.9");
  values["auth.proxyTrusted"] = [];
});
