import { expect, test } from "bun:test";
import { pgTable, text } from "drizzle-orm/pg-core";
import postgres from "postgres";
import { TEST_DATABASE_URL, testDb } from "./index.ts";

const note = pgTable("note", { id: text().primaryKey() });

test("two test files at once get separate schemas and never see each other's rows", async () => {
  const [a, b] = await Promise.all([testDb({ note }), testDb({ note })]);
  expect(a.schema).not.toBe(b.schema);
  await Promise.all([a.db.insert(note).values({ id: "a" }), b.db.insert(note).values({ id: "b" })]);
  expect(await a.db.select().from(note)).toEqual([{ id: "a" }]);
  expect(await b.db.select().from(note)).toEqual([{ id: "b" }]);
  await Promise.all([a.drop(), b.drop()]);

  const admin = postgres(TEST_DATABASE_URL, { max: 1 });
  const left = await admin`select 1 from information_schema.schemata where schema_name in (${a.schema}, ${b.schema})`;
  await admin.end();
  expect(left).toHaveLength(0);
});

test("drop waits for queries still running instead of deadlocking with them", async () => {
  const other = pgTable("other", { id: text().primaryKey() });
  const t = await testDb({ note, other });
  const read = (first: string, second: string) =>
    t.sql.begin(async (tx) => {
      await tx.unsafe(`select 1 from "${first}"`);
      await tx`select pg_sleep(0.3)`;
      await tx.unsafe(`select 1 from "${second}"`);
    });
  const running = Promise.all([read("note", "other"), read("other", "note")]);
  running.catch(() => {}); // awaited below
  await Bun.sleep(100);
  await t.drop();
  await running;
});
