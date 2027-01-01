// Profiles against a real Postgres schema with the real identity core and an injected clock; access keeps its real
// `can` and `requireCan`, settings, audit and mail are fakes. Covers spec.md's Tests section and its rules.
import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { type Access, type AccessRow, can, requireCan } from "@catodi/access";
import type { Audit } from "@catodi/audit";
import * as identitySchema from "@catodi/identity";
import { createIdentity, mountIdentityRoutes, notePeer } from "@catodi/identity";
import { createLogger, kernelErrors, Problem, problemResponse } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createEvents, event } from "@catodi/kernel/events";
import type { Settings } from "@catodi/settings";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { mountProfileRoutes, profilesTool } from "./index.ts";
import { createProfiles } from "./profiles.ts";
import * as schema from "./schema.ts";

const CATODI = { name: "Catodi", appScheme: "catodi", port: 7787 };

const URL_ = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `w1_5_profiles_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = postgres(URL_, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const db = await openDb(URL_, { ...identitySchema, ...schema, event }, { searchPath: name, max: 4 });
let clock = Date.parse("2026-11-24T10:00:00Z");
const now = () => clock;
const log = createLogger("error", () => {});
const events = createEvents({ db, log, now });
await events.start({ timers: false });

const grants = new Map<string, AccessRow>();
const access: Access = {
  get: async (id) =>
    grants.get(id) ?? {
      role: "viewer",
      flags: { request: true, autoApprove: false, download: true, manageCollections: false },
      libraries: null,
      disabled: false,
    },
  can,
  requireCan,
  allowedScopes: () => [],
  set: async (_tx, id, change) => {
    grants.set(id, change);
    return change;
  },
  forget: async () => {},
  admins: async () => [],
  useIdentity: () => {},
};
const settings = {
  get: (key: string) => ({ "auth.passwordMode": "everyone", "auth.proxyTrusted": [], "server.publicUrl": "" })[key],
  secret: () => undefined,
} as unknown as Settings;
const kinds: string[] = [];
const audit: Audit = {
  record: async (_tx, e) => {
    e.kind.params.parse(e.params ?? {});
    kinds.push(e.kind.kind);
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
  proxySecretEnv: "",
  now,
});
const profiles = createProfiles({ db, identity: id, audit, now });
const app = new OpenAPIHono({
  defaultHook: (r) => {
    if (!r.success) throw new Problem(kernelErrors.invalidInput);
  },
});
app.onError((err) => problemResponse(err, log));
mountIdentityRoutes(app, id, (me) => access.requireCan(me, "admin"));
mountProfileRoutes(app, profiles, (req) => id.requireMe(req));

afterAll(async () => {
  await events.stop();
  await db.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
});

beforeEach(() => {
  clock += 60 * 60_000;
});

const tv = { name: "TV", platform: "webos", appVersion: "0.1.0" } as const;
let seq = 0;
/** A new person with two signed-in devices (bearer tokens). */
async function household(role: AccessRow["role"] = "viewer") {
  const pid = await db.db.transaction((tx) => id.createPerson(tx, { name: `Anna ${++seq}`, language: "de" }));
  grants.set(pid, { ...(await access.get(pid)), role });
  const a = await id.signIn(pid, tv, "", "password");
  const b = await id.signIn(pid, tv, "", "password");
  return { pid, a: a.token, b: b.token };
}

async function call(method: string, path: string, token: string, body?: unknown) {
  const req = new Request(`http://catodi.local${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  notePeer(req, "198.51.100.1");
  const res = await app.fetch(req);
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> & { code?: string } };
}

test("the first profile is made on first use: named after the person, grown-up, audio in their language", async () => {
  const h = await household();
  const r = await call("GET", "/api/v1/profiles", h.a);
  expect(r.status).toBe(200);
  const items = r.body.items as { name: string; kidsMaxAge: null; audioLanguages: string[]; hasPin: boolean }[];
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ name: `Anna ${seq}`, kidsMaxAge: null, audioLanguages: ["de"], hasPin: false });
  expect((await call("GET", "/api/v1/profiles", h.a)).body.items).toHaveLength(1);
});

test("language priority order round-trips", async () => {
  const h = await household();
  const made = await call("POST", "/api/v1/profiles", h.a, {
    name: "Films",
    audioLanguages: ["it", "en", "de"],
    subtitleLanguages: ["en", "it"],
    subtitleMode: "always",
    chips: ["it", "pt-BR"],
  });
  expect(made.status).toBe(201);
  const pr = made.body.id as string;
  const changed = await call("PATCH", `/api/v1/profiles/${pr}`, h.a, { audioLanguages: ["en", "it"] });
  expect(changed.body.audioLanguages).toEqual(["en", "it"]);
  expect(changed.body.subtitleLanguages).toEqual(["en", "it"]);
  expect(await profiles.languages(pr)).toEqual({
    audioLanguages: ["en", "it"],
    subtitleLanguages: ["en", "it"],
    subtitleMode: "always",
  });
  expect(changed.body.chips).toEqual(["it", "pt-BR"]);
  // What titles are shown in: everyone's own language (German here) and the profiles' audio, not the subtitles.
  expect((await profiles.textLanguages()).toSorted()).toEqual(["de", "en", "it"]);
});

test("selecting a profile affects only the calling session", async () => {
  const h = await household();
  const pr = (await call("POST", "/api/v1/profiles", h.a, { name: "Second" })).body.id as string;
  expect((await call("POST", `/api/v1/profiles/${pr}/select`, h.a, {})).status).toBe(200);
  const meA = await call("GET", "/api/v1/me", h.a);
  const meB = await call("GET", "/api/v1/me", h.b);
  expect((meA.body.profile as { id: string }).id).toBe(pr);
  expect(meB.body.profile).toBeNull();
  const me = await id.meBySession((meA.body as { deviceId: string }).deviceId);
  if (!me) throw new Error("no session");
  expect((await profiles.active(me)).id).toBe(pr);
});

test("a kids profile is refused on admin routes and cannot edit profiles", async () => {
  const h = await household("admin");
  expect((await call("GET", "/api/v1/users", h.a)).status).toBe(200);
  const kid = (await call("POST", "/api/v1/profiles", h.a, { name: "Kid", kidsMaxAge: 6 })).body.id as string;
  await call("POST", `/api/v1/profiles/${kid}/select`, h.a, {});
  const refused = await call("GET", "/api/v1/users", h.a);
  expect(refused).toMatchObject({ status: 403, body: { code: "access.kids-profile" } });
  expect((await call("POST", "/api/v1/profiles", h.a, { name: "Sneaky" })).body.code).toBe("access.kids-profile");
  expect((await call("PATCH", `/api/v1/profiles/${kid}`, h.a, { kidsMaxAge: null })).body.code).toBe(
    "access.kids-profile",
  );
  // The other device stays grown-up.
  expect((await call("GET", "/api/v1/users", h.b)).status).toBe(200);
});

test("subtitle look: medium with a box by default; a kids profile changes only its own look", async () => {
  const h = await household();
  const first = ((await call("GET", "/api/v1/profiles", h.a)).body.items as { id: string }[])[0];
  expect(first).toMatchObject({ subtitleSize: "m", subtitleBox: true });
  const kid = (await call("POST", "/api/v1/profiles", h.a, { name: "Kid", kidsMaxAge: 6 })).body.id as string;
  const other = (await call("POST", "/api/v1/profiles", h.a, { name: "Other", kidsMaxAge: 6 })).body.id as string;
  await call("POST", `/api/v1/profiles/${kid}/select`, h.a, {});
  const look = await call("PATCH", `/api/v1/profiles/${kid}`, h.a, { subtitleSize: "l", subtitleBox: false });
  expect(look.body).toMatchObject({ subtitleSize: "l", subtitleBox: false });
  const refused = (body: object, pr = kid) => call("PATCH", `/api/v1/profiles/${pr}`, h.a, body);
  expect((await refused({ subtitleSize: "s", name: "Big" })).body.code).toBe("access.kids-profile");
  expect((await refused({ subtitleSize: "s" }, other)).body.code).toBe("access.kids-profile");
  expect((await refused({ subtitleSize: "xl" })).status).toBe(400);
});

test("changing kidsMaxAge or deleting updates every session that has the profile active", async () => {
  const h = await household("admin");
  const pr = (await call("POST", "/api/v1/profiles", h.a, { name: "Later kid" })).body.id as string;
  await call("POST", `/api/v1/profiles/${pr}/select`, h.a, {});
  expect((await call("PATCH", `/api/v1/profiles/${pr}`, h.b, { kidsMaxAge: 12 })).status).toBe(200);
  expect((await call("GET", "/api/v1/users", h.a)).body.code).toBe("access.kids-profile");
  expect((await call("DELETE", `/api/v1/profiles/${pr}`, h.b)).status).toBe(204);
  const me = await call("GET", "/api/v1/me", h.a);
  expect(me.body.profile).toBeNull();
  expect((await call("GET", "/api/v1/users", h.a)).status).toBe(200);
  expect(kinds).toContain("profile.deleted");
});

test("PIN: required, wrong, throttled after 5 wrong per 15 minutes, never a lock", async () => {
  const h = await household();
  const pr = (await call("POST", "/api/v1/profiles", h.a, { name: "Dad", pin: "1234" })).body;
  expect(pr.hasPin).toBe(true);
  const sel = (pin?: string) => call("POST", `/api/v1/profiles/${pr.id}/select`, h.b, pin ? { pin } : {});
  expect((await sel()).body.code).toBe("profiles.pin-required");
  for (let i = 0; i < 5; i++) expect((await sel("0000")).body.code).toBe("profiles.pin-wrong");
  expect(await sel("1234")).toMatchObject({ status: 429, body: { code: "profiles.pin-throttled" } });
  clock += 15 * 60_000;
  expect((await sel("1234")).status).toBe(200);
});

test("ADMIN-25: a locked (shared) account creates, changes and deletes no profile; an unlocked one may", async () => {
  const h = await household();
  const pr = (await call("POST", "/api/v1/profiles", h.a, { name: "Shared", pin: "1234" })).body.id as string;
  const other = (await call("POST", "/api/v1/profiles", h.a, { name: "Other" })).body.id as string;
  await db.db.update(identitySchema.person).set({ locked: true }).where(eq(identitySchema.person.id, h.pid));
  const refused = await call("POST", "/api/v1/profiles", h.a, { name: "Mine" });
  expect([refused.status, refused.body.code]).toEqual([403, "auth.account-locked"]);
  for (const change of [{ pin: "9999" }, { pin: null }, { name: "Renamed" }, { subtitleSize: "l" }])
    expect((await call("PATCH", `/api/v1/profiles/${pr}`, h.a, change)).body.code).toBe("auth.account-locked");
  expect((await call("DELETE", `/api/v1/profiles/${other}`, h.a)).body?.code).toBe("auth.account-locked");
  await db.db.update(identitySchema.person).set({ locked: false }).where(eq(identitySchema.person.id, h.pid));
  expect((await call("PATCH", `/api/v1/profiles/${pr}`, h.a, { name: "Renamed" })).body.name).toBe("Renamed");
  expect((await call("DELETE", `/api/v1/profiles/${other}`, h.a)).status).toBe(204);
});

test("PIN: a parallel burst of wrong PINs is throttled too, at most 5 verifies", async () => {
  const h = await household();
  const pr = (await call("POST", "/api/v1/profiles", h.a, { name: "Mum", pin: "1234" })).body;
  const verify = spyOn(Bun.password, "verify");
  try {
    const tries = ["0000", "0001", "0002", "0003", "0004", "0005", "0006", "0007"];
    const res = await Promise.all(tries.map((pin) => call("POST", `/api/v1/profiles/${pr.id}/select`, h.b, { pin })));
    expect(res.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(1);
    expect(res.some((r) => r.status === 200)).toBe(false);
    expect(verify.mock.calls.length).toBeLessThanOrEqual(5);
  } finally {
    verify.mockRestore();
  }
});

test("kids profiles hold no PIN; switching to kids drops it", async () => {
  const h = await household();
  const bad = await call("POST", "/api/v1/profiles", h.a, { name: "Kid", kidsMaxAge: 0, pin: "1234" });
  expect(bad.body.code).toBe(kernelErrors.invalidInput.code);
  const pr = (await call("POST", "/api/v1/profiles", h.a, { name: "Kid", pin: "1234" })).body.id as string;
  expect((await call("PATCH", `/api/v1/profiles/${pr}`, h.a, { kidsMaxAge: 6 })).body.hasPin).toBe(false);
});

test("the first profile stays grown-up; the last cannot be deleted; at most 8; names unique", async () => {
  const h = await household();
  const first = ((await call("GET", "/api/v1/profiles", h.a)).body.items as { id: string }[])[0]?.id;
  expect((await call("PATCH", `/api/v1/profiles/${first}`, h.a, { kidsMaxAge: 6 })).body.code).toBe(
    "profiles.first-grown-up",
  );
  expect((await call("DELETE", `/api/v1/profiles/${first}`, h.a)).body.code).toBe("profiles.last");
  const kid = (await call("POST", "/api/v1/profiles", h.a, { name: "Kid", kidsMaxAge: 6 })).body.id as string;
  expect((await call("DELETE", `/api/v1/profiles/${first}`, h.a)).body.code).toBe("profiles.first-grown-up");
  expect((await call("POST", "/api/v1/profiles", h.a, { name: "kid" })).body.code).toBe("profiles.name-taken");
  for (let i = 3; i <= 8; i++)
    expect((await call("POST", "/api/v1/profiles", h.a, { name: `P${i}` })).status).toBe(201);
  expect((await call("POST", "/api/v1/profiles", h.a, { name: "P9" })).body.code).toBe("profiles.too-many");
  expect((await call("DELETE", `/api/v1/profiles/${kid}`, h.a)).status).toBe(204);
});

test("someone else's profile is not found", async () => {
  const a = await household();
  const b = await household();
  const pr = (await call("POST", "/api/v1/profiles", a.a, { name: "Mine" })).body.id as string;
  expect((await call("POST", `/api/v1/profiles/${pr}/select`, b.a, {})).body.code).toBe("profiles.not-found");
  expect((await call("DELETE", `/api/v1/profiles/${pr}`, b.a)).body.code).toBe("profiles.not-found");
});

// "Open this profile on this device" (D20). The clients read the default after sign-in and select it: no picker, but a
// profile with a PIN still asks for it, because selecting it does.
const KEY = "dev-key-0123456789abcdef";
const defaults = async (token: string) =>
  (await call("GET", "/api/v1/profiles/device-defaults", token)).body.items as { device: string; profileId: string }[];

test("device default: set, read back after a new sign-in, selected without the picker", async () => {
  const h = await household();
  const pr = (await call("POST", "/api/v1/profiles", h.a, { name: "Sofa" })).body.id as string;
  const put = await call("PUT", `/api/v1/profiles/device-defaults/${KEY}`, h.a, {
    profileId: pr,
    deviceName: "Wohnzimmer-Fernseher mit sehr langem Namen",
  });
  expect(put).toMatchObject({ status: 200, body: { device: KEY, profileId: pr } });
  // Signing out ends the session, never the device's default: a fresh session of the same person finds it.
  const fresh = await id.signIn(h.pid, tv, "", "password");
  const mine = (await defaults(fresh.token)).find((d) => d.device === KEY);
  expect(mine?.profileId).toBe(pr);
  expect((await call("POST", `/api/v1/profiles/${pr}/select`, fresh.token, {})).status).toBe(200);
  // Changing it replaces the row; clearing it makes the device ask again; clearing twice is fine.
  const first = ((await call("GET", "/api/v1/profiles", h.a)).body.items as { id: string }[])[0]?.id as string;
  await call("PUT", `/api/v1/profiles/device-defaults/${KEY}`, h.a, { profileId: first, deviceName: "TV" });
  expect(await defaults(h.a)).toEqual([expect.objectContaining({ device: KEY, profileId: first })]);
  expect((await call("DELETE", `/api/v1/profiles/device-defaults/${KEY}`, h.a)).status).toBe(204);
  expect((await call("DELETE", `/api/v1/profiles/device-defaults/${KEY}`, h.a)).status).toBe(204);
  expect(await defaults(h.a)).toEqual([]);
});

test("device default: a profile with a PIN still asks for it", async () => {
  const h = await household();
  const pr = (await call("POST", "/api/v1/profiles", h.a, { name: "Papa", pin: "4711" })).body.id as string;
  await call("PUT", `/api/v1/profiles/device-defaults/${KEY}`, h.a, { profileId: pr, deviceName: "Laptop" });
  const fresh = await id.signIn(h.pid, tv, "", "password");
  expect((await defaults(fresh.token))[0]?.profileId).toBe(pr);
  expect((await call("POST", `/api/v1/profiles/${pr}/select`, fresh.token, {})).body.code).toBe(
    "profiles.pin-required",
  );
  expect((await call("POST", `/api/v1/profiles/${pr}/select`, fresh.token, { pin: "4711" })).status).toBe(200);
});

test("device default: cleared when the profile is deleted", async () => {
  const h = await household();
  const pr = (await call("POST", "/api/v1/profiles", h.a, { name: "Gast" })).body.id as string;
  await call("PUT", `/api/v1/profiles/device-defaults/${KEY}`, h.a, { profileId: pr, deviceName: "Tablet" });
  expect(await defaults(h.a)).toHaveLength(1);
  expect((await call("DELETE", `/api/v1/profiles/${pr}`, h.a)).status).toBe(204);
  expect(await defaults(h.a)).toEqual([]);
});

test("device default: own profiles only, grown-ups only, keys and names checked, per person", async () => {
  const a = await household();
  const b = await household();
  const theirs = (await call("POST", "/api/v1/profiles", b.a, { name: "Theirs" })).body.id as string;
  const put = (token: string, body: unknown, key = KEY) =>
    call("PUT", `/api/v1/profiles/device-defaults/${key}`, token, body);
  expect((await put(a.a, { profileId: theirs, deviceName: "TV" })).body.code).toBe("profiles.not-found");
  const kid = (await call("POST", "/api/v1/profiles", a.a, { name: "Kind", kidsMaxAge: 6 })).body.id as string;
  expect((await put(a.a, { profileId: kid, deviceName: "Kindertablet" })).status).toBe(200);
  await call("POST", `/api/v1/profiles/${kid}/select`, a.b, {});
  const first = ((await call("GET", "/api/v1/profiles", a.b)).body.items as { id: string }[])[0]?.id;
  // The kids tablet cannot switch itself to a grown-up profile, nor clear its default.
  expect((await put(a.b, { profileId: first, deviceName: "Kindertablet" })).body.code).toBe("access.kids-profile");
  expect((await call("DELETE", `/api/v1/profiles/device-defaults/${KEY}`, a.b)).body.code).toBe("access.kids-profile");
  expect((await put(a.a, { profileId: kid, deviceName: "TV" }, "short")).body.code).toBe(
    kernelErrors.invalidInput.code,
  );
  expect((await put(a.a, { profileId: kid, deviceName: "  " })).body.code).toBe(kernelErrors.invalidInput.code);
  // The same key under another person is that person's own row.
  expect(await defaults(b.a)).toEqual([]);
});

test("MCP profiles: list, change a listed device, clear it; an unknown device is refused", async () => {
  const h = await household();
  const pr = (await call("POST", "/api/v1/profiles", h.a, { name: "Kino" })).body.id as string;
  const listed = (await profilesTool(profiles, { action: "list" }, h.pid)) as {
    profiles: { id: string }[];
    deviceDefaults: unknown[];
  };
  expect(listed.profiles).toHaveLength(2);
  expect(listed.deviceDefaults).toEqual([]);
  const set = { action: "set_device_default" as const, device: KEY, profileId: pr };
  await expect(profilesTool(profiles, set, h.pid)).rejects.toMatchObject({ def: kernelErrors.invalidInput });
  await call("PUT", `/api/v1/profiles/device-defaults/${KEY}`, h.a, {
    profileId: listed.profiles[0]?.id,
    deviceName: "Firefox on Linux",
  });
  expect(await profilesTool(profiles, set, h.pid)).toMatchObject({ profileId: pr, deviceName: "Firefox on Linux" });
  expect(await profilesTool(profiles, { action: "clear_device_default", device: KEY }, h.pid)).toEqual({
    cleared: true,
  });
  expect(await defaults(h.a)).toEqual([]);
});
