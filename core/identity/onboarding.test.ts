// W1.4's sign-in surfaces (auth spec §§8–12): setup, invites, TV device codes with the /link page, recovery. Real
// Postgres schema and an injected clock; access, settings, audit, mail and files are fakes keeping to their handles.
import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { hostname } from "node:os";
import { type Access, type AccessRow, accessErrors } from "@catodi/access";
import type { ActivityEntry, Audit } from "@catodi/audit";
import type { Files } from "@catodi/files";
import { createLogger, kernelErrors, Problem, problemResponse } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createEvents, event } from "@catodi/kernel/events";
import type { MailMessage } from "@catodi/mail";
import { type Settings, serverName } from "@catodi/settings";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { newCode } from "./devices/device-codes.ts";
import { MAX_LINK_SESSIONS } from "./devices/link.ts";
import { createIdentity, type Me } from "./identity.ts";
import { createOnboarding, identityModule, mountOnboarding } from "./index.ts";
import { mountIdentityRoutes } from "./routes.ts";
import * as schema from "./schema.ts";
import { linkBase, loopback, pageOrigin } from "./setup/setup.ts";
import { localHost, notePeer } from "./throttle.ts";

const CATODI = { name: "Catodi", appScheme: "catodi", port: 7787 };

const URL_ = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `w1_4_onboarding_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = postgres(URL_, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const db = await openDb(URL_, { ...schema, event }, { searchPath: name, max: 4 });
let clock = Date.parse("2026-11-24T10:00:00Z");
const now = () => clock;
const lines: string[] = [];
const log = createLogger("warn", (l) => lines.push(l));
const events = createEvents({ db, log, now });

// --- Fakes ---

const defaults: AccessRow = {
  role: "viewer",
  flags: { request: true, autoApprove: false, download: true, manageCollections: false },
  libraries: null,
  disabled: false,
};
const grants = new Map<string, AccessRow>();
const access = {
  get: async (id: string) => grants.get(id) ?? defaults,
  can: (me: Me, action: string) => (action === "admin" ? me.role === "admin" : true),
  requireCan(me: Me, action: string) {
    if (action === "admin" && me.role !== "admin") throw new Problem(accessErrors.forbidden);
  },
  set: async (_tx: unknown, id: string, change: AccessRow, by: string) => {
    if (by === id) throw new Problem(accessErrors.self);
    grants.set(id, change);
    return change;
  },
} as unknown as Access;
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
  patch: async (v: Record<string, unknown>) => Object.assign(values, v),
} as unknown as Settings;
const recorded: ActivityEntry[] = [];
const audit = {
  record: async (_tx: unknown, entry: ActivityEntry) => {
    entry.kind.params.parse(entry.params ?? {});
    recorded.push(entry);
  },
} as unknown as Audit;
const sent: MailMessage[] = [];
let mailOn = true;
const mail = { configured: () => mailOn, send: async (m: MailMessage) => void sent.push(m) };
const libraries: { name: string; by: string }[] = [];
const files = {
  folders: async () => ({ items: [{ path: "/media/de", language: "de", libraryId: null }], suggestions: [] }),
  create: async (_tx: unknown, input: { name: string }, by: string) => {
    libraries.push({ name: input.name, by });
    return input;
  },
} as unknown as Files;

const id = await createIdentity({
  db,
  events,
  settings,
  access,
  audit,
  mail,
  log,
  product: CATODI,
  proxySecretEnv: "",
  now,
});
const onboarding = createOnboarding({ id, access, settings, mail, files, log });
const app = new OpenAPIHono({
  defaultHook: (r) => {
    if (!r.success) throw new Problem(kernelErrors.invalidInput);
  },
});
app.onError((err) => problemResponse(err, log));
app.use("/api/v1/auth/methods", onboarding.setup.watch);
mountIdentityRoutes(app, id, (me) => access.requireCan(me, "admin"));
mountOnboarding(app, onboarding);

afterAll(async () => {
  await db.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
});

let ipSeq = 0;
beforeEach(() => {
  for (const k of Object.keys(values)) delete values[k];
  clock += 61 * 60_000;
  ipSeq++;
  mailOn = true;
});

// `host` stands in for the Host header: Bun builds req.url from it.
type Call = {
  body?: unknown;
  token?: string;
  cookie?: string;
  ip?: string;
  host?: string;
  headers?: Record<string, string>;
};
async function call(method: string, path: string, o: Call = {}) {
  const form = o.headers?.["content-type"] === "application/x-www-form-urlencoded";
  const req = new Request(`http://${o.host ?? "catodi.local:7787"}${path}`, {
    method,
    redirect: "manual",
    headers: {
      ...(o.body !== undefined && !form ? { "content-type": "application/json" } : {}),
      ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
      ...(o.cookie ? { cookie: o.cookie } : {}),
      ...o.headers,
    },
    ...(o.body !== undefined
      ? { body: form ? new URLSearchParams(o.body as Record<string, string>).toString() : JSON.stringify(o.body) }
      : {}),
  });
  notePeer(req, o.ip ?? `203.0.113.${ipSeq % 250}`);
  return app.fetch(req);
}
// biome-ignore lint/suspicious/noExplicitAny: response bodies are checked by the assertions themselves
type J = any;
const json = async (res: Response): Promise<J> => res.json();
const tv = { name: "Living room TV", platform: "webos", appVersion: "0.1.0" } as const;
const phone = { name: "Anna's phone", platform: "ios", appVersion: "0.1.0" } as const;

let n = 0;
async function person(role: AccessRow["role"] = "viewer", email: string | null = null) {
  const pname = `Person ${++n}`;
  const pid = await db.db.transaction(async (tx) => {
    const pid = await id.createPerson(tx, { name: pname, language: "de", email });
    await id.setPassword(tx, pid, "correct horse");
    return pid;
  });
  grants.set(pid, { ...defaults, role });
  const res = await call("POST", "/api/v1/auth/password", {
    body: { name: pname, password: "correct horse", device: phone },
  });
  return { id: pid, name: pname, token: (await json(res)).token as string };
}

// --- Setup (runs first: the database has nobody yet) ---

test("Music's setup line names Catodi Music and the 8097 its compose publishes; links without an address use it", async () => {
  const MUSIC = { name: "Catodi Music", appScheme: "catodi-music", port: 8097 };
  const music = createOnboarding({ id: { ...id, product: MUSIC }, access, settings, mail, files, log });
  const before = lines.length;
  await music.setup.announce();
  expect(JSON.parse(lines[before] ?? "{}")).toMatchObject({
    msg: `Set up Catodi Music: http://<this server's address>:8097/setup#code=${music.setup.code()}`,
    how: expect.stringContaining("once a browser opens Catodi Music"),
  });
  const none = { get: () => "" } as unknown as Settings;
  expect(linkBase(none, 8097)).toBe(`http://${hostname()}:8097`);
  expect(linkBase(none, 7787)).toBe(`http://${hostname()}:7787`);
});

test("setup link: CATODI_PUBLIC_URL sets the public URL, also over an old one; a bad one is refused with a reason", async () => {
  const other = createOnboarding({
    id,
    access,
    settings,
    mail,
    files,
    log,
    publicUrlEnv: "https://catodi.example.net/",
  });
  const before = lines.length;
  await other.setup.announce();
  expect(values["server.publicUrl"]).toBe("https://catodi.example.net");
  const msgs = lines.slice(before).map((l) => JSON.parse(l).msg);
  expect(msgs).toEqual([`Set up Catodi: https://catodi.example.net/setup#code=${other.setup.code()}`]);
  // A browser on the inner address changes nothing: the public one is known.
  other.setup.seen(new Request("http://10.0.0.5:7787/api/v1/auth/methods"));
  expect(lines.length).toBe(before + 1);

  // A domain change in compose wins over the stored URL (else every cookie write from the new origin is refused).
  values["server.publicUrl"] = "https://media.example.org";
  const mark = lines.length;
  await other.setup.announce();
  expect(values["server.publicUrl"]).toBe("https://catodi.example.net");
  expect(JSON.parse(lines[mark] ?? "{}").msg).toBe(
    "server.publicUrl follows CATODI_PUBLIC_URL: https://media.example.org -> https://catodi.example.net",
  );

  delete values["server.publicUrl"];
  const refusing = { ...settings, patch: async () => Promise.reject(new Error("invalid")) } as unknown as Settings;
  const bad = createOnboarding({ id, access, settings: refusing, mail, files, log, publicUrlEnv: "media.example.org" });
  const at = lines.length;
  await bad.setup.announce();
  const out = lines.slice(at).map((l) => JSON.parse(l));
  expect(out[0]).toMatchObject({ level: "error", msg: expect.stringContaining("CATODI_PUBLIC_URL must be") });
  expect(out[1].msg).toEndWith(`<this server's address>:7787/setup#code=${bad.setup.code()}`);
});

test("setup link: only a Host in this network may carry the code", () => {
  for (const h of [
    "nas",
    "catodi.local",
    "nas.lan",
    "box.home.arpa",
    "192.168.1.5",
    "10.0.0.5",
    "172.16.3.4",
    "127.0.0.1",
    "169.254.1.1",
    "[::1]",
    "[fd00::5]",
    "[fe80::1]",
  ])
    expect([h, localHost(h)]).toEqual([h, true]);
  for (const h of ["evil.example", "nas.home", "8.8.8.8", "172.32.0.1", "[2001:db8::1]", "x.local.evil.com", ""])
    expect([h, localHost(h)]).toEqual([h, false]);
});

test("loopback: a setup from these does not become the public URL (the TV's code screen would show it, APP-16)", () => {
  for (const h of ["127.0.0.1", "127.8.0.1", "localhost", "LOCALHOST", "[::1]", "::1"])
    expect([h, loopback(h)]).toEqual([h, true]);
  // As URL.hostname gives them: unspecified, IPv4-mapped, a trailing dot, a name under .localhost.
  for (const h of ["0.0.0.0", "[::]", "[::ffff:7f00:1]", "localhost.", "app.localhost"])
    expect([h, loopback(h)]).toEqual([h, true]);
  for (const h of [
    "192.168.1.5",
    "10.0.2.2",
    "nas.lan",
    "catodi.local",
    "[fd00::5]",
    "media.example.org",
    "",
    "0.0.0.1",
    "localhost.example.org",
    "[::2]",
  ])
    expect([h, loopback(h)]).toEqual([h, false]);
});

test("the setup page's origin: a plain http(s) scheme and host only", () => {
  const o = (origin?: string) =>
    pageOrigin(new Request("http://10.0.0.5:7787/api/v1/setup", { headers: origin ? { origin } : {} }));
  expect(o("https://Media.Example.org")).toBe("https://media.example.org");
  expect(o("http://192.168.1.5:7787")).toBe("http://192.168.1.5:7787");
  for (const bad of [undefined, "null", "file://", "https://a@b.example", "https://b.example/x", "ftp://b.example"])
    expect([bad, o(bad)]).toEqual([bad, null]);
});

test("server name: the set one, else the host name unless it is a container ID", () => {
  expect(serverName("Home", "Catodi", "d33dc2850a08")).toBe("Home");
  expect(serverName("", "Catodi", "d33dc2850a08")).toBe("Catodi");
  expect(serverName("", "Catodi Music", "d33dc2850a08")).toBe("Catodi Music");
  expect(serverName("", "Catodi", "d33dc2850a08".repeat(6).slice(0, 64))).toBe("Catodi");
  expect(serverName("", "Catodi", "localhost")).toBe("Catodi");
  expect(serverName("", "Catodi", "wohnzimmer-nas")).toBe("wohnzimmer-nas");
  expect(serverName("", "Catodi", "cafebabe")).toBe("cafebabe");
});

test("setup: the code is in one warning line; wrong codes look the same and are throttled; then an admin", async () => {
  await onboarding.setup.announce();
  const line = lines.findLast((l) => l.includes("Set up Catodi"));
  expect(line).toBeDefined();
  const code = line?.match(/#code=([0-9a-z]{8})/)?.[1] ?? "";
  expect(code).toBe(onboarding.setup.code() ?? "x");
  expect(lines.filter((l) => l.includes(code))).toHaveLength(1);
  // No public URL yet: the line says how to reach setup, and the first browser's host completes it, once.
  expect(JSON.parse(line ?? "{}")).toMatchObject({
    level: "warn",
    msg: `Set up Catodi: http://<this server's address>:7787/setup#code=${code}`,
    how: expect.stringContaining("CATODI_PUBLIC_URL"),
  });
  const before = lines.length;
  // A public or foreign Host (anyone can send one) never gets the code, and does not use up the one follow-up line.
  await call("GET", "/api/v1/auth/methods", { host: "evil.example" });
  await call("GET", "/api/v1/auth/methods", { host: "198.51.100.7:7787" });
  await call("GET", "/api/v1/auth/methods", { host: "[2001:db8::1]:7787" });
  await call("GET", "/api/v1/auth/methods", { host: "nas.home.example.org" });
  expect(lines.length).toBe(before);
  await call("GET", "/api/v1/auth/methods", { host: "nas.lan:7787", ip: "192.168.1.20" });
  onboarding.setup.seen(new Request("http://catodi.local:7787/api/v1/auth/methods"));
  expect(lines.slice(before).map((l) => JSON.parse(l))).toEqual([
    expect.objectContaining({ msg: `Set up Catodi: http://nas.lan:7787/setup#code=${code}`, from: "192.168.1.20" }),
  ]);

  const methods = await json(await call("GET", "/api/v1/auth/methods"));
  expect(methods.setupNeeded).toBe(true);
  // A character outside the code's alphabet (an O for a 0) is a wrong code too, not "something does not fit".
  const typo = await call("POST", "/api/v1/setup/folders", { body: { code: "OIL-U!" }, ip: "192.0.2.8" });
  expect([typo.status, (await json(typo)).code]).toEqual([401, "setup.code-invalid"]);
  const folders = await call("POST", "/api/v1/setup/folders", { body: { code: code.toUpperCase() } });
  expect(await json(folders)).toEqual({
    items: [{ path: "/media/de", language: "de", libraryId: null }],
    suggestions: [],
  });

  const wrong = code.replace(/./, (c) => (c === "0" ? "1" : "0"));
  const body = { code: wrong, name: "Anna", password: "a good password", language: "de", libraries: [], device: phone };
  for (let i = 0; i < 5; i++) {
    const res = await call("POST", "/api/v1/setup", { body, ip: "192.0.2.9" });
    expect([res.status, (await json(res)).code]).toEqual([401, "setup.code-invalid"]);
  }
  expect((await call("POST", "/api/v1/setup", { body, ip: "192.0.2.9" })).status).toBe(429);
  // The right code from that address waits too, or the throttle would not slow guessing at all.
  expect((await call("POST", "/api/v1/setup/folders", { body: { code }, ip: "192.0.2.9" })).status).toBe(429);

  const lib = { name: "Filme", language: "de", paths: ["/media/de"] };
  // Behind a reverse proxy (ADMIN-5): the request arrives on the inner http:// address; the browser's page is public.
  const res = await call("POST", "/api/v1/setup", {
    body: { ...body, code, libraries: [lib] },
    headers: { origin: "https://media.example.net" },
  });
  expect(res.status).toBe(200);
  const signed = await json(res);
  expect(signed.token).toMatch(/^ctk_s_/);
  expect(signed.me.role).toBe("admin");
  expect(signed.me.person.name).toBe("Anna");
  expect(libraries).toEqual([{ name: "Filme", by: signed.me.person.id }]);
  expect(values["server.publicUrl"]).toBe("https://media.example.net");
  expect(recorded.some((r) => r.kind.kind === "setup.completed")).toBe(true);
  expect(recorded.some((r) => r.kind.kind === "auth.signed-in" && r.params?.via === "setup")).toBe(true);

  // Done: every setup route answers 404 setup.done, the code included; a restart makes no new code.
  for (const [path, b] of [
    ["/api/v1/setup", { ...body, code }],
    ["/api/v1/setup/folders", { code }],
  ] as const) {
    const again = await call("POST", path, { body: b });
    expect([again.status, (await json(again)).code]).toEqual([404, "setup.done"]);
  }
  await onboarding.setup.announce();
  expect(onboarding.setup.code()).toBeUndefined();
  expect((await json(await call("GET", "/api/v1/auth/methods"))).setupNeeded).toBe(false);
});

// --- Invites ---

test("invites: the link holds the token once; inspect twice; accept makes the person and signs the device in", async () => {
  const admin = await person("admin");
  values["server.publicUrl"] = "https://media.example.org";
  const res = await call("POST", "/api/v1/invites", {
    token: admin.token,
    body: { role: "manager", flags: { download: false }, uses: 2, expiresInDays: 3 },
  });
  expect(res.status).toBe(201);
  const { invite, link } = await json(res);
  expect(link.url).toMatch(/^https:\/\/media\.example\.org\/join#t=[\w-]{43}$/);
  const token = link.url.split("#t=")[1];
  expect(invite).toMatchObject({ role: "manager", usesLeft: 2, createdBy: admin.id });
  expect(JSON.stringify(await json(await call("GET", "/api/v1/invites", { token: admin.token })))).not.toContain(token);

  for (let i = 0; i < 2; i++) {
    const preview = await json(await call("POST", "/api/v1/invites/inspect", { body: { token } }));
    expect(preview).toMatchObject({
      serverName: "Home",
      invitedBy: admin.name,
      role: "manager",
      passwordAllowed: true,
    });
  }
  const accept = (name: string, extra: object = {}) =>
    call("POST", "/api/v1/invites/accept", { body: { token, name, language: "it", device: tv, ...extra } });
  const joined = await json(await accept("Bruno", { password: "a good password" }));
  expect(joined.token).toMatch(/^ctk_s_/);
  expect(joined.me).toMatchObject({ role: "manager", person: { name: "Bruno", language: "it" } });
  expect(grants.get(joined.me.person.id)?.flags.download).toBe(false);
  expect(
    (await call("POST", "/api/v1/auth/password", { body: { name: "bruno", password: "a good password", device: tv } }))
      .status,
  ).toBe(200);
  // A taken name rolls the use back; then the second use, then the invite is spent.
  expect((await json(await accept("BRUNO"))).code).toBe("auth.name-taken");
  expect((await accept("Carla")).status).toBe(200);
  expect((await json(await accept("Dora"))).code).toBe("invite.invalid");
  expect((await json(await call("GET", "/api/v1/invites", { token: admin.token }))).items).toEqual([]);
});

test("invites: unknown, used, revoked and expired answer the same; a password is refused when the mode says no", async () => {
  const admin = await person("admin");
  const make = async (body: object = {}) =>
    ((await json(await call("POST", "/api/v1/invites", { token: admin.token, body }))) as J).link.url.split("#t=")[1];
  const revoked = await make();
  const inv = (await json(await call("GET", "/api/v1/invites", { token: admin.token }))).items.at(-1);
  expect((await call("DELETE", `/api/v1/invites/${inv.id}`, { token: admin.token })).status).toBe(204);
  const expired = await make({ expiresInDays: 1 });
  clock += 25 * 3600_000;
  const answers = [];
  for (const token of [revoked, expired, "x".repeat(43)]) {
    const res = await call("POST", "/api/v1/invites/inspect", { body: { token } });
    answers.push([res.status, (await json(res)).code]);
  }
  expect(answers).toEqual(Array(3).fill([404, "invite.invalid"]));

  values["auth.passwordMode"] = "admins";
  const t = await make();
  const res = await call("POST", "/api/v1/invites/accept", {
    body: { token: t, name: "Emil", language: "en", password: "a good password", device: tv },
  });
  expect((await json(res)).code).toBe("auth.password-off");
  // Without a password the same invite still works.
  expect(
    (await call("POST", "/api/v1/invites/accept", { body: { token: t, name: "Emil", language: "en", device: tv } }))
      .status,
  ).toBe(200);
  // Not for viewers.
  values["auth.passwordMode"] = "everyone";
  const viewer = await person();
  expect((await call("POST", "/api/v1/invites", { token: viewer.token, body: {} })).status).toBe(403);
});

// --- Device codes ---

test("device code: 8 digits; the phone sees the device, approves, the TV gets its session once", async () => {
  const anna = await person();
  const started = await json(await call("POST", "/api/v1/device-codes", { body: { device: tv } }));
  expect(started.code).toMatch(/^\d{8}$/);
  expect(started.pollToken).toMatch(/^ctk_d_/);
  expect(started.verificationUrl).toBe(`http://catodi.local:7787/approve-tv?code=${started.code}`);
  expect(started.intervalS).toBe(5);
  expect(Date.parse(started.expiresAt) - clock).toBe(10 * 60_000);
  const poll = async () =>
    json(await call("POST", "/api/v1/device-codes/poll", { body: { pollToken: started.pollToken } }));
  expect(await poll()).toEqual({ state: "pending" });
  // Lookups need a session.
  expect((await call("GET", `/api/v1/device-codes/${started.code}`)).status).toBe(401);
  expect(await json(await call("GET", `/api/v1/device-codes/${started.code}`, { token: anna.token }))).toMatchObject({
    name: "Living room TV",
    platform: "webos",
  });
  expect(
    (await call("POST", `/api/v1/device-codes/${started.code}/approve`, { token: anna.token, body: {} })).status,
  ).toBe(204);
  // Decided once.
  expect(
    (await json(await call("POST", `/api/v1/device-codes/${started.code}/deny`, { token: anna.token }))).code,
  ).toBe("device-code.invalid");
  const got = await poll();
  expect(got.state).toBe("approved");
  expect(got.signedIn.token).toMatch(/^ctk_s_/);
  expect(got.signedIn.me.person.id).toBe(anna.id);
  expect(await poll()).toEqual({ state: "expired" });
  const me = await json(await call("GET", "/api/v1/me", { token: got.signedIn.token }));
  expect(me.person.id).toBe(anna.id);
  const devices = await json(await call("GET", "/api/v1/me/devices", { token: anna.token }));
  expect(devices.items.map((d: { name: string }) => d.name)).toContain("Living room TV");
});

test("device code: denied, expired and unknown codes; the same answer for each lookup", async () => {
  const anna = await person();
  const a = await json(await call("POST", "/api/v1/device-codes", { body: { device: tv } }));
  await call("POST", `/api/v1/device-codes/${a.code}/deny`, { token: anna.token });
  expect(await json(await call("POST", "/api/v1/device-codes/poll", { body: { pollToken: a.pollToken } }))).toEqual({
    state: "denied",
  });
  const b = await json(await call("POST", "/api/v1/device-codes", { body: { device: tv } }));
  clock += 10 * 60_000;
  expect(await json(await call("POST", "/api/v1/device-codes/poll", { body: { pollToken: b.pollToken } }))).toEqual({
    state: "expired",
  });
  const answers = [];
  for (const code of [a.code, b.code, "00000000"]) {
    const res = await call("POST", `/api/v1/device-codes/${code}/approve`, { token: anna.token, body: {} });
    answers.push([res.status, (await json(res)).code]);
  }
  expect(answers).toEqual(Array(3).fill([404, "device-code.invalid"]));
});

test("device code limits: 10 starts a minute per address (IPv6 by /64), 20 lookups a minute per person", async () => {
  const start = (ip: string) => call("POST", "/api/v1/device-codes", { body: { device: tv }, ip });
  for (let i = 0; i < 10; i++) expect((await start(`2001:db8:1:2::${i + 1}`)).status).toBe(201);
  const over = await start("2001:db8:1:2:ffff::9");
  expect(over.status).toBe(429);
  expect(over.headers.get("retry-after")).toBeTruthy();
  expect((await start("2001:db8:1:3::1")).status).toBe(201);
  const anna = await person();
  for (let i = 0; i < 20; i++) await call("GET", "/api/v1/device-codes/00000000", { token: anna.token });
  expect((await call("GET", "/api/v1/device-codes/00000000", { token: anna.token })).status).toBe(429);
});

test("device code: at most 200 waiting; a new one pushes out the oldest; codes are 8 random digits", async () => {
  await db.db.delete(schema.deviceCode);
  const rows = Array.from({ length: 200 }, (_, i) => ({
    code: String(10_000_000 + i),
    pollHash: `h${i}`,
    deviceName: "TV",
    platform: "webos" as const,
    appVersion: "",
    createdAt: new Date(clock - 60_000 + i),
    expiresAt: new Date(clock + 60_000),
  }));
  await db.db.insert(schema.deviceCode).values(rows);
  expect((await call("POST", "/api/v1/device-codes", { body: { device: tv } })).status).toBe(201);
  const left = await db.db.select().from(schema.deviceCode);
  expect(left).toHaveLength(200);
  expect(left.some((r) => r.code === "10000000")).toBe(false);
  const seen = new Set(Array.from({ length: 2000 }, newCode));
  expect([...seen].every((c) => /^\d{8}$/.test(c))).toBe(true);
  expect(seen.size).toBeGreaterThan(1990);
});

// --- /link ---

const cookieOf = (res: Response) => res.headers.get("set-cookie")?.match(/catodi_link=([^;]+)/)?.[0] ?? "";
const csrfOf = async (res: Response) => (await res.text()).match(/name="csrf" value="([^"]+)"/)?.[1] ?? "";
const post = (path: string, cookie: string, body: Record<string, string>) =>
  call("POST", path, {
    cookie,
    body,
    // A browser's own form post carries its origin.
    headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://catodi.local:7787" },
  });

test("/link: strict headers, no code lookup before sign-in, password sign-in, confirm, CSRF-protected approve", async () => {
  const anna = await person();
  const tvCode = (
    await json(await call("POST", "/api/v1/device-codes", { body: { device: { ...tv, name: "<b>TV</b>" } } }))
  ).code;
  const first = await call("GET", `/link?code=${tvCode}`);
  expect(first.status).toBe(200);
  expect(first.headers.get("content-security-policy")).toBe(
    "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  for (const [h, v] of [
    ["x-frame-options", "DENY"],
    ["referrer-policy", "no-referrer"],
    ["cache-control", "no-store"],
    ["x-content-type-options", "nosniff"],
  ])
    expect(first.headers.get(h ?? "")).toBe(v ?? "");
  expect(first.headers.get("set-cookie")).toMatch(/catodi_link=[\w-]+; Max-Age=900; Path=\/; HttpOnly; SameSite=Lax/);
  const cookie = cookieOf(first);
  const html = await first.clone().text();
  expect(html).not.toContain("TV</b>");
  expect(html).not.toContain("<script");
  // Wrong CSRF: nothing happens.
  expect((await post("/link", cookie, { csrf: "nope", name: anna.name, password: "correct horse" })).status).toBe(400);
  const fresh = await call("GET", "/link", { headers: { "accept-language": "de-CH" } });
  expect(await fresh.clone().text()).toContain("Fernseher anmelden");
  const c2 = cookieOf(fresh);
  const csrf2 = await csrfOf(fresh);
  expect((await post("/link", c2, { csrf: csrf2, name: anna.name, password: "wrong" })).status).toBe(401);
  const signed = await post("/link", c2, {
    csrf: csrf2,
    code: `${tvCode.slice(0, 4)} ${tvCode.slice(4)}`,
    name: anna.name,
    password: "correct horse",
  });
  expect([signed.status, signed.headers.get("location")]).toEqual([303, "/link/confirm"]);
  const confirm = await call("GET", "/link/confirm", { cookie: c2 });
  const page = await confirm.text();
  expect(page).toContain("&lt;b&gt;TV&lt;/b&gt;");
  expect(page).toContain(anna.name);
  expect((await post("/link/approve", c2, { csrf: "bad" })).status).toBe(400);
  // The session died with the bad CSRF; start again with a session cookie: straight to confirm.
  const again = await call("GET", `/link?code=${tvCode}`, { cookie: `catodi_session=${anna.token}` });
  expect(again.headers.get("location")).toBe("/link/confirm");
  const c3 = cookieOf(again);
  const page3 = await call("GET", "/link/confirm", { cookie: c3 });
  const ok = await post("/link/approve", `${c3}; catodi_session=${anna.token}`, { csrf: await csrfOf(page3) });
  expect(ok.status).toBe(200);
  expect(await ok.text()).toContain("The other device signs in now");
  const [row] = await db.db.select().from(schema.deviceCode).where(eq(schema.deviceCode.code, tvCode));
  expect(row?.approvedBy).toBe(anna.id);
});

test("a name or password longer than any can be is refused like a wrong one, and the name throttle never keeps it", async () => {
  // Kept as a key, the sixth try would be throttled (429) for that name.
  for (let i = 0; i < 6; i++) {
    const page = await call("GET", "/link", { ip: `203.0.113.${i}` });
    const form = { csrf: await csrfOf(page), name: "x".repeat(101), password: "wrong" };
    expect((await post("/link", cookieOf(page), form)).status).toBe(401);
  }
});

test("/link/approve reads the session again: signed out or a kids profile since the page opened ends the link", async () => {
  const anna = await person();
  const open = async () => {
    const tvCode = (await json(await call("POST", "/api/v1/device-codes", { body: { device: tv } }))).code as string;
    const start = await call("GET", `/link?code=${tvCode}`, { cookie: `catodi_session=${anna.token}` });
    const c = cookieOf(start);
    const csrf = await csrfOf(await call("GET", "/link/confirm", { cookie: c }));
    return { tvCode, approve: (token: string) => post("/link/approve", `${c}; catodi_session=${token}`, { csrf }) };
  };
  const approvedBy = async (code: string) =>
    (await db.db.select().from(schema.deviceCode).where(eq(schema.deviceCode.code, code)))[0]?.approvedBy ?? null;

  const kids = await open();
  const real = (await json(await call("GET", "/api/v1/me", { token: anna.token }))) as Me;
  const me = spyOn(id, "resolveMe").mockResolvedValue({
    ...real,
    profile: { id: "pr_x", name: "Kid", kidsMaxAge: 7 },
  } as unknown as Me);
  try {
    const res = await kids.approve(anna.token);
    expect([res.status, await res.text()]).toEqual([400, expect.stringContaining("expired")]);
  } finally {
    me.mockRestore();
  }
  expect(await approvedBy(kids.tvCode)).toBeNull();

  const gone = await open();
  await call("POST", "/api/v1/auth/sign-out", { token: anna.token });
  expect((await gone.approve(anna.token)).status).toBe(400);
  expect(await approvedBy(gone.tvCode)).toBeNull();
});

test("/link: 5 failed lookups end the link session; blocked mode shows no password form", async () => {
  const anna = await person();
  const start = await call("GET", "/link");
  const cookie = cookieOf(start);
  const csrf = await csrfOf(start);
  await post("/link", cookie, { csrf, name: anna.name, password: "correct horse" });
  let last: Response | undefined;
  for (let i = 0; i < 5; i++) {
    await post("/link/confirm", cookie, { csrf, code: "00000000" });
    last = await call("GET", "/link/confirm", { cookie });
  }
  expect(last?.status).toBe(400);
  expect(await last?.text()).toContain("expired");
  values["auth.passwordMode"] = "blocked";
  expect(await (await call("GET", "/link")).text()).not.toContain('name="password"');
});

test("/link: cookieless visits hold at most MAX_LINK_SESSIONS link sessions, the oldest goes first", async () => {
  const cookie = cookieOf(await call("GET", "/link"));
  expect((await call("GET", "/link", { cookie })).headers.get("set-cookie")).toBeNull();
  // From many addresses: one address is held to 20 a minute.
  for (let i = 0; i < MAX_LINK_SESSIONS; i++) await call("GET", "/link", { ip: `198.51.100.${i % 250}` });
  expect((await call("GET", "/link", { cookie })).headers.get("set-cookie")).toContain("catodi_link=");
});

// --- Recovery ---

test("recovery mail: always 202; mails only a known person with an e-mail who may use a password", async () => {
  const anna = await person("viewer", "anna@example.org");
  const noMail = await person();
  const ask = async (who: string) => (await call("POST", "/api/v1/auth/recovery", { body: { name: who } })).status;
  expect(await ask(anna.name.toUpperCase())).toBe(202);
  expect(await ask("nobody")).toBe(202);
  expect(await ask(noMail.name)).toBe(202);
  await onboarding.recovery.settled();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ to: "anna@example.org", kind: "recovery", language: "de" });
  const token = sent[0]?.params.link.split("#t=")[1] ?? "";
  // Blocked mode and no mail: nothing goes out.
  values["auth.passwordMode"] = "blocked";
  expect(await ask(anna.name)).toBe(202);
  values["auth.passwordMode"] = "everyone";
  mailOn = false;
  expect(await ask(anna.name)).toBe(202);
  await onboarding.recovery.settled();
  expect(sent).toHaveLength(1);

  // Redeem with a new password: signs this device in, ends the others, works once.
  const redeem = (body: object) =>
    call("POST", "/api/v1/auth/recovery/redeem", { body: { token, device: phone, ...body } });
  const res = await redeem({ password: "brand new pass" });
  expect(res.status).toBe(200);
  expect((await json(res)).me.person.id).toBe(anna.id);
  expect((await call("GET", "/api/v1/me", { token: anna.token })).status).toBe(401);
  expect((await json(await redeem({}))).code).toBe("auth.recovery-invalid");
  expect(
    (await call("POST", "/api/v1/auth/password", { body: { name: anna.name, password: "brand new pass", device: tv } }))
      .status,
  ).toBe(200);
});

test("recovery mail: 3 an hour per person, silently; 5 requests an hour per address", async () => {
  const anna = await person("viewer", "anna@example.org");
  sent.length = 0;
  for (let i = 0; i < 4; i++)
    await call("POST", "/api/v1/auth/recovery", { body: { name: anna.name }, ip: `198.18.0.${i}` });
  await onboarding.recovery.settled();
  expect(sent).toHaveLength(3);
  for (let i = 0; i < 5; i++) await call("POST", "/api/v1/auth/recovery", { body: { name: "x" }, ip: "198.18.1.1" });
  expect((await call("POST", "/api/v1/auth/recovery", { body: { name: "x" }, ip: "198.18.1.1" })).status).toBe(429);
});

test("recovery mail: a forged Host header never reaches the mail; the answer comes before the work", async () => {
  const anna = await person("viewer", "anna@example.org");
  sent.length = 0;
  let release = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const realGet = access.get;
  access.get = async (pid: string) => {
    await gate;
    return realGet(pid);
  };
  const res = await call("POST", "/api/v1/auth/recovery", { body: { name: anna.name }, host: "evil.example" });
  // Answered while the lookup is still blocked: a known name costs no more than an unknown one.
  expect(res.status).toBe(202);
  expect(sent).toHaveLength(0);
  release();
  await onboarding.recovery.settled();
  access.get = realGet;
  expect(sent).toHaveLength(1);
  expect(sent[0]?.params.link).not.toContain("evil.example");
  values["server.publicUrl"] = "https://media.example.org";
  await call("POST", "/api/v1/auth/recovery", { body: { name: anna.name }, host: "evil.example" });
  await onboarding.recovery.settled();
  expect(sent[1]?.params.link).toStartWith("https://media.example.org/recover#t=");
});

test("admin recovery link: 24 hours, works in blocked mode, refuses a password the mode forbids, expires", async () => {
  const admin = await person("admin");
  const bob = await person();
  values["auth.passwordMode"] = "blocked";
  const link = await json(await call("POST", `/api/v1/users/${bob.id}/recovery-link`, { token: admin.token }));
  expect(Date.parse(link.expiresAt) - clock).toBe(24 * 3600_000);
  const token = link.url.split("#t=")[1];
  const redeem = (body: object = {}) =>
    call("POST", "/api/v1/auth/recovery/redeem", { body: { token, device: tv, ...body } });
  expect((await json(await redeem({ password: "brand new pass" }))).code).toBe("auth.password-off");
  const ok = await redeem();
  expect((await json(ok)).me.person.id).toBe(bob.id);
  // Bob's other device stays signed in without a password change.
  expect((await call("GET", "/api/v1/me", { token: bob.token })).status).toBe(200);
  const late = await json(await call("POST", `/api/v1/users/${bob.id}/recovery-link`, { token: admin.token }));
  clock += 24 * 3600_000;
  const res = await call("POST", "/api/v1/auth/recovery/redeem", {
    body: { token: late.url.split("#t=")[1], device: tv },
  });
  expect([res.status, (await json(res)).code]).toEqual([404, "auth.recovery-invalid"]);
  expect((await call("POST", `/api/v1/users/${bob.id}/recovery-link`, { token: bob.token })).status).toBe(403);
});

test("rule 1: setup, invite, device-code and recovery sessions get the same Me as a password session", async () => {
  const admin = await person("admin");
  const invite = await json(await call("POST", "/api/v1/invites", { token: admin.token, body: {} }));
  const joined = await json(
    await call("POST", "/api/v1/invites/accept", {
      body: {
        token: invite.link.url.split("#t=")[1],
        name: "Rule One",
        language: "en",
        password: "a good password",
        device: tv,
      },
    }),
  );
  const pid = joined.me.person.id;
  const tokens = [joined.token];
  tokens.push(
    (
      await json(
        await call("POST", "/api/v1/auth/password", {
          body: { name: "Rule One", password: "a good password", device: tv },
        }),
      )
    ).token,
  );
  const code = await json(await call("POST", "/api/v1/device-codes", { body: { device: tv } }));
  await call("POST", `/api/v1/device-codes/${code.code}/approve`, { token: tokens[0], body: {} });
  tokens.push(
    (await json(await call("POST", "/api/v1/device-codes/poll", { body: { pollToken: code.pollToken } }))).signedIn
      .token,
  );
  const link = await json(await call("POST", `/api/v1/users/${pid}/recovery-link`, { token: admin.token }));
  tokens.push(
    (
      await json(
        await call("POST", "/api/v1/auth/recovery/redeem", { body: { token: link.url.split("#t=")[1], device: tv } }),
      )
    ).token,
  );
  const mes = await Promise.all(
    tokens.map(async (t) => ({ ...(await json(await call("GET", "/api/v1/me", { token: t }))), deviceId: "" })),
  );
  for (const m of mes) expect(m).toEqual(mes[0] as J);
  const sessions = await db.db.select().from(schema.session).where(eq(schema.session.personId, pid));
  expect(sessions).toHaveLength(4);
  expect(Object.keys(sessions[0] ?? {})).not.toContain("via");
});

test("invites tool: a manager invite is Tier 2, a viewer invite and the rest are not", async () => {
  const tool = identityModule.mcpTools?.find((x) => x.name === "invites");
  const ctx = { log: createLogger("error", () => {}), agent: "ag_claude", person: "us_x" };
  const tier = async (input: object) => (await tool?.tier?.(input as never, ctx))?.tier ?? null;
  expect(await tier({ action: "create", role: "manager" })).toBe(2);
  expect(await tier({ action: "create", role: "viewer" })).toBeNull();
  expect(await tier({ action: "list" })).toBeNull();
});

test("ADMIN-25: a locked person gets no recovery mail, and a recovery link signs in but sets no password", async () => {
  const admin = await person("admin");
  const shared = await person("viewer", "demo@example.org");
  await db.db.update(schema.person).set({ locked: true }).where(eq(schema.person.id, shared.id));
  sent.length = 0;
  mailOn = true;
  await call("POST", "/api/v1/auth/recovery", { body: { name: shared.name } });
  await onboarding.recovery.settled();
  expect(sent).toHaveLength(0);
  const link = await json(await call("POST", `/api/v1/users/${shared.id}/recovery-link`, { token: admin.token }));
  const redeem = (body: object = {}) =>
    call("POST", "/api/v1/auth/recovery/redeem", { body: { token: link.url.split("#t=")[1], device: tv, ...body } });
  const refused = await redeem({ password: "taken over!" });
  expect([refused.status, (await json(refused)).code]).toEqual([403, "auth.account-locked"]);
  // Rolled back: the same link still signs a device in without a password, and nobody else is signed out.
  expect((await json(await redeem())).me.person.id).toBe(shared.id);
  expect((await call("GET", "/api/v1/me", { token: shared.token })).status).toBe(200);
});
