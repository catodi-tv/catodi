// A database of its own: the recorded collation version belongs to a whole database, not to a schema.
import { afterAll, expect, test } from "bun:test";
import postgres from "postgres";
import { createLogger } from "../log.ts";
import { refreshCollations } from "./collation.ts";

const URL = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `catodi_collation_${crypto.randomUUID().slice(0, 8)}`;
const own = Object.assign(new globalThis.URL(URL), { pathname: `/${name}` }).href;
const admin = postgres(URL, { max: 1, onnotice: () => {} });
await admin.unsafe(`create database ${name}`);
const sql = postgres(own, { max: 1, onnotice: () => {} });
await sql.unsafe(`
  create table film (id int primary key, name text not null);
  create index film_name on film (name);
  create index film_plain on film (name collate "C");
  insert into film values (1, 'Lamplight Bay'), (2, 'Lamplight Bay')`);
afterAll(async () => {
  await sql.end();
  await admin.unsafe(`drop database ${name}`);
  await admin.end();
});

const run = async () => {
  const lines: Record<string, unknown>[] = [];
  await refreshCollations(
    own,
    createLogger("info", (line) => lines.push(JSON.parse(line))),
  );
  return lines.filter((l) => l.database === name);
};
const version = async () =>
  (
    await sql`select datcollversion = pg_database_collation_actual_version(oid) as ok
    from pg_database where datname = ${name}`
  )[0]?.ok;
/** What a Postgres image with another C library leaves behind. */
const age = () => sql`update pg_database set datcollversion = '0.1' where datname = ${name}`;
const files = async () =>
  Object.fromEntries(
    (
      await sql`select relname, pg_relation_filenode(oid)::text as file from pg_class
      where relname in ('film_name', 'film_plain', 'film_pkey')`
    ).map((r) => [r.relname, r.file]),
  );

test("a new C library: text indexes are rebuilt once and the version recorded", async () => {
  expect(await run()).toEqual([]); // nothing changed: nothing is done
  const before = await files();
  await age();
  // Two servers starting at once: one rebuilds, the other finds it done.
  const lines = (await Promise.all([run(), run()])).flat();
  expect(lines.map((l) => [l.level, l.indexes])).toEqual([
    ["info", 1],
    ["info", undefined],
  ]);
  expect(await version()).toBe(true);
  const after = await files();
  expect(after.film_name).not.toBe(before.film_name);
  expect([after.film_plain, after.film_pkey]).toEqual([before.film_plain, before.film_pkey]); // not sorted by language
  expect(await run()).toEqual([]);
});

test("duplicates the old index hid: logged without the row, not marked done, the rest still rebuilt", async () => {
  // The catalogue is edited to get a unique index that holds duplicates, as a wrong sort order lets in.
  await sql.unsafe(`create index film_once on film (name);
    update pg_index set indisunique = true where indexrelid = 'film_once'::regclass`);
  await age();
  const before = await files();
  const lines = await run();
  const error = lines.find((l) => l.level === "error");
  expect(error).toMatchObject({ index: "public.film_once", table: "film", code: "23505" });
  expect(JSON.stringify(lines)).not.toContain("Lamplight");
  expect(await version()).toBe(false);
  expect((await files()).film_name).not.toBe(before.film_name);
  expect((await sql`select count(*)::int as n from film`)[0]?.n).toBe(2);
  await sql`delete from film where id = 2`;
  expect((await run()).some((l) => l.level === "error")).toBe(false); // the next start
  expect(await version()).toBe(true);
});
