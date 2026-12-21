// TOTP and recovery codes (auth spec §18, tests listed there): RFC 6238 vectors, the ±1 window, a code works once,
// enrolment expiry, recovery codes once each, stepUp at 9 and 11 minutes, the password sign-in, mailed recovery and
// /link surfaces with right, wrong and missing codes, rule 7, the admin reset (Tier 2, access.self) and a fresh
// database. Real Postgres schema and an injected clock; access, settings, audit, mail and files are fakes.
import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { type Access, type AccessRow, accessErrors } from "@catodi/access";
import type { ActivityEntry, Audit } from "@catodi/audit";
import type { Files } from "@catodi/files";
import { createLogger, kernelErrors, Problem, problemResponse } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createEvents, event } from "@catodi/kernel/events";
import type { MailMessage } from "@catodi/mail";
import type { Settings } from "@catodi/settings";
import { createTokenbox } from "@catodi/tokenbox";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { createIdentity, type Me } from "../identity.ts";
import { createOnboarding, identityModule, mountOnboarding } from "../index.ts";
import { mountIdentityRoutes } from "../routes.ts";
import * as schema from "../schema.ts";
import { notePeer } from "../throttle.ts";
import { base32, fromBase32, hotp, matchStep, otpauthUrl, recoveryCode, recoveryHash, STEP_S, stepAt } from "./totp.ts";

const CATODI = { name: "Catodi", appScheme: "catodi", port: 7787 };

// --- Pure: RFC 6238 appendix B and the helpers ---

test("RFC 6238 appendix B SHA-1 vectors (8 digits), and the 6-digit truncation used here", () => {
  const key = new TextEncoder().encode("12345678901234567890");
  const vectors: [number, string][] = [
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ];
  for (const [t, code] of vectors) {
    expect(hotp(key, stepAt(t * 1000), 8)).toBe(code);
    expect(hotp(key, stepAt(t * 1000))).toBe(code.slice(2));
  }
});

test("RFC 4226 appendix D HOTP values", () => {
  const key = new TextEncoder().encode("12345678901234567890");
  const want = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
  for (const [i, code] of want.entries()) expect(hotp(key, i)).toBe(code);
});

test("base32 is RFC 4648 (test vectors of §10, without padding) and round-trips a secret", () => {
  const enc = (s: string) => base32(new TextEncoder().encode(s));
  expect([enc("f"), enc("fo"), enc("foo"), enc("foob"), enc("fooba"), enc("foobar")]).toEqual([
    "MY",
    "MZXQ",
    "MZXW6",
    "MZXW6YQ",
    "MZXW6YTB",
    "MZXW6YTBOI",
  ]);
  const secret = crypto.getRandomValues(new Uint8Array(20));
  expect(base32(secret)).toHaveLength(32);
  expect(fromBase32(base32(secret))).toEqual(secret);
});

test("matchStep: the current step ±1, not ±2; only steps newer than the last spent one; digits only", () => {
  const key = crypto.getRandomValues(new Uint8Array(20));
  const t = Date.parse("2026-11-24T10:00:10Z");
  const s = stepAt(t);
  for (const d of [-1, 0, 1]) expect(matchStep(key, hotp(key, s + d), t, null)).toBe(s + d);
  for (const d of [-2, 2]) expect(matchStep(key, hotp(key, s + d), t, null)).toBeNull();
  expect(matchStep(key, hotp(key, s), t, s)).toBeNull();
  expect(matchStep(key, hotp(key, s + 1), t, s)).toBe(s + 1);
  expect(matchStep(key, "12345a", t, null)).toBeNull();
});

test("recovery codes: xxxxx-xxxxx in lowercase Crockford base32; the hash ignores case and spaces around", () => {
  const codes = new Set(Array.from({ length: 50 }, recoveryCode));
  expect(codes.size).toBe(50);
  for (const c of codes) expect(c).toMatch(/^[0-9a-hjkmnp-tv-z]{5}-[0-9a-hjkmnp-tv-z]{5}$/);
  expect(recoveryHash(" ABCDE-12345 ")).toBe(recoveryHash("abcde-12345"));
});

// --- Against Postgres ---

const URL_ = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `w5_3_totp_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = postgres(URL_, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const db = await openDb(URL_, { ...schema, event }, { searchPath: name, max: 4 });
let clock = Date.parse("2026-11-24T10:00:00Z");
const now = () => clock;
const log = createLogger("error", () => {});
const events = createEvents({ db, log, now });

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
  useIdentity: () => {},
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
} as unknown as Settings;
const recorded: ActivityEntry[] = [];
const audit = {
  record: async (_tx: unknown, entry: ActivityEntry) => {
    entry.kind.params.parse(entry.params ?? {});
    recorded.push(entry);
  },
  adminWith: () => {},
  namesWith: () => {},
} as unknown as Audit;
const sent: MailMessage[] = [];
const mail = { configured: () => true, send: async (m: MailMessage) => void sent.push(m) };
const files = {} as Files;
const tokenbox = createTokenbox(Buffer.alloc(32, 7));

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
  tokenbox,
});
const onboarding = createOnboarding({ id, access, settings, mail, files, log });
const app = new OpenAPIHono({
  defaultHook: (r) => {
    if (!r.success) throw new Problem(kernelErrors.invalidInput);
  },
});
app.onError((err) => problemResponse(err, log));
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
});

type Call = { body?: unknown; token?: string; cookie?: string; ip?: string; headers?: Record<string, string> };
async function call(method: string, path: string, o: Call = {}) {
  const form = o.headers?.["content-type"] === "application/x-www-form-urlencoded";
  const req = new Request(`http://catodi.local:7787${path}`, {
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
const code = async (res: Response) => (await json(res)).code as string;
const phone = { name: "Phone", platform: "ios", appVersion: "0.1.0" } as const;
const PW = "correct horse";
const MIN = 60_000;

const signIn = (who: string, extra: object = {}, o: Call = {}) =>
  call("POST", "/api/v1/auth/password", { body: { name: who, password: PW, device: phone, ...extra }, ...o });

let n = 0;
/** A person with a password, signed in on a phone (a fresh session). */
async function person(role: AccessRow["role"] = "viewer", email: string | null = null) {
  const pname = `Totp ${++n}`;
  const pid = await db.db.transaction(async (tx) => {
    const pid = await id.createPerson(tx, { name: pname, language: "en", email });
    await id.setPassword(tx, pid, PW);
    return pid;
  });
  grants.set(pid, { ...defaults, role });
  const token = (await json(await signIn(pname))).token as string;
  return { id: pid, name: pname, token, key: new Uint8Array() as Uint8Array };
}
type P = Awaited<ReturnType<typeof person>>;
/** The code of the step `ahead` steps from now (the clock moves a step on first, so the last one is not reused). */
const nextCode = (p: P) => {
  clock += STEP_S * 1000;
  return hotp(p.key, stepAt(clock));
};

/** Turns TOTP on for `p` from its fresh session; returns the recovery codes. */
async function turnOn(p: P): Promise<string[]> {
  const started = await json(await call("POST", "/api/v1/me/totp", { token: p.token, body: {} }));
  p.key = fromBase32(started.secret);
  const res = await call("POST", "/api/v1/me/totp/confirm", { token: p.token, body: { code: nextCode(p) } });
  expect(res.status).toBe(200);
  return (await json(res)).codes;
}

test("otpauth URL: the product is issuer and label prefix, both encoded, so Music shows as Catodi Music: <name>", () => {
  expect(otpauthUrl("Catodi", "Anna", "ABC")).toBe("otpauth://totp/Catodi:Anna?secret=ABC&issuer=Catodi");
  expect(otpauthUrl("Catodi Music", "Anna B", "ABC")).toBe(
    "otpauth://totp/Catodi%20Music:Anna%20B?secret=ABC&issuer=Catodi%20Music",
  );
  // A colon, ampersand or question mark in a name cannot end the label or add a parameter.
  const url = new URL(otpauthUrl("Catodi Music", "a:b&issuer=X?y", "ABC"));
  expect(url.searchParams.get("issuer")).toBe("Catodi Music");
  expect(url.searchParams.getAll("issuer")).toHaveLength(1);
  expect(decodeURIComponent(url.pathname.slice(1))).toBe("Catodi Music:a:b&issuer=X?y");
});

test("fresh database: nobody has TOTP; Me and the user list say so", async () => {
  const p = await person("admin");
  expect((await json(await call("GET", "/api/v1/me", { token: p.token }))).totp).toEqual({
    on: false,
    recoveryCodesLeft: 0,
  });
  expect((await json(await call("GET", `/api/v1/users/${p.id}`, { token: p.token }))).totp).toBe(false);
});

test("enrolment: secret and otpauth URL shown once, sealed at rest; the first right code turns it on with 10 codes", async () => {
  const p = await person();
  const res = await call("POST", "/api/v1/me/totp", { token: p.token, body: {} });
  expect(res.status).toBe(201);
  const e = await json(res);
  expect(e.secret).toMatch(/^[A-Z2-7]{32}$/);
  expect(e.otpauthUrl).toBe(`otpauth://totp/Catodi:${encodeURIComponent(p.name)}?secret=${e.secret}&issuer=Catodi`);
  const [row] = await db.db.select().from(schema.totp).where(eq(schema.totp.personId, p.id));
  expect(JSON.stringify(row)).not.toContain(e.secret);
  p.key = fromBase32(e.secret);
  // A wrong code is refused and TOTP stays off.
  const wrong = hotp(p.key, stepAt(clock) + 5);
  expect(await code(await call("POST", "/api/v1/me/totp/confirm", { token: p.token, body: { code: wrong } }))).toBe(
    "auth.totp-invalid",
  );
  const ok = await call("POST", "/api/v1/me/totp/confirm", { token: p.token, body: { code: nextCode(p) } });
  const codes = (await json(ok)).codes as string[];
  expect(new Set(codes).size).toBe(10);
  expect(recorded.at(-1)?.kind.kind).toBe("totp.turned-on");
  expect((await json(await call("GET", "/api/v1/me", { token: p.token }))).totp).toEqual({
    on: true,
    recoveryCodesLeft: 10,
  });
  // Starting again while on: auth.totp-on. Confirming again: auth.totp-on too.
  expect(await code(await call("POST", "/api/v1/me/totp", { token: p.token, body: {} }))).toBe("auth.totp-on");
});

test("enrolment expires after 10 minutes; confirm without a start is totp-not-started", async () => {
  const p = await person();
  const body = { code: "123456" };
  expect(await code(await call("POST", "/api/v1/me/totp/confirm", { token: p.token, body }))).toBe(
    "auth.totp-not-started",
  );
  const e = await json(await call("POST", "/api/v1/me/totp", { token: p.token, body: {} }));
  clock += 10 * MIN + 1000;
  const late = hotp(fromBase32(e.secret), stepAt(clock));
  expect(await code(await call("POST", "/api/v1/me/totp/confirm", { token: p.token, body: { code: late } }))).toBe(
    "auth.totp-not-started",
  );
});

test("password sign-in: missing code is totp-required, wrong is totp-invalid, right signs in once per step", async () => {
  const p = await person();
  await turnOn(p);
  expect([(await signIn(p.name)).status, await code(await signIn(p.name))]).toEqual([401, "auth.totp-required"]);
  expect(await code(await signIn(p.name, { totpCode: "000000" }))).toBe("auth.totp-invalid");
  const c = nextCode(p);
  expect((await signIn(p.name, { totpCode: c })).status).toBe(200);
  // The same code again, even within its window: spent.
  expect(await code(await signIn(p.name, { totpCode: c }))).toBe("auth.totp-invalid");
  // An older step than the spent one fails too; the next step works.
  expect(await code(await signIn(p.name, { totpCode: hotp(p.key, stepAt(clock) - 1) }))).toBe("auth.totp-invalid");
  expect((await signIn(p.name, { totpCode: nextCode(p) })).status).toBe(200);
  // ±2 steps never work.
  clock += STEP_S * 1000;
  expect(await code(await signIn(p.name, { totpCode: hotp(p.key, stepAt(clock) + 2) }))).toBe("auth.totp-invalid");
});

test("rule 7 holds first: a wrong password of a person with TOTP answers exactly like an unknown name", async () => {
  const p = await person();
  await turnOn(p);
  const shape = async (res: Response) => ({ status: res.status, body: await res.text() });
  const wrong = await shape(
    await call("POST", "/api/v1/auth/password", { body: { name: p.name, password: "nope nope", device: phone } }),
  );
  const unknown = await shape(
    await call("POST", "/api/v1/auth/password", {
      body: { name: "Nobody here", password: "nope nope", device: phone },
    }),
  );
  expect(wrong).toEqual(unknown);
  expect(JSON.parse(wrong.body).code).toBe("auth.sign-in-failed");
  // A wrong password with a right code still fails as a password failure; the code is not spent.
  const c = nextCode(p);
  const res = await call("POST", "/api/v1/auth/password", {
    body: { name: p.name, password: "nope nope", device: phone, totpCode: c },
  });
  expect(await code(res)).toBe("auth.sign-in-failed");
  expect((await signIn(p.name, { totpCode: c })).status).toBe(200);
  // Same work on both paths, counted (deterministic, so an extra query or hash on one path fails here whatever the
  // runner's load): one argon2id verify and the same database round trips.
  const work = async (who: string) => {
    clock += 61_000;
    const queries = spyOn(db.sql, "unsafe");
    const hashes = spyOn(Bun.password, "verify");
    try {
      await call("POST", "/api/v1/auth/password", { body: { name: who, password: "wrong password", device: phone } });
      // The event bus polls in the background; its reads are not sign-in work.
      const own = queries.mock.calls.filter(([q]) => !String(q).includes('from "event"'));
      return { queries: own.length, hashes: hashes.mock.calls.length };
    } finally {
      queries.mockRestore();
      hashes.mockRestore();
    }
  };
  const unknownWork = await work("Nobody At All");
  expect(unknownWork.hashes).toBe(1);
  expect(unknownWork.queries).toBeGreaterThan(0);
  expect(await work(p.name)).toEqual(unknownWork);
}, 120_000);

// Wall-clock timing on a shared CI runner fails now and then; the counted work above already catches a second hash
// or query on one path, so the timing runs in the local check only.
test.skipIf(!process.env.CATODI_LOCAL_CHECK)(
  "rule 7 timing with TOTP: a wrong password takes as long as an unknown name [local]",
  async () => {
    const p = await person();
    await turnOn(p);
    // Timing: wrong-password tries for the person with TOTP and for an unknown name, measured in adjacent pairs with
    // the order alternating, so load on a shared runner hits both alike; the median paired difference stays within
    // 20 % of the median try. A second hash on one path doubles it.
    const time = async (who: string) => {
      clock += 61_000;
      const t0 = performance.now();
      await call("POST", "/api/v1/auth/password", {
        body: { name: who, password: "wrong password", device: phone },
        ip: "192.0.2.88",
      });
      return performance.now() - t0;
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

test("recovery codes: each works once at sign-in, Me counts them down; renewing voids the old set", async () => {
  const p = await person();
  const codes = await turnOn(p);
  const [a = "", b = ""] = codes;
  expect((await signIn(p.name, { recoveryCode: ` ${a.toUpperCase()} ` })).status).toBe(200);
  expect(await code(await signIn(p.name, { recoveryCode: a }))).toBe("auth.totp-invalid");
  expect(recorded.some((r) => r.kind.kind === "totp.recovery-used" && r.subject === p.id)).toBe(true);
  expect((await json(await call("GET", "/api/v1/me", { token: p.token }))).totp.recoveryCodesLeft).toBe(9);
  // Renew (step-up: the phone's session is older than 10 minutes now, so a code).
  clock += 11 * MIN;
  expect(await code(await call("POST", "/api/v1/me/totp/recovery-codes", { token: p.token, body: {} }))).toBe(
    "auth.step-up-required",
  );
  const res = await call("POST", "/api/v1/me/totp/recovery-codes", {
    token: p.token,
    body: { totpCode: nextCode(p) },
  });
  const fresh = (await json(res)).codes as string[];
  expect(fresh).toHaveLength(10);
  expect(await code(await signIn(p.name, { recoveryCode: b }))).toBe("auth.totp-invalid");
  expect((await signIn(p.name, { recoveryCode: fresh[0] })).status).toBe(200);
});

test("stepUp: without TOTP it passes at any age; with TOTP it passes at 9 minutes and asks for the code at 11", async () => {
  const plain = await person();
  clock += 11 * MIN;
  const meOf = async (t: string) => (await json(await call("GET", "/api/v1/me", { token: t }))) as Me;
  await id.stepUp(await meOf(plain.token), {});

  const p = await person();
  await turnOn(p); // moves the clock by one step
  const fresh = (await json(await signIn(p.name, { totpCode: nextCode(p) }))).token as string;
  clock += 9 * MIN - 2 * STEP_S * 1000;
  await id.stepUp(await meOf(fresh), {});
  clock += 2 * MIN;
  const me = await meOf(fresh);
  const err = await id.stepUp(me, {}).catch((e: Problem) => e);
  expect([err instanceof Problem && err.def.code, err instanceof Problem && err.params]).toEqual([
    "auth.step-up-required",
    { need: "totp" },
  ]);
  // A wrong code is the same answer; a recovery code is not taken here; the right code passes once.
  expect(await id.stepUp(me, { totpCode: "000000" }).catch((e: Problem) => e.def.code)).toBe("auth.step-up-required");
  const c = nextCode(p);
  await id.stepUp(me, { totpCode: c });
  expect(await id.stepUp(me, { totpCode: c }).catch((e: Problem) => e.def.code)).toBe("auth.step-up-required");
});

test("a step-up route asks for the code: changing the password on an old session", async () => {
  const p = await person();
  await turnOn(p);
  clock += 11 * MIN;
  const put = (body: object) => call("PUT", "/api/v1/me/password", { token: p.token, body });
  const res = await put({ password: "another horse" });
  expect([res.status, (await json(res)).params]).toEqual([403, { need: "totp" }]);
  expect((await put({ password: "another horse", totpCode: nextCode(p) })).status).toBe(204);
});

test("a new recovery e-mail is a step-up like the password, and refused on a kids profile", async () => {
  const p = await person("viewer", "old@example.org");
  await turnOn(p);
  clock += 11 * MIN;
  const patch = (body: object) => call("PATCH", "/api/v1/me", { token: p.token, body });
  const res = await patch({ email: "thief@example.org" });
  expect([res.status, (await json(res)).params]).toEqual([403, { need: "totp" }]);
  // The same e-mail (the settings form sends it with the name) and the name alone need no code.
  expect((await patch({ name: `${p.name} B`, email: "old@example.org" })).status).toBe(200);
  expect((await patch({ email: "new@example.org", totpCode: nextCode(p) })).status).toBe(200);
  expect((await json(await call("GET", "/api/v1/me", { token: p.token }))).person.email).toBe("new@example.org");

  const kid = await person();
  const real = (await json(await call("GET", "/api/v1/me", { token: kid.token }))) as Me;
  const me = spyOn(id, "requireMe").mockResolvedValue({
    ...real,
    profile: { id: "pr_x", name: "Kid", kidsMaxAge: 7 },
  } as unknown as Me);
  try {
    const kidRes = await call("PATCH", "/api/v1/me", { token: kid.token, body: { email: "kid@example.org" } });
    expect((await json(kidRes)).code).toBe("access.kids-profile");
  } finally {
    me.mockRestore();
  }
});

test("TOTP codes are throttled per person: after 5 wrong, one try a minute", async () => {
  const p = await person();
  await turnOn(p);
  for (let i = 0; i < 5; i++)
    expect(await code(await signIn(p.name, { totpCode: "000000" }))).toBe("auth.totp-invalid");
  const res = await signIn(p.name, { totpCode: nextCode(p) });
  expect([res.status, await code(res)]).toEqual([429, "auth.throttled"]);
  clock += MIN;
  expect((await signIn(p.name, { totpCode: nextCode(p) })).status).toBe(200);
});

test("a parallel burst cannot pass the 5-try limit: codes, recovery codes and passwords count before the await", async () => {
  const p = await person();
  await turnOn(p);
  const fail = (e: Problem) => e.def.code;
  const burst = (f: (i: number) => Promise<unknown>) =>
    Promise.all(Array.from({ length: 10 }, (_, i) => f(i).catch(fail)));
  const count = (out: unknown[], c: string) => out.filter((x) => x === c).length;
  const codes = await burst(() => id.passwordFactor(p.id, { totpCode: "000000" }));
  expect([count(codes, "auth.totp-invalid"), count(codes, "auth.throttled")]).toEqual([5, 5]);
  clock += 16 * MIN;
  const rec = await burst(() => id.passwordFactor(p.id, { recoveryCode: "aaaaa-aaaaa" }));
  expect([count(rec, "auth.totp-invalid"), count(rec, "auth.throttled")]).toEqual([5, 5]);
  // Each from its own address, so only the per-name limit is in play.
  const pw = await burst((i) => id.checkPassword(p.name, "wrong horse", `198.51.100.${i + 1}`));
  expect([count(pw, "auth.sign-in-failed"), count(pw, "auth.throttled")]).toEqual([5, 5]);
});

test("turning off: a step-up on an old session; secret and recovery codes go; signs nothing out", async () => {
  const p = await person();
  const codes = await turnOn(p);
  clock += 11 * MIN;
  expect(await code(await call("DELETE", "/api/v1/me/totp", { token: p.token, body: {} }))).toBe(
    "auth.step-up-required",
  );
  expect((await call("DELETE", "/api/v1/me/totp", { token: p.token, body: { totpCode: nextCode(p) } })).status).toBe(
    204,
  );
  expect(recorded.at(-1)?.kind.kind).toBe("totp.turned-off");
  expect(await db.db.select().from(schema.totp).where(eq(schema.totp.personId, p.id))).toHaveLength(0);
  expect((await signIn(p.name, { recoveryCode: codes[0] })).status).toBe(200); // off: the code is ignored
  expect((await call("GET", "/api/v1/me", { token: p.token })).status).toBe(200);
});

test("admin reset: not on yourself (access.self); turns someone's TOTP off, Tier 2 through MCP", async () => {
  const admin = await person("admin");
  const anna = await person();
  await turnOn(anna);
  const reset = (who: string, token: string) => call("DELETE", `/api/v1/users/${who}/totp`, { token });
  expect(await code(await reset(admin.id, admin.token))).toBe("access.self");
  expect(await code(await reset(admin.id, anna.token))).toBe("access.forbidden");
  expect((await reset(anna.id, admin.token)).status).toBe(204);
  expect(recorded.at(-1)).toMatchObject({ kind: { kind: "totp.reset" }, actor: admin.id, subject: anna.id });
  expect((await json(await call("GET", "/api/v1/me", { token: anna.token }))).totp.on).toBe(false);
  expect((await signIn(anna.name)).status).toBe(200);

  const tool = identityModule.mcpTools?.find((x) => x.name === "user_manage");
  expect(tool?.covers).toContain("resetUserTotp");
  const ctx = { log, agent: "ag_claude", person: admin.id };
  const self = await Promise.resolve(tool?.tier?.({ action: "reset_totp", user: admin.id } as never, ctx)).catch(
    (e: Problem) => e.def.code,
  );
  expect(self).toBe("access.self");
});

test("user_manage reset_totp is Tier 2 with a server-written summary", async () => {
  // Starts the module against the same fakes, so the tool's handle is this test's database.
  const deps: Record<string, unknown> = {
    "core.db": db,
    "core.events": events,
    "core.settings": settings,
    "core.audit": audit,
    "core.access": access,
    "core.mail": mail,
    "core.files": files,
    "core.tokenbox": tokenbox,
  };
  const ctx = { need: (m: { id: string }) => deps[m.id], log, env: {}, product: CATODI };
  await identityModule.start?.(ctx as never);
  const anna = await person();
  const tool = identityModule.mcpTools?.find((x) => x.name === "user_manage");
  const tier = await tool?.tier?.({ action: "reset_totp", user: anna.id } as never, {
    log,
    agent: "ag_claude",
    person: "us_00000000000000000000000001",
  });
  expect(tier).toEqual({
    tier: 2,
    summary: `Turn off ${anna.name}'s two-step sign-in.`,
    preview: { user: anna.id },
  });
});

test("mailed recovery link of a person with TOTP needs a code; the link stays usable; an admin's link needs none", async () => {
  const p = await person("viewer", "p@example.org");
  await turnOn(p);
  sent.length = 0;
  await call("POST", "/api/v1/auth/recovery", { body: { name: p.name } });
  await onboarding.recovery.settled();
  const token = sent[0]?.params.link.split("#t=")[1] ?? "";
  const redeem = (extra: object) =>
    call("POST", "/api/v1/auth/recovery/redeem", { body: { token, device: phone, ...extra } });
  expect(await code(await redeem({}))).toBe("auth.totp-required");
  expect(await code(await redeem({ totpCode: "000000" }))).toBe("auth.totp-invalid");
  expect((await redeem({ totpCode: nextCode(p) })).status).toBe(200);
  expect(await code(await redeem({ totpCode: nextCode(p) }))).toBe("auth.recovery-invalid");

  const admin = await person("admin");
  const link = await json(await call("POST", `/api/v1/users/${p.id}/recovery-link`, { token: admin.token }));
  const res = await call("POST", "/api/v1/auth/recovery/redeem", {
    body: { token: link.url.split("#t=")[1], device: phone },
  });
  expect(res.status).toBe(200);
});

test("a redeem refused for its password (mode, locked) spends no recovery code", async () => {
  const p = await person("viewer", "r@example.org");
  const [rc = ""] = await turnOn(p);
  sent.length = 0;
  await call("POST", "/api/v1/auth/recovery", { body: { name: p.name } });
  await onboarding.recovery.settled();
  const token = sent[0]?.params.link.split("#t=")[1] ?? "";
  const redeem = () =>
    call("POST", "/api/v1/auth/recovery/redeem", {
      body: { token, device: phone, password: "a new horse", recoveryCode: rc },
    });
  values["auth.passwordMode"] = "admins";
  expect(await code(await redeem())).toBe("auth.password-off");
  delete values["auth.passwordMode"];
  await db.db.update(schema.person).set({ locked: true }).where(eq(schema.person.id, p.id));
  expect(await code(await redeem())).toBe("auth.account-locked");
  await db.db.update(schema.person).set({ locked: false }).where(eq(schema.person.id, p.id));
  expect((await redeem()).status).toBe(200);
});

// --- /link ---

const cookieOf = (res: Response) => res.headers.get("set-cookie")?.match(/catodi_link=([^;]+)/)?.[0] ?? "";
const csrfOf = async (res: Response) => (await res.clone().text()).match(/name="csrf" value="([^"]+)"/)?.[1] ?? "";
const post = (path: string, cookie: string, body: Record<string, string>) =>
  call("POST", path, {
    cookie,
    body,
    // A browser's own form post carries its origin.
    headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://catodi.local:7787" },
  });
const tv = { name: "TV", platform: "webos", appVersion: "0.1.0" } as const;

test("/link: a person with TOTP gets a code form after the password; wrong codes count; a recovery code works", async () => {
  const p = await person();
  const codes = await turnOn(p);
  const tvCode = (await json(await call("POST", "/api/v1/device-codes", { body: { device: tv } }))).code as string;
  const start = await call("GET", `/link?code=${tvCode}`);
  const cookie = cookieOf(start);
  const csrf = await csrfOf(start);
  const form = await post("/link", cookie, { csrf, name: p.name, password: PW });
  expect(form.status).toBe(200);
  const html = await form.text();
  expect(html).toContain('action="/link/totp"');
  expect(html).toContain("authenticator");
  // Not signed in yet: confirm sends back to the sign-in.
  expect((await call("GET", "/link/confirm", { cookie })).headers.get("location")).toBe("/link");
  expect((await post("/link/totp", cookie, { csrf, totp: "000000" })).status).toBe(401);
  const ok = await post("/link/totp", cookie, { csrf, totp: codes[0] ?? "" });
  expect([ok.status, ok.headers.get("location")]).toEqual([303, "/link/confirm"]);
  const confirm = await call("GET", "/link/confirm", { cookie });
  const page = await confirm.text();
  expect(page).not.toContain('name="totp"'); // a page sign-in is the step-up
  expect((await post("/link/approve", cookie, { csrf })).status).toBe(200);

  // Five wrong codes end the link session.
  const s2 = await call("GET", "/link");
  const c2 = cookieOf(s2);
  const csrf2 = await csrfOf(s2);
  clock += MIN;
  await post("/link", c2, { csrf: csrf2, name: p.name, password: PW });
  let last: Response | undefined;
  for (let i = 0; i < 5; i++) last = await post("/link/totp", c2, { csrf: csrf2, totp: "000000" });
  expect(last?.status).toBe(400);
  expect(await last?.text()).toContain("expired");
});

test("/link: an app session older than 10 minutes of a person with TOTP gets a code field on confirm", async () => {
  const p = await person();
  await turnOn(p);
  clock += 11 * MIN;
  const tvCode = (await json(await call("POST", "/api/v1/device-codes", { body: { device: tv } }))).code as string;
  const start = await call("GET", `/link?code=${tvCode}`, { cookie: `catodi_session=${p.token}` });
  expect(start.headers.get("location")).toBe("/link/confirm");
  const cookie = cookieOf(start);
  const confirm = await call("GET", "/link/confirm", { cookie });
  const csrf = await csrfOf(confirm);
  expect(await confirm.text()).toContain('name="totp"');
  const both = `${cookie}; catodi_session=${p.token}`;
  expect((await post("/link/approve", both, { csrf })).status).toBe(401);
  expect((await post("/link/approve", both, { csrf, totp: "000000" })).status).toBe(401);
  expect((await post("/link/approve", both, { csrf, totp: nextCode(p) })).status).toBe(200);
  const [row] = await db.db.select().from(schema.deviceCode).where(eq(schema.deviceCode.code, tvCode));
  expect(row?.approvedBy).toBe(p.id);
});

test("second factor for admin agent scopes: TOTP on and a right code, whatever the session's age", async () => {
  const admin = await person("admin");
  const me = (await json(await call("GET", "/api/v1/me", { token: admin.token }))) as Me;
  await id.secondFactor(me, ["read", "admin.read"], undefined);
  expect(await id.secondFactor(me, ["admin.write"], "123456").catch((e: Problem) => e.def.code)).toBe(
    "auth.second-factor-required",
  );
  await turnOn(admin);
  expect(await id.secondFactor(me, ["admin.secrets"], undefined).catch((e: Problem) => e.def.code)).toBe(
    "auth.second-factor-required",
  );
  await id.secondFactor(me, ["admin.write"], nextCode(admin));
});

test("deleting a person deletes their TOTP row", async () => {
  const admin = await person("admin");
  grants.set("keep", { ...defaults, role: "admin" });
  const p = await person();
  await turnOn(p);
  (access as unknown as { forget: () => Promise<void> }).forget = async () => {};
  await id.deletePerson(p.id, admin.id);
  expect(await db.db.select().from(schema.totp).where(eq(schema.totp.personId, p.id))).toHaveLength(0);
});
