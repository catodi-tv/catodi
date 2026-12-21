import { afterAll, expect, test } from "bun:test";
import { newId } from "@catodi/ids";
import { openDb } from "@catodi/kernel/db";
import postgres from "postgres";
import { z } from "zod";
import { activity, createAudit, defineActivity } from "./index.ts";

// Own Postgres schema for this file (core may not import tools/testdb).
const URL = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `core_audit_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const pg = postgres(URL, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const t = await openDb(URL, { activity }, { searchPath: name, max: 4 });
afterAll(async () => {
  await t.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
});

let clock = Date.parse("2026-11-24T10:00:00Z");
const audit = createAudit({ db: t, now: () => clock });
const person = newId("us", clock);
const CHANGED = defineActivity(
  "test.changed",
  z.object({ library: z.string(), how: z.enum(["added", "removed"]), count: z.number().optional() }),
);

test("record refuses a string param that is neither an ID nor an enum member", async () => {
  const lib = newId("lb", clock);
  await audit.record(t.db, { kind: CHANGED, actor: person, params: { library: lib, how: "added" } });
  await expect(
    audit.record(t.db, { kind: CHANGED, actor: person, params: { library: "/media/Films", how: "added" } }),
  ).rejects.toThrow("neither an ID nor an enum member");
  await expect(
    audit.record(t.db, { kind: CHANGED, actor: person, params: { library: lib, how: "hunter2" } }),
  ).rejects.toThrow();
  await expect(
    audit.record(t.db, { kind: CHANGED, actor: person, params: { library: lib, how: "added", note: "x" } as never }),
  ).resolves.toBeUndefined(); // unknown keys are stripped by the object schema, not stored
  const all = await audit.list({ limit: 10 });
  expect(all.items.every((i) => !("note" in i.params))).toBe(true);
});

test("a rolled-back transaction leaves no entry", async () => {
  const before = (await audit.list({ limit: 200 })).items.length;
  await t.db
    .transaction(async (tx) => {
      await audit.record(tx, { kind: CHANGED, actor: person, params: { library: newId("lb", clock), how: "removed" } });
      throw new Error("roll back");
    })
    .catch(() => {});
  expect((await audit.list({ limit: 200 })).items.length).toBe(before);
});

test("the list pages newest first, filters, and names IDs at read time", async () => {
  await t.db.delete(activity);
  const KIND = defineActivity("test.seen", z.object({}));
  for (let i = 0; i < 5; i++) {
    clock += 1000;
    await audit.record(t.db, { kind: KIND, actor: i % 2 ? person : "system", subject: newId("lb", clock) });
  }
  audit.namesWith("us", async (ids) => new Map(ids.map((id) => [id, "Ada"])));
  const first = await audit.list({ limit: 2 });
  expect(first.items).toHaveLength(2);
  expect((first.items[0]?.at ?? "") > (first.items[1]?.at ?? "")).toBe(true);
  const second = await audit.list({ limit: 2, cursor: first.nextCursor ?? "" });
  const third = await audit.list({ limit: 2, cursor: second.nextCursor ?? "" });
  expect(third.items).toHaveLength(1);
  expect(third.nextCursor).toBeNull();
  const ids = [...first.items, ...second.items, ...third.items].map((i) => i.id);
  expect(ids).toEqual([...ids].sort().reverse());
  const mine = await audit.list({ limit: 10, actor: person });
  expect(mine.items).toHaveLength(2);
  expect(mine.items[0]?.actorName).toBe("Ada");
  expect(mine.items[0]?.subjectName).toBeNull(); // no lookup for libraries registered
});

test("prune deletes entries older than 365 days", async () => {
  await t.db.delete(activity);
  const KIND = defineActivity("test.old", z.object({}));
  await audit.record(t.db, { kind: KIND, actor: "system" });
  clock += 366 * 86_400_000;
  await audit.record(t.db, { kind: KIND, actor: "system" });
  expect(await audit.prune()).toBe(1);
  expect((await audit.list({ limit: 10 })).items).toHaveLength(1);
});

test("the admin gate refuses everything until identity sets it", async () => {
  const fresh = createAudit({ db: t });
  await expect(fresh.admin(new Request("http://x/"))).rejects.toMatchObject({
    def: { code: "server.not-implemented" },
  });
  fresh.adminWith(async () => person);
  expect(await fresh.admin(new Request("http://x/"))).toBe(person);
});
