import { afterAll, describe, expect, test } from "bun:test";
import type { ActivityEntry } from "@catodi/audit";
import { createLogger, type Problem, problemResponse } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { OpenAPIHono } from "@hono/zod-openapi";
import postgres from "postgres";
import {
  type Access,
  type AccessRow,
  type Action,
  accessModule,
  allowedScopes,
  can,
  createAccess,
  DEFAULT_FLAGS,
  mountAccessRoutes,
  requireCan,
  role,
  roleGrant,
  type Subject,
} from "./index.ts";

const none = { request: false, autoApprove: false, download: false, manageCollections: false };
const all = { request: true, autoApprove: true, download: true, manageCollections: true };
const LB = "lb_01jdx3k7m9q2r4s6t8v0w2y4z6";
const OTHER = "lb_01jdx3k7m9q2r4s6t8v0w2y4z7";
const kids = { kidsMaxAge: 12 };

const subject = (s: Partial<Subject>): Subject => ({
  role: "viewer",
  flags: DEFAULT_FLAGS,
  libraries: null,
  profile: null,
  ...s,
});

describe("can", () => {
  // [who, action, resource, expected]
  const table: [string, Subject, Action, string | undefined, boolean][] = [
    ["viewer admin", subject({}), "admin", undefined, false],
    ["manager admin", subject({ role: "manager" }), "admin", undefined, false],
    ["admin admin", subject({ role: "admin", flags: none }), "admin", undefined, true],
    ["admin on kids profile", subject({ role: "admin", profile: kids }), "admin", undefined, false],
    ["admin on grown-up profile", subject({ role: "admin", profile: { kidsMaxAge: null } }), "admin", undefined, true],
    ["viewer manage requests", subject({ flags: all }), "requests.manage", undefined, false],
    ["manager manage requests", subject({ role: "manager", flags: none }), "requests.manage", undefined, true],
    ["manager on kids profile", subject({ role: "manager", profile: kids }), "requests.manage", undefined, false],
    ["admin manage requests", subject({ role: "admin", flags: none }), "requests.manage", undefined, true],
    ["viewer request (flag on)", subject({}), "request", undefined, true],
    ["viewer request (flag off)", subject({ flags: none }), "request", undefined, false],
    ["viewer request on kids", subject({ profile: kids }), "request", undefined, false],
    ["admin request implied", subject({ role: "admin", flags: none }), "request", undefined, true],
    ["manager request (flag off)", subject({ role: "manager", flags: none }), "request", undefined, false],
    ["viewer download", subject({}), "download", undefined, true],
    ["viewer download off", subject({ flags: none }), "download", undefined, false],
    ["kids may download", subject({ profile: kids }), "download", undefined, true],
    ["admin download implied", subject({ role: "admin", flags: none }), "download", undefined, true],
    ["viewer collections", subject({}), "collections.manage", undefined, false],
    ["viewer collections flag", subject({ flags: all }), "collections.manage", undefined, true],
    ["admin collections implied", subject({ role: "admin", flags: none }), "collections.manage", undefined, true],
    ["every library", subject({}), "library.read", LB, true],
    ["listed library", subject({ libraries: [LB] }), "library.read", LB, true],
    ["unlisted library", subject({ libraries: [LB] }), "library.read", OTHER, false],
    ["no library given", subject({ libraries: [LB] }), "library.read", undefined, false],
    ["empty list", subject({ libraries: [] }), "library.read", LB, false],
    ["admin sees every library", subject({ role: "admin", libraries: [] }), "library.read", LB, true],
    ["kids reads its libraries", subject({ libraries: [LB], profile: kids }), "library.read", LB, true],
  ];
  for (const [name, me, action, resource, expected] of table)
    test(`${name}: ${expected}`, () => expect(can(me, action, resource)).toBe(expected));

  test("requireCan names kids refusals apart", () => {
    const code = (me: Subject, a: Action) => {
      try {
        requireCan(me, a);
        return "ok";
      } catch (e) {
        return (e as Problem).def.code;
      }
    };
    expect(code(subject({ role: "admin", profile: kids }), "admin")).toBe("access.kids-profile");
    expect(code(subject({ profile: kids }), "request")).toBe("access.kids-profile");
    expect(code(subject({}), "admin")).toBe("access.forbidden");
    expect(code(subject({ flags: none, profile: kids }), "download")).toBe("access.forbidden");
    expect(code(subject({ role: "admin" }), "admin")).toBe("ok");
  });
});

test("allowedScopes caps agent scopes by role and flags", () => {
  expect(allowedScopes("viewer", none)).toEqual(["read", "watch"]);
  expect(allowedScopes("viewer", DEFAULT_FLAGS)).toEqual(["read", "watch", "requests"]);
  expect(allowedScopes("manager", none)).toEqual(["read", "watch", "requests.manage"]);
  expect(allowedScopes("admin", none)).toContain("admin.secrets");
  expect(allowedScopes("admin", none)).toHaveLength(7);
});

// --- On a real Postgres ------------------------------------------------------------------------------------------

const URL = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `core_access_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const pg = postgres(URL, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const t = await openDb(URL, { role, roleGrant }, { searchPath: name, max: 6 });
afterAll(async () => {
  await t.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
});

const recorded: ActivityEntry[] = [];
const access = createAccess({
  db: t,
  audit: { record: async (_tx, e) => void recorded.push(e) },
  now: () => Date.parse("2026-11-24T10:00:00Z"),
});
const us = (n: number) => `us_01jdx3k7m9q2r4s6t8v0w2y${String(n).padStart(3, "0")}`;
const row = (r: Partial<AccessRow>): AccessRow => ({
  role: "viewer",
  flags: DEFAULT_FLAGS,
  libraries: null,
  disabled: false,
  ...r,
});
const set = (id: string, r: Partial<AccessRow>, by = "system") =>
  t.db.transaction((tx) => access.set(tx, id, row(r), by));
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return (e as Problem).def?.code ?? String(e);
  }
};

test("a person without a row is an enabled viewer with the default flags", async () => {
  expect(await access.get(us(900))).toEqual(row({}));
});

test("set stores, reads back with implied flags, and records old and new role only", async () => {
  const before = recorded.length;
  const now = await set(us(1), { role: "manager", flags: none, libraries: [LB] });
  expect(now.flags.autoApprove).toBe(true);
  expect(await access.get(us(1))).toEqual(
    row({ role: "manager", flags: { ...none, autoApprove: true }, libraries: [LB] }),
  );
  expect(recorded.slice(before)).toEqual([
    {
      kind: expect.objectContaining({ kind: "access.changed" }),
      actor: "system",
      subject: us(1),
      params: { from: "viewer", to: "manager", disabled: false },
    },
  ]);
});

test("nobody changes their own access", async () => {
  expect(await code(set(us(2), { role: "admin" }, us(2)))).toBe("access.self");
});

describe("last-admin guard", () => {
  test("demoting, disabling or forgetting the last enabled admin is refused", async () => {
    await set(us(10), { role: "admin" });
    const only = (await access.admins()).filter((a) => a === us(10));
    expect(only).toEqual([us(10)]);
    expect(await code(set(us(10), { role: "viewer" }))).toBe("access.last-admin");
    expect(await code(set(us(10), { role: "admin", disabled: true }))).toBe("access.last-admin");
    expect(await code(t.db.transaction((tx) => access.forget(tx, us(10))))).toBe("access.last-admin");
    expect((await access.get(us(10))).role).toBe("admin");
    // A disabled admin does not count.
    await set(us(11), { role: "admin", disabled: true });
    expect(await code(set(us(10), { role: "manager" }))).toBe("access.last-admin");
    // Changing the last admin's flags keeps them admin: allowed.
    expect(await code(set(us(10), { role: "admin", flags: none }))).toBe("ok");
    // Forgetting a viewer needs no guard.
    await set(us(12), {});
    expect(await code(t.db.transaction((tx) => access.forget(tx, us(12))))).toBe("ok");
    await t.db.delete(roleGrant);
  });

  test("two parallel demotions of the last two admins: exactly one passes", async () => {
    for (let round = 0; round < 5; round++) {
      await set(us(20), { role: "admin" });
      await set(us(21), { role: "admin" });
      const results = await Promise.all([code(set(us(20), { role: "viewer" })), code(set(us(21), { role: "viewer" }))]);
      expect(results.sort()).toEqual(["access.last-admin", "ok"]);
      expect(await access.admins()).toHaveLength(1);
      await t.db.delete(roleGrant);
    }
  });
});

test("a demoted admin loses rights on the next call", async () => {
  await set(us(30), { role: "admin" });
  await set(us(31), { role: "admin" });
  const me = async (id: string) => ({ ...(await access.get(id)), profile: null });
  expect(can(await me(us(30)), "admin")).toBe(true);
  await set(us(30), { role: "viewer" }, us(31));
  expect(can(await me(us(30)), "admin")).toBe(false);
  await t.db.delete(roleGrant);
});

describe("PUT /api/v1/users/{us}/access", () => {
  const app = new OpenAPIHono({
    defaultHook: (r) => {
      if (!r.success) throw new Error("invalid");
    },
  });
  app.onError((err) => problemResponse(err));
  mountAccessRoutes(app, access, t);
  const put = (id: string, caller: string, body: AccessRow) =>
    app.request(`/api/v1/users/${id}/access`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-caller": caller },
      body: JSON.stringify(body),
    });
  const body = async (r: Response) => ((await r.json()) as { code?: string }).code ?? r.status;

  test("answers 501 until core/identity wires itself", async () => {
    expect(await body(await put(us(41), us(40), row({})))).toBe("server.not-implemented");
  });

  test("admins change others; viewers, self changes and unknown people are refused", async () => {
    await set(us(40), { role: "admin" });
    access.useIdentity({
      requireMe: async (req) => {
        const id = req.headers.get("x-test-caller") ?? "";
        return { person: { id }, ...(await access.get(id)), profile: null };
      },
      person: async (id) => (id === us(99) ? undefined : { id }),
    });
    const r = await put(us(41), us(40), row({ role: "manager" }));
    expect(r.status).toBe(200);
    expect(((await r.json()) as AccessRow).flags.autoApprove).toBe(true);
    expect(await body(await put(us(42), us(41), row({ role: "admin" })))).toBe("access.forbidden");
    expect(await body(await put(us(40), us(40), row({})))).toBe("access.self");
    expect(await body(await put(us(99), us(40), row({})))).toBe("server.not-found");
    await t.db.delete(roleGrant);
  });
});

test("user_access: admin changes are Tier 2, disabling Tier 1, your own access is refused; runs as the agent", async () => {
  const handle = (await accessModule.start?.({
    need: (m: { id: string }) => (m.id === "core.db" ? t : { record: async () => {} }),
  } as never)) as Access;
  handle.useIdentity({
    requireMe: async () => Promise.reject(new Error("unused")),
    person: async (id) => (id === us(99) ? undefined : { id, name: `P${id.slice(-3)}` }),
  });
  const tool = accessModule.mcpTools?.find((x) => x.name === "user_access");
  const ctx = { log: createLogger("error", () => {}), agent: "ag_claude", person: us(60) };
  const ask = (input: object) => code(Promise.resolve(tool?.tier?.(input as never, ctx)).then((r) => r ?? "none"));
  const tier = async (input: object) => (await tool?.tier?.(input as never, ctx))?.tier ?? null;
  await set(us(60), { role: "admin" });
  await set(us(62), { role: "admin" });
  expect(await tier({ ...row({ role: "admin" }), user: us(61) })).toBe(2);
  expect(await tier({ ...row({}), user: us(62) })).toBe(2);
  expect(await tier({ ...row({ disabled: true }), user: us(61) })).toBe(1);
  expect(await tier({ ...row({ role: "manager" }), user: us(61) })).toBe(2);
  expect(await tier({ ...row({}), user: us(61) })).toBeNull();
  expect(await ask({ ...row({}), user: us(60) })).toBe("access.self");
  expect(await ask({ ...row({}), user: us(99) })).toBe("server.not-found");
  await tool?.run({ ...row({ role: "manager" }), user: us(61) } as never, ctx);
  expect((await handle.get(us(61))).role).toBe("manager");
  await t.db.delete(roleGrant);
});
