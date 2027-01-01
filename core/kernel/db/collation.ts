// Text order after a Postgres update (spec.md "Collations"): an image with another C library or ICU sorts text
// differently, so an index built before may miss rows or let duplicates in, and CREATE DATABASE (`restore`) refuses the
// old template. At start the affected indexes are rebuilt, then the recorded versions refreshed, which ends it.
import postgres from "postgres";
import type { Logger } from "../log.ts";

/** A collation of this database whose recorded version is not the library's, and which this role may refresh. */
const STALE = `l.collversion <> pg_collation_actual_version(l.oid) and pg_has_role(l.collowner, 'MEMBER')
  and l.collencoding in (-1, (select encoding from pg_database where datname = current_database()))`;
/** This database's default collation likewise. */
const STALE_DEFAULT = `(select datcollversion is not null and datcollversion <> pg_database_collation_actual_version(oid)
  from pg_database where datname = current_database())`;

/**
 * Checks the server's database and the ones beside it that Catodi needs: what `restore` kept, and `postgres` and
 * `template1`, which every new database comes from. Costs one query when nothing changed. Never throws: what fails is
 * logged, stays unmarked and is tried again at the next start.
 */
export async function refreshCollations(url: string, log: Logger): Promise<void> {
  try {
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    const due = await sql<{ name: string; allowed: boolean }[]>`
      select datname as name, pg_has_role(datdba, 'MEMBER') as allowed from pg_database
      where datallowconn and (datcollversion <> pg_database_collation_actual_version(oid)
          or (datname = current_database() and exists (select 1 from pg_collation l where ${sql.unsafe(STALE)})))
        and (datname = current_database() or (pg_has_role(datdba, 'MEMBER')
          and datname in (current_database() || '_before_restore', 'postgres', 'template1')))
      order by datname <> current_database()`.finally(() => sql.end());
    for (const { name, allowed } of due) {
      if (allowed) await refresh(url, name, log);
      else
        log("warn", "the database sorts text differently since a Postgres update; its owner must rebuild the indexes", {
          database: name,
          run: `REINDEX DATABASE "${name}"; ALTER DATABASE "${name}" REFRESH COLLATION VERSION;`,
        });
    }
  } catch (err) {
    log("error", "could not check the database's text order", { err });
  }
}

async function refresh(url: string, database: string, log: Logger): Promise<void> {
  const sql = postgres(url, { max: 1, database, onnotice: () => {} });
  try {
    // One server at a time: the second waits here and then finds nothing left to do.
    await sql`select pg_advisory_lock(hashtext('catodi.collations'))`;
    const [state] = await sql.unsafe<{ self: boolean; others: boolean }[]>(
      `select ${STALE_DEFAULT} as self, exists (select 1 from pg_collation l where ${STALE}) as others`,
    );
    if (!state?.self && !state?.others) return;
    // Something else holding a table (an old server still running) fails that index, not the start.
    await sql`set lock_timeout = '10s'`;
    const indexes = await sql.unsafe<{ name: string; table: string }[]>(
      `select format('%I.%I', n.nspname, c.relname) as name, i.indrelid::regclass::text as table
       from pg_index i join pg_class c on c.oid = i.indexrelid join pg_namespace n on n.oid = c.relnamespace
       where c.relkind = 'i' and c.relpersistence <> 't' and n.nspname !~ '^(pg_|information_schema$)'
         and exists (select 1 from unnest(i.indcollation::oid[]) o join pg_collation l on l.oid = o
           where (${STALE}) or (l.collprovider = 'd' and ${STALE_DEFAULT}))`,
    );
    const t0 = performance.now();
    log("info", "the database sorts text differently since a Postgres update: rebuilding its text indexes", {
      database,
      indexes: indexes.length,
    });
    let failed = 0;
    for (const { name, table } of indexes) {
      try {
        await sql.unsafe(`reindex index ${name}`);
      } catch (err) {
        failed++;
        // Code and names only: the detail of a duplicate (23505) quotes the row.
        log("error", "a text index could not be rebuilt; the next start tries again", {
          database,
          index: name,
          table,
          code: (err as { code?: string }).code,
          why: (err as { code?: string }).code === "23505" ? "the table holds duplicates the old index hid" : undefined,
        });
      }
    }
    if (failed) return;
    if (state.self)
      await sql.unsafe(
        `do $$ begin execute format('alter database %I refresh collation version', current_database()); end $$`,
      );
    await sql.unsafe(
      `do $$ declare c text; begin
         for c in select format('%I.%I', n.nspname, l.collname) from pg_collation l
           join pg_namespace n on n.oid = l.collnamespace where ${STALE}
         loop execute 'alter collation ' || c || ' refresh version'; end loop; end $$`,
    );
    log("info", "text indexes rebuilt", { database, ms: Math.round(performance.now() - t0) });
  } catch (err) {
    log("error", "could not rebuild the database's text indexes; the next start tries again", { database, err });
  } finally {
    await sql.end();
  }
}
