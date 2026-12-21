import { afterAll, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { registry } from "@catodi/kernel";
import { readMigrations, schemaLines } from "@catodi/kernel/db";
import { MODULES as musicModules } from "@catodi/music-server/app.ts";
import { MODULES as videoModules } from "@catodi/server/app.ts";
import { TEST_DATABASE_URL, testDb } from "@catodi/testdb";
import postgres from "postgres";
import { generate, sqlFiles } from "./index.ts";

const ROOT = resolve(import.meta.dir, "../..");
const dbs: { drop: () => Promise<void> }[] = [];
afterAll(async () => {
  for (const d of dbs) await d.drop();
});

// The migrations are generated from the Drizzle schema by drizzle-kit, plus hand-written SQL drizzle-kit cannot see
// (the text search configurations). Applying them must build exactly what the server's Drizzle schema declares;
// this is what catches a hand-written part that drifted from the schema.
for (const [name, modules, dir] of [
  ["catodi", videoModules, "servers/catodi/migrations"],
  ["music", musicModules, "servers/music/migrations"],
] as const) {
  test(`${name}: the migrations build the same tables as the Drizzle schema`, async () => {
    const schema = registry([...modules]).schema;
    const fromSchema = await testDb(schema);
    const fromMigrations = await testDb({}); // an empty schema to run the migrations in
    dbs.push(fromSchema, fromMigrations);
    const sql = postgres(TEST_DATABASE_URL, {
      max: 1,
      onnotice: () => {},
      connection: { search_path: fromMigrations.schema },
    });
    try {
      for (const m of readMigrations(join(ROOT, dir))) for (const s of m.statements) await sql.unsafe(s);
      const lines = (s: postgres.Sql) => s.begin((tx) => schemaLines(tx));
      const a = await lines(fromSchema.sql);
      const b = await lines(sql);
      expect(b.filter((l) => !a.includes(l))).toEqual([]);
      expect(a.filter((l) => !b.includes(l))).toEqual([]);
      expect(a.length).toBeGreaterThan(50);
    } finally {
      await sql.end();
    }
  });
}

test("catodi: downloads asked with the old preset names get the new ones", async () => {
  const db = await testDb({});
  dbs.push(db);
  const sql = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {}, connection: { search_path: db.schema } });
  try {
    const all = readMigrations(join(ROOT, "servers/catodi/migrations"));
    const at = all.findIndex((m) => m.tag.endsWith("_download-preset-names"));
    for (const m of all.slice(0, at)) for (const s of m.statements) await sql.unsafe(s);
    await sql`insert into person (id, name, language, created_at) values ('pe_1', 'A', 'en', now())`;
    for (const [i, p] of ["high", "medium", "low", "original"].entries()) {
      if (p !== "original")
        await sql`insert into download_file (fingerprint, version_id, preset, spec, state, created_at)
          values (${`f${i}`}, 've', ${p}, '{}', 'ready', now())`;
      await sql`insert into download (id, person_id, item_id, copy_id, version_id, preset, audio, subtitles, fingerprint, created_at, last_access_at)
        values (${`dl_${i}`}, 'pe_1', 'it', 'co', 've', ${p}, '[]', '[]', ${`f${i}`}, now(), now())`;
    }
    for (const m of all.slice(at)) for (const s of m.statements) await sql.unsafe(s);
    expect((await sql`select preset from download order by id`).map((r) => r.preset)).toEqual([
      "lower",
      "hd",
      "sd",
      "original",
    ]);
    expect((await sql`select preset from download_file order by fingerprint`).map((r) => r.preset)).toEqual([
      "lower",
      "hd",
      "sd",
    ]);
  } finally {
    await sql.end();
  }
});

test("the check sees a schema that has no migration yet, and a drizzle-kit run on a current folder adds nothing", () => {
  const tmp = mkdtempSync(join(tmpdir(), "catodi-migration-test-"));
  try {
    cpSync(join(ROOT, "servers/music/migrations"), tmp, { recursive: true });
    expect(generate("music", tmp)).toMatchObject({ ok: true, changed: false });
    const n = sqlFiles(tmp).length;
    // Pretend the last migration never knew one table: the schema now has a change without a migration.
    const snap = join(tmp, `meta/${String(n - 1).padStart(4, "0")}_snapshot.json`);
    const json = JSON.parse(readFileSync(snap, "utf8"));
    delete json.tables[Object.keys(json.tables)[0] as string];
    writeFileSync(snap, JSON.stringify(json));
    expect(generate("music", tmp)).toMatchObject({ ok: true, changed: true });
    expect(sqlFiles(tmp)).toHaveLength(n + 1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  // Two drizzle-kit runs: about 2 s each idle, over 5 s together on busy cores (28 Nov); work, not a wait.
}, 60_000);

// 0006 gave music_play a `seq`; before it the scrobble cursor held the last play's start time in ms. The migration
// must move the cursor onto the new numbering: listens stored so far count as taken, the next one is taken.
test("music 0006: the scrobble cursor moves from a timestamp to the last seq, and a new listen is past it", async () => {
  const t = await testDb({});
  dbs.push(t);
  const sql = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {}, connection: { search_path: t.schema } });
  try {
    const all = readMigrations(join(ROOT, "servers/music/migrations"));
    const at = all.findIndex((m) => m.tag === "0006_play_per_profile");
    expect(at).toBeGreaterThan(0);
    for (const m of all.slice(0, at)) for (const s of m.statements) await sql.unsafe(s);
    const now = new Date("2026-11-27T12:00:00Z");
    await sql`insert into person (id, name, language, created_at) values ('pe1', 'Anna', 'en', ${now})`;
    for (const id of ["a", "b"])
      await sql`insert into music_play (person_id, id, track_id, started_at, played_ms, completed)
        values ('pe1', ${id}, 'tr1', ${now}, 200000, true)`;
    await sql`insert into music_scrobble_cursor (id, seq) values (1, ${now.getTime()})`;

    for (const m of all.slice(at)) for (const s of m.statements) await sql.unsafe(s);

    const [cur] = await sql<{ seq: string }[]>`select seq from music_scrobble_cursor where id = 1`;
    expect(Number(cur?.seq)).toBe(2); // both existing rows got numbers, and the cursor sits on the last
    await sql`insert into music_play (person_id, id, track_id, started_at, played_ms, completed)
      values ('pe1', 'c', 'tr1', ${now}, 200000, true)`;
    // The scrobbler's read (music.taste playsAfter): plays past the cursor, in seq order.
    const next = await sql<{ id: string }[]>`select id from music_play where seq > ${cur?.seq ?? 0} order by seq`;
    expect(next.map((r) => r.id)).toEqual(["c"]);
  } finally {
    await sql.end();
  }
});
