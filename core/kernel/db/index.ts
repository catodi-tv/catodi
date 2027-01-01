// The database (architecture §3, §14): Postgres through postgres.js and Drizzle pg-core. The Drizzle schema is the
// truth; drizzle-kit generates the SQL migrations from it (`bun run migration`, D25) and the server applies the
// pending ones at start, in one transaction under an advisory lock. Without a migrations folder (tests, which build a
// throwaway schema per file) the tables are created straight from the Drizzle schema (ddl.ts).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { BootError, defineModule } from "../module.ts";
import { refreshCollations } from "./collation.ts";
import { ddl } from "./ddl.ts";

export { ddl } from "./ddl.ts";

export type Sql = postgres.Sql;
export type Db = { sql: Sql; db: PostgresJsDatabase<Record<string, unknown>>; close: () => Promise<void> };
export type SchemaState = "created" | "ok" | "migrated" | "adopted" | "reset";

/** Which migrations ran. Not part of any module's schema. */
const APPLIED = "catodi_migrations";
/** The table the pre-D25 hash method left behind: a database that has it is adopted, then it is dropped. */
const OLD_MARK = "catodi_schema";

export const MISMATCH =
  "The database holds a different Catodi schema than this version's migrations expect. Export what you want to keep, " +
  "reset the database (bun run db:reset -- --yes, or a fresh Postgres volume), then import it; a staging server may " +
  "set CATODI_RESET_ON_SCHEMA_CHANGE=1 instead.";

export type Migration = { tag: string; hash: string; statements: string[] };

/** The migrations of a drizzle-kit folder, in journal order. */
export function readMigrations(dir: string): Migration[] {
  const journal = JSON.parse(readFileSync(join(dir, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
  return journal.entries.map(({ tag }) => {
    const text = readFileSync(join(dir, `${tag}.sql`), "utf8");
    return {
      tag,
      hash: createHash("sha256").update(text).digest("hex").slice(0, 16),
      // drizzle-kit writes "public"."x"; the tables belong in whatever schema `search_path` names.
      statements: text
        .replaceAll('"public".', "")
        .split("--> statement-breakpoint")
        .map((s) => s.trim())
        .filter(Boolean),
    };
  });
}

type Tx = postgres.TransactionSql;

/**
 * What the current schema holds, as comparable lines: enums, columns, constraints and indexes (not the bookkeeping
 * tables, not the schema's name). Two schemas with the same lines hold the same tables.
 */
export async function schemaLines(tx: Tx): Promise<string[]> {
  const [{ schema = "" } = {}] = await tx<{ schema: string }[]>`select current_schema() as schema`;
  const skip = [APPLIED, OLD_MARK];
  const rows = (
    await Promise.all([
      tx<{ l: string }[]>`
        select 'enum ' || t.typname || ' ' || string_agg(e.enumlabel, ',' order by e.enumsortorder) as l
        from pg_type t join pg_enum e on e.enumtypid = t.oid
        where t.typnamespace = current_schema()::regnamespace group by t.typname`,
      tx<{ l: string }[]>`
        select concat_ws(' ', 'column', table_name, column_name, data_type, udt_name, is_nullable, column_default,
          generation_expression, is_identity, identity_generation) as l
        from information_schema.columns
        where table_schema = current_schema() and table_name <> all(${skip})`,
      tx<{ l: string }[]>`
        select 'constraint ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) as l
        from pg_constraint
        where connamespace = current_schema()::regnamespace and conrelid::regclass::text <> all(${skip})`,
      tx<{ l: string }[]>`
        select 'index ' || indexdef as l from pg_indexes
        where schemaname = current_schema() and tablename <> all(${skip})`,
    ])
  ).flatMap((r) => r.map((x) => x.l));
  return rows.map((l) => l.replaceAll(`"${schema}".`, "").replaceAll(`${schema}.`, "")).sort();
}

/** Runs the migrations in a throwaway schema (inside the transaction) and returns what they build. */
async function linesOf(tx: Tx, migrations: Migration[]): Promise<string[]> {
  const name = `catodi_adopt_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const [{ path = "" } = {}] = await tx<{ path: string }[]>`select current_setting('search_path') as path`;
  await tx.unsafe(`CREATE SCHEMA "${name}"`);
  await tx.unsafe(`SET LOCAL search_path TO "${name}"`);
  for (const m of migrations) for (const s of m.statements) await tx.unsafe(s);
  const lines = await schemaLines(tx);
  await tx.unsafe(`SET LOCAL search_path TO ${path}`);
  await tx.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  return lines;
}

const tablesOf = async (tx: Tx) =>
  (
    await tx<{ name: string }[]>`
      select table_name as name from information_schema.tables where table_schema = current_schema()`
  ).map((r) => r.name);

/**
 * Brings the current schema (the first one on `search_path`) to the latest migration, and says what it did. An empty
 * schema gets every migration; a database the old hash method made (`catodi_schema`) is adopted when it holds exactly
 * what the first migration builds, so it keeps its data; anything else stops the boot with a `BootError`, or, with
 * `resetOnChange` (staging's emergency option, only for a Catodi database), is wiped and built anew. Safe when
 * several servers start at once.
 */
export async function migrate(
  sql: Sql,
  migrations: Migration[],
  opts: { resetOnChange?: boolean; applied?: string[] } = {},
): Promise<SchemaState> {
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('catodi.schema:' || current_schema()))`;
    const tables = await tablesOf(tx);
    const makeApplied = () =>
      tx.unsafe(
        `CREATE TABLE IF NOT EXISTS "${APPLIED}" ("tag" text PRIMARY KEY, "hash" text NOT NULL, "applied_at" timestamptz NOT NULL DEFAULT now())`,
      );
    const mark = (m: Migration) =>
      tx.unsafe(`INSERT INTO "${APPLIED}" ("tag", "hash") VALUES ($1, $2)`, [m.tag, m.hash]);
    const run = async (todo: Migration[]) => {
      for (const m of todo) {
        for (const s of m.statements) await tx.unsafe(s);
        await mark(m);
        opts.applied?.push(m.tag);
      }
    };
    const refuse = async (why: string): Promise<SchemaState> => {
      if (!opts.resetOnChange || !(tables.includes(APPLIED) || tables.includes(OLD_MARK))) {
        throw new BootError([`${MISMATCH} (${why})`]);
      }
      const [{ name = "public" } = {}] = await tx<{ name: string }[]>`select current_schema() as name`;
      await tx.unsafe(`DROP SCHEMA "${name}" CASCADE`);
      await tx.unsafe(`CREATE SCHEMA "${name}"`);
      await makeApplied();
      await run(migrations);
      return "reset";
    };

    const ran = tables.includes(APPLIED)
      ? await tx.unsafe<{ tag: string; hash: string }[]>(`SELECT "tag", "hash" FROM "${APPLIED}"`)
      : [];
    if (ran.length === 0) {
      if (tables.every((t) => t === APPLIED)) {
        await makeApplied();
        await run(migrations);
        return "created";
      }
      if (!tables.includes(OLD_MARK)) return refuse(`${tables.length} tables without a Catodi schema mark`);
      // The first migration is the baseline: the schema the hash method built before migrations existed.
      const [first, ...rest] = migrations;
      if (!first) return refuse("no migrations");
      const have = await schemaLines(tx);
      if (JSON.stringify(have) !== JSON.stringify(await linesOf(tx, [first]))) {
        return refuse("tables differ from the baseline migration");
      }
      await tx.unsafe(`DROP TABLE "${OLD_MARK}"`);
      await makeApplied();
      await mark(first);
      await run(rest);
      return "adopted";
    }
    const known = new Map(migrations.map((m) => [m.tag, m.hash]));
    const bad = ran.find((r) => known.get(r.tag) !== r.hash);
    if (bad) {
      return refuse(
        `migration ${bad.tag} ${known.has(bad.tag) ? "was changed after it ran" : "is newer than this server"}`,
      );
    }
    const done = new Set(ran.map((r) => r.tag));
    const todo = migrations.filter((m) => !done.has(m.tag));
    await run(todo);
    return todo.length ? "migrated" : "ok";
  }) as Promise<SchemaState>;
}

/** Without migrations (tests): creates the Drizzle schema on an empty database, does nothing on a filled one. */
async function createFromSchema(sql: Sql, statements: string[]): Promise<SchemaState> {
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('catodi.schema:' || current_schema()))`;
    if ((await tablesOf(tx)).length) return "ok";
    for (const s of statements) await tx.unsafe(s);
    return "created";
  }) as Promise<SchemaState>;
}

/** The Postgres extensions Catodi uses: trigram search and accent folding (products/video/search/spec.md). */
export const EXTENSIONS = ["pg_trgm", "unaccent"];

/**
 * Creates the extensions once per database, into `pg_catalog` so their functions, operators and dictionaries resolve
 * whatever `search_path` a schema runs with (a test schema has only itself on it). Needs a superuser, which the
 * bundled compose's database owner is.
 * ponytail: pg_catalog only; fall back to the default schema if a household ever runs a managed Postgres.
 */
export async function ensureExtensions(sql: Sql): Promise<void> {
  const have = (await sql<{ name: string }[]>`select extname as name from pg_extension`).map((r) => r.name);
  if (EXTENSIONS.every((e) => have.includes(e))) return;
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtext('catodi.extensions'))`;
    for (const e of EXTENSIONS) await tx.unsafe(`CREATE EXTENSION IF NOT EXISTS "${e}" SCHEMA pg_catalog`);
  });
}

/** Connects, makes sure the schema is in place, and returns the pool and the Drizzle handle. */
export async function openDb(
  url: string,
  schema: Record<string, unknown>,
  opts: { searchPath?: string; max?: number; resetOnChange?: boolean; migrations?: string } = {},
): Promise<Db & { schemaState: SchemaState; applied: string[] }> {
  const sql = postgres(url, {
    max: opts.max ?? 10,
    onnotice: () => {},
    // No JIT: compiling a big query took longer than running it (the charts' 250 ms had 30 ms of work).
    connection: { jit: "off", ...(opts.searchPath ? { search_path: opts.searchPath } : {}) },
  });
  try {
    await ensureExtensions(sql);
    /** The migrations this start ran (tags, in order): the boot log names them. */
    const applied: string[] = [];
    const schemaState = opts.migrations
      ? await migrate(sql, readMigrations(opts.migrations), { resetOnChange: opts.resetOnChange, applied })
      : await createFromSchema(sql, ddl(schema));
    return { sql, db: drizzle(sql, { schema }), close: () => sql.end({ timeout: 5 }), schemaState, applied };
  } catch (err) {
    await sql.end({ timeout: 1 });
    throw err;
  }
}

/**
 * `core.db`: listed right after `core.kernel` by every server. Modules that use tables list it in `needs` and get the
 * `Db` handle from `ctx.need(dbModule)`. Reads `DATABASE_URL` (declared by the kernel).
 */
export const dbModule = defineModule({
  id: "core.db",
  needs: ["core.kernel"],
  start: async (ctx): Promise<Db> => {
    const url = ctx.env.DATABASE_URL;
    if (!url) throw new BootError(["DATABASE_URL is not set"]);
    const resetOnChange = ctx.env.CATODI_RESET_ON_SCHEMA_CHANGE === "1";
    const migrations = ctx.env.CATODI_MIGRATIONS || undefined;
    await refreshCollations(url, ctx.log); // before the migrations: they read and write through these indexes
    const { schemaState, applied, ...db } = await openDb(url, { ...ctx.schema }, { resetOnChange, migrations });
    // The tags, so a check after a push sees which migrations this start ran.
    const ran = applied.length ? { migrations: applied } : undefined;
    if (schemaState === "reset")
      ctx.log(
        "warn",
        "database schema changed: CATODI_RESET_ON_SCHEMA_CHANGE wiped the database and created it anew",
        ran,
      );
    else ctx.log("info", `database schema: ${schemaState}`, ran);
    return db;
  },
});
