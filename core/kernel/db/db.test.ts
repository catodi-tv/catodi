import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql as dsql, eq } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import postgres from "postgres";
import { kernelModule } from "../kernel.ts";
import { createLogger } from "../log.ts";
import { boot, defineModule } from "../module.ts";
import { ddl, MISMATCH, openDb } from "./index.ts";

const CATODI = { name: "Catodi", appScheme: "catodi", port: 7787 };

const URL = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const quiet = createLogger("error", () => {});

const kind = pgEnum("kind", ["film", "show"]);
const person = pgTable(
  "person",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    email: text().unique(),
    kind: kind().notNull().default("film"),
    prefs: jsonb().default({ lang: "it's" }),
    logins: integer().notNull().default(0),
    created: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lower: text().generatedAlwaysAs(dsql`lower(name)`),
  },
  (t) => [check("logins_positive", dsql`${t.logins} >= 0`), index().on(t.name).where(dsql`${t.email} is not null`)],
);
const grant = pgTable(
  "grant",
  {
    person: text()
      .notNull()
      .references(() => person.id, { onDelete: "cascade" }),
    role: text().notNull(),
    seq: integer().generatedAlwaysAsIdentity(),
  },
  (t) => [primaryKey({ columns: [t.person, t.role] }), unique().on(t.role, t.seq)],
);
const schema = { kind, person, grant };

const admin = postgres(URL, { max: 1, onnotice: () => {} });
const schemas: string[] = [];
async function freshSchema() {
  const name = `kernel_db_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
  await admin.unsafe(`CREATE SCHEMA "${name}"`);
  schemas.push(name);
  return name;
}
afterAll(async () => {
  for (const s of schemas) await admin.unsafe(`DROP SCHEMA "${s}" CASCADE`);
  await admin.end();
});

test("ddl: enums first, foreign keys and indexes after every table, nothing schema-qualified", () => {
  const out = ddl(schema);
  expect(out[0]).toBe(`CREATE TYPE "kind" AS ENUM ('film', 'show')`);
  expect(out[1]).toContain(`"prefs" jsonb DEFAULT '{"lang":"it''s"}'::jsonb`);
  expect(out[1]).toContain(`"lower" text GENERATED ALWAYS AS (lower(name)) STORED`);
  expect(out[1]).toContain(`CONSTRAINT "logins_positive" CHECK ("logins" >= 0)`);
  expect(out[2]).toContain(`"seq" integer NOT NULL GENERATED ALWAYS AS IDENTITY`);
  expect(out[3]).toBe(
    `CREATE INDEX "person_name_index" ON "person" USING btree ("name" NULLS LAST) WHERE "email" is not null`,
  );
  expect(out[4]).toStartWith(`ALTER TABLE "grant" ADD CONSTRAINT`);
  expect(out[4]).toContain(`REFERENCES "person" ("id") ON DELETE cascade`);
  expect(out.join("\n")).not.toContain("public");
  expect(ddl(schema)).toEqual(out);
});

test("a start on an empty database creates the schema; the next start finds it", async () => {
  const searchPath = await freshSchema();
  const a = await openDb(URL, schema, { searchPath });
  expect(a.schemaState).toBe("created");
  await a.db.insert(person).values({ id: "us_1", name: "Ada" });
  await a.db.insert(grant).values({ person: "us_1", role: "admin" });
  await a.close();

  const b = await openDb(URL, schema, { searchPath });
  expect(b.schemaState).toBe("ok");
  const [row] = await b.db.select().from(person).where(eq(person.id, "us_1"));
  expect(row).toMatchObject({ name: "Ada", kind: "film", logins: 0, lower: "ada", prefs: { lang: "it's" } });
  expect(
    await b.db
      .insert(person)
      .values({ id: "us_2", name: "x", logins: -1 })
      .catch((e) => e),
  ).toBeInstanceOf(Error);
  await b.close();
});

/** A migrations folder in drizzle-kit's layout: one migration per statement list. */
function folder(...migrations: string[][]) {
  const dir = mkdtempSync(join(tmpdir(), "catodi-migrations-"));
  dirs.push(dir);
  mkdirSync(join(dir, "meta"));
  const tags = migrations.map((_, i) => `000${i}_m`);
  writeFileSync(join(dir, "meta/_journal.json"), JSON.stringify({ entries: tags.map((tag) => ({ tag })) }));
  for (const [i, m] of migrations.entries())
    writeFileSync(join(dir, `${tags[i]}.sql`), m.join("--> statement-breakpoint\n"));
  return dir;
}
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const base = ddl({ kind, person });
const next = [`ALTER TABLE "person" ADD COLUMN "nick" text DEFAULT 'x' NOT NULL`];
const tablesIn = async (s: string) =>
  (await admin.unsafe(`select table_name as t from information_schema.tables where table_schema = '${s}'`)).map(
    (r) => r.t as string,
  );

test("migrations: an empty database gets them all, a later start applies only the new ones and keeps the rows", async () => {
  const searchPath = await freshSchema();
  const a = await openDb(URL, schema, { searchPath, migrations: folder(base) });
  expect(a.schemaState).toBe("created");
  expect(a.applied).toEqual(["0000_m"]);
  await a.db.insert(person).values({ id: "us_1", name: "Ada" });
  await a.close();
  const b = await openDb(URL, schema, { searchPath, migrations: folder(base) });
  expect(b.schemaState).toBe("ok");
  expect(b.applied).toEqual([]);
  await b.close();
  const c = await openDb(URL, schema, { searchPath, migrations: folder(base, next) });
  expect(c.schemaState).toBe("migrated");
  // Named, so the boot log says which ones ran.
  expect(c.applied).toEqual(["0001_m"]);
  const [row] = await c.sql`select name, nick from person`;
  expect(row).toEqual({ name: "Ada", nick: "x" });
  expect((await c.sql`select tag from catodi_migrations order by tag`).map((r) => r.tag)).toEqual(["0000_m", "0001_m"]);
  await c.close();
});

test("a failing migration rolls back whole: nothing of it stays, the next start tries again", async () => {
  const searchPath = await freshSchema();
  await (await openDb(URL, schema, { searchPath, migrations: folder(base) })).close();
  const bad = folder(base, [...next, `SELECT 1/0`]);
  await expect(openDb(URL, schema, { searchPath, migrations: bad })).rejects.toThrow();
  const [col] = await admin.unsafe(
    `select count(*)::int as n from information_schema.columns where table_schema = '${searchPath}' and column_name = 'nick'`,
  );
  expect(col?.n).toBe(0);
});

test("a database the hash method made is adopted when it holds the baseline's tables; its rows stay", async () => {
  const searchPath = await freshSchema();
  const old = await openDb(URL, schema, { searchPath }); // built from the Drizzle schema, as before D25
  await old.sql.unsafe(
    `CREATE TABLE "catodi_schema" ("hash" text PRIMARY KEY, "applied_at" timestamptz DEFAULT now())`,
  );
  await old.sql.unsafe(`INSERT INTO "catodi_schema" ("hash") VALUES ('abc')`);
  await old.db.insert(person).values({ id: "us_1", name: "Ada" });
  await old.close();
  const a = await openDb(URL, schema, { searchPath, migrations: folder(ddl(schema), next) });
  expect(a.schemaState).toBe("adopted");
  expect((await a.sql`select name, nick from person`)[0]).toEqual({ name: "Ada", nick: "x" });
  expect(await tablesIn(searchPath)).not.toContain("catodi_schema");
  expect((await a.sql`select tag from catodi_migrations order by tag`).map((r) => r.tag)).toEqual(["0000_m", "0001_m"]);
  await a.close();
  expect((await openDb(URL, schema, { searchPath, migrations: folder(ddl(schema), next) })).schemaState).toBe("ok");
});

test("a hash-method database that differs from the baseline is refused untouched, or wiped on staging", async () => {
  const searchPath = await freshSchema();
  const old = await openDb(URL, { kind, person }, { searchPath });
  await old.sql.unsafe(`CREATE TABLE "catodi_schema" ("hash" text PRIMARY KEY)`);
  await old.db.insert(person).values({ id: "us_1", name: "Ada" });
  await old.close();
  const err = await openDb(URL, schema, { searchPath, migrations: folder(ddl(schema)) }).catch((e) => e);
  expect(err.name).toBe("BootError");
  expect(err.message).toContain(MISMATCH);
  expect(await tablesIn(searchPath)).not.toContain("catodi_migrations");
  const b = await openDb(URL, schema, { searchPath, migrations: folder(ddl(schema)), resetOnChange: true });
  expect(b.schemaState).toBe("reset");
  expect(await b.db.select().from(person)).toEqual([]);
  await b.close();
});

test("a migration changed after it ran, or one this server does not know, stops the boot", async () => {
  const searchPath = await freshSchema();
  await (await openDb(URL, schema, { searchPath, migrations: folder(base, next) })).close();
  const changed = await openDb(URL, schema, { searchPath, migrations: folder(base, [...next, "SELECT 1"]) }).catch(
    (e) => e,
  );
  expect(changed.message).toContain("0001_m was changed after it ran");
  const older = await openDb(URL, schema, { searchPath, migrations: folder(base) }).catch((e) => e);
  expect(older.message).toContain("0001_m is newer than this server");
});

test("resetOnChange never touches a database without Catodi's marks, nor does a start without it", async () => {
  const searchPath = await freshSchema();
  await admin.unsafe(`CREATE TABLE "${searchPath}"."other" (x int)`);
  for (const resetOnChange of [true, false]) {
    await expect(openDb(URL, schema, { searchPath, migrations: folder(base), resetOnChange })).rejects.toThrow(
      "without a Catodi schema mark",
    );
  }
  expect(await tablesIn(searchPath)).toEqual(["other"]);
});

test("two servers starting at once: one applies the migrations, the other waits and finds them done", async () => {
  const searchPath = await freshSchema();
  const migrations = folder(base);
  const both = await Promise.all([
    openDb(URL, schema, { searchPath, migrations }),
    openDb(URL, schema, { searchPath, migrations }),
  ]);
  expect(both.map((d) => d.schemaState).sort()).toEqual(["created", "ok"]);
  await Promise.all(both.map((d) => d.close()));
});

test("core.db builds the database from the schema of every enabled module, and from migrations when told where they are", async () => {
  const { dbModule } = await import("./index.ts");
  const users = defineModule({ id: "core.users", needs: ["core.db"], schema: { kind, person, grant } });
  for (const migrations of ["", folder(ddl(schema))]) {
    const searchPath = await freshSchema();
    const booted = await boot([kernelModule, dbModule, users], {
      app: null,
      env: {
        DATABASE_URL: `${URL}?options=${encodeURIComponent(`-c search_path=${searchPath}`)}`,
        CATODI_MIGRATIONS: migrations,
      },
      log: quiet,
      product: CATODI,
    });
    const db = booted.handles.get("core.db") as { sql: postgres.Sql; close: () => Promise<void> };
    expect(await tablesIn(searchPath)).toContain(migrations ? "catodi_migrations" : "person");
    await db.close();
  }
});

test("raw sql statements run before the tables; pg_trgm and unaccent resolve on a schema-only search_path", async () => {
  const fts = dsql`CREATE TEXT SEARCH CONFIGURATION "cfg_de" (COPY = pg_catalog.german)`;
  const doc = pgTable("doc", { body: text() }, (t) => [
    index("doc_fts").using("gin", dsql`to_tsvector('cfg_de', ${t.body})`),
    index("doc_trgm").using("gin", t.body.op("gin_trgm_ops")),
    // An expression with an operator class: rendered as written, as drizzle-kit's migrations have it.
    index("doc_padded").using("gin", dsql`(' ' || ${t.body} || ' ') gin_trgm_ops`),
  ]);
  expect(ddl({ doc, fts })[0]).toBe(`CREATE TEXT SEARCH CONFIGURATION "cfg_de" (COPY = pg_catalog.german)`);
  expect(ddl({ doc })).toContain(
    `CREATE INDEX "doc_padded" ON ONLY "doc" USING gin ((' ' || "body" || ' ') gin_trgm_ops)`,
  );
  const db = await openDb(URL, { doc, fts }, { searchPath: await freshSchema() });
  const [r] = await db.sql<{ v: string; w: number }[]>`
    select unaccent('Plötzlich') as v, word_similarity('plotzlich', 'plotzlich papa') as w`;
  expect(r).toEqual({ v: "Plotzlich", w: 1 });
  await db.close();
});
