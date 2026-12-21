// The household bundle on the real schema (core/backup spec, roadmap W6.8 acceptance): a household on the test
// library is exported, the database reset, the bundle imported and the library scanned again; every person, profile,
// play state and catalogue ID comes back. Then the same through the CLI: dry run, import, restore, export.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportBundle, importBundle, RULES } from "@catodi/backup";
import { catalogueId, keys } from "@catodi/ids";
import { registry } from "@catodi/kernel";
import postgres from "postgres";
import { videoKit } from "../../products/video/catalog/testkit.ts";
import { MODULES } from "./app.ts";
import { exportCmd, importCmd, restoreCmd } from "./cli.ts";

const full = registry(MODULES).schema;
const secretSettings = registry(MODULES)
  .settings.filter((s) => s.secret)
  .map((s) => s.key);
const sealer = { seal: (plain: string) => `v1.test${plain.length}` };
const tmp = mkdtempSync(join(tmpdir(), "catodi-bundle-"));
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const admin = postgres(DB, { max: 1, onnotice: () => {} });
const schemas: string[] = [];
const fresh = async () => {
  const s = `bundle_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
  await admin.unsafe(`CREATE SCHEMA "${s}"`);
  schemas.push(s);
  return `${DB}?search_path=${s}`;
};

const FILES = [
  "de/Der Pate (1972) [tmdbid-238]/Der.Pate.1972.German.mkv",
  "de/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv",
  "de/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E02.mkv",
];
// The film was first seen unmatched and kept that ID when it was matched (ids spec §3): only `id_key` knows it.
const PATE = catalogueId("ti", keys.name("Der Pate", 1972));
const PR = "pr_01kav9ft00b9d5mpjtb9d5mpjt";
const US = "us_01kav9ft00b9d5mpjtb9d5mpjt";

const a = await videoKit({ schema: full });
const b = await videoKit({ schema: full });
afterAll(async () => {
  await a.close();
  await b.close();
  for (const s of schemas) await admin.unsafe(`DROP SCHEMA "${s}" CASCADE`);
  await admin.end();
  rmSync(tmp, { recursive: true, force: true });
});

await a.db.sql`INSERT INTO id_key (kind, key, id) VALUES ('ti', ${keys.name("Der Pate", 1972)}, ${PATE}),
  ('ti', ${keys.tmdb("movie", 238)}, ${PATE})`;
a.write(...FILES);
const lib = await a.library("de", "de");
await a.scan(lib.id);
await a.refreshAll();

const at = "2026-11-24T10:00:00Z";
await a.db.sql`INSERT INTO person (id, name, language, email, created_at)
  VALUES (${US}, 'Max', 'de', 'm@example.test', ${at})`;
await a.db.sql`INSERT INTO identity (person_id, kind, subject, secret, created_at)
  VALUES (${US}, 'password', 'max', '$argon2id$v=19$hash', ${at})`;
await a.db.sql`INSERT INTO role_grant (person_id, role, flags, updated_at) VALUES (${US}, 'admin', '{}', ${at})`;
await a.db.sql`INSERT INTO profile (id, person_id, name, pin_hash, audio_languages, subtitle_languages, subtitle_mode,
  chips, created_at) VALUES (${PR}, ${US}, 'Kinderzimmer Nachmittagsprogramm', '$argon2id$pin', '["de","it"]', '[]',
  'forced', '[]', ${at})`;
const items = (k: typeof a) =>
  k.db.sql<{ id: string; title_id: string }[]>`SELECT id, title_id FROM item ORDER BY id`.then((r) => [...r]);
const before = await items(a);
const film = before.find((i) => i.title_id === PATE);
if (!film) throw new Error("fixture: the film is not placed under its old ID");
await a.db.sql`INSERT INTO play_state (profile_id, item_id, position_ms, audio_lang, watched, play_count, updated_at)
  VALUES (${PR}, ${film.id}, 4200000, 'de', false, 1, ${at})`;
await a.db.sql`INSERT INTO play_event (profile_id, item_id, at) VALUES (${PR}, ${film.id}, ${at})`;
await a.db.sql`INSERT INTO list (id, profile_id, kind, created_at, updated_at)
  VALUES ('ls_01kav9ft00b9d5mpjtb9d5mpjt', ${PR}, 'watchlist', ${at}, ${at})`;
await a.db.sql`INSERT INTO list_entry (list_id, ref, position, added_at)
  VALUES ('ls_01kav9ft00b9d5mpjtb9d5mpjt', ${PATE}, 1024, ${at})`;
await a.db.sql`INSERT INTO setting (key, value, updated_at, updated_by)
  VALUES ('server.name', '"Wohnzimmer"', ${at}, ${US})`;

const rows = (k: typeof a, table: string, order: string) => k.db.sql.unsafe(`SELECT * FROM ${table} ORDER BY ${order}`);
const KEPT: [string, string][] = [
  ["person", "id"],
  ["identity", "person_id"],
  ["role_grant", "person_id"],
  ["profile", "id"],
  ["library", "id"],
  ["library_path", "path"],
  ["id_key", "kind, key"],
  ["play_state", "profile_id"],
  ["play_event", "profile_id"],
  ["list", "id"],
  ["list_entry", "ref"],
];

test("export, reset, import and a rescan keep every person, profile, play state and catalogue ID", async () => {
  const bundle = JSON.parse(JSON.stringify(await exportBundle(a.db.sql, full, { secretSettings })));
  expect(bundle.tables.title).toBeUndefined(); // titles and files come back with the rescan
  expect(bundle.tables.media_file).toBeUndefined();
  const report = await importBundle(b.db.sql, full, bundle, { dryRun: false, tokenbox: sealer });
  expect(report.idConflicts).toBe(0);
  for (const f of FILES) b.write(f);
  await b.scan(lib.id);
  await b.refreshAll();
  for (const [t, order] of KEPT)
    expect({ t, rows: await rows(b, t, order) }).toEqual({ t, rows: await rows(a, t, order) });
  expect(await items(b)).toEqual(before);
  expect(before.some((i) => i.title_id === PATE)).toBe(true);
  const ids = (k: typeof a) => k.db.sql`SELECT id FROM media_file UNION ALL SELECT id FROM title ORDER BY 1`;
  expect(await ids(b)).toEqual(await ids(a));
  expect((await b.db.sql`SELECT value FROM setting WHERE key = 'server.name'`)[0]?.value).toBe("Wohnzimmer");
});

test("the CLI: export to a file, a dry run that writes nothing, import, then a second import refuses", async () => {
  const file = join(tmp, "bundle.json");
  // The CLI checks the schema it opens against the server's, so it works on a fresh schema of its own.
  const copy = await fresh();
  const bundle = await exportBundle(a.db.sql, full, { secretSettings });
  const cs = postgres(copy, { max: 1, onnotice: () => {} });
  const lines: string[] = [];
  const out = (l: string) => lines.push(l);
  writeFileSync(file, JSON.stringify(bundle));
  const env = { CATODI_DATA: tmp };
  expect(await importCmd([file, "--dry-run"], copy, env, out)).toBe(0);
  expect(lines[0]).toBe("Dry run: nothing was written.");
  expect(lines).toContain("  Max <m@example.test>: password");
  expect((await cs`SELECT count(*)::int AS n FROM person`)[0]?.n).toBe(0);
  lines.length = 0;
  expect(await importCmd([file], copy, env, out)).toBe(0);
  expect(lines.at(-1)).toContain("docker compose restart catodi");
  expect((await cs`SELECT name FROM profile`)[0]?.name).toBe("Kinderzimmer Nachmittagsprogramm");
  lines.length = 0;
  expect(await importCmd([file], copy, env, out)).toBe(1);
  expect(lines.join("\n")).toMatch(/Refused: this database already has 1 people/);

  const again = join(tmp, "again.json");
  expect(await exportCmd([again], copy, out)).toBe(0);
  expect(JSON.parse(readFileSync(again, "utf8")).tables.play_state).toEqual(bundle.tables.play_state);
  // Without a file it goes into the backup folder, named by the clock.
  await cs`INSERT INTO setting (key, value, updated_at, updated_by)
    VALUES ('backup.folder', ${cs.json(tmp)}, now(), 'system') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  lines.length = 0;
  expect(await exportCmd([], copy, out, () => Date.UTC(2026, 10, 25, 3, 15))).toBe(0);
  expect(lines[0]).toStartWith(`Wrote ${join(tmp, "catodi-20261125-031500.json")}: 1 people`);
  await cs.end();
});

test("the CLI refuses a broken file and a wrong flag", async () => {
  const lines: string[] = [];
  const out = (l: string) => lines.push(l);
  const bad = join(tmp, "bad.json");
  writeFileSync(bad, "{not json");
  const url = await fresh();
  expect(await importCmd([bad], url, {}, out)).toBe(1);
  expect(lines.pop()).toBe(`${bad} is not JSON`);
  writeFileSync(bad, JSON.stringify({ format: "catodi-household", shape: "old", tables: {} }));
  expect(await importCmd([bad], url, {}, out)).toBe(1);
  expect(lines.pop()).toMatch(/another shape/);
  expect(await importCmd([bad, "--force"], url, {}, out)).toBe(1);
  expect(lines.pop()).toMatch(/^usage/);
});

test("restore swaps the backup in and keeps what it replaced; a failed one changes nothing", async () => {
  const name = `restore-${crypto.randomUUID().slice(0, 8)}`; // a hyphen, as in Music's own database name
  const url = new URL(DB);
  url.pathname = `/${name}`;
  const lines: string[] = [];
  const out = (l: string) => lines.push(l);
  const env = { CATODI_DATA: tmp };
  const read = async (q: string) => {
    const s = postgres(url.href, { max: 1, onnotice: () => {} });
    try {
      return await s.unsafe(q);
    } finally {
      await s.end();
    }
  };
  // A session ends a moment after its client closed.
  const idle = async () => {
    while ((await admin`SELECT 1 FROM pg_stat_activity WHERE datname = ${name}`).length) await Bun.sleep(20);
  };
  await admin`CREATE DATABASE ${admin(name)}`;
  try {
    await read("CREATE TABLE film (n int); INSERT INTO film VALUES (2)");
    const file = join(tmp, "swap.json");
    writeFileSync(file, JSON.stringify(await exportBundle(a.db.sql, full, { secretSettings, now: Date.now })));

    const open = postgres(url.href, { max: 1 });
    await open`SELECT 1`;
    expect(await restoreCmd([file], url.href, env, out)).toBe(1);
    expect(lines.pop()).toMatch(/still running.*docker compose stop catodi/);
    await open.end();

    const broken = join(tmp, "broken.json");
    writeFileSync(broken, "not json");
    await idle();
    expect(await restoreCmd([broken], url.href, env, out)).toBe(1);
    expect(lines.pop()).toBe("Nothing was changed.");
    expect(await restoreCmd([join(tmp, "gone.dump")], url.href, env, out)).toBe(1);
    expect((await read("SELECT n FROM film"))[0]?.n).toBe(2);

    // Twice: the second restore replaces the copy the first one kept.
    for (const _ of [1, 2]) {
      await idle();
      expect(await restoreCmd([file], url.href, env, out)).toBe(0);
    }
    expect(await read("SELECT 1 FROM person")).not.toHaveLength(0);
    expect(await read("SELECT 1 FROM pg_tables WHERE tablename = 'film'")).toHaveLength(0);
  } finally {
    for (const d of [name, `${name}_before_restore`, `${name}_restoring`])
      await admin`DROP DATABASE IF EXISTS ${admin(d)} WITH (FORCE)`;
  }
});

test("every table with a person or profile column is bundled or left out with a reason", async () => {
  // Per-person and per-profile tables that stay out of the bundle, with the reason (core/backup/spec.md).
  const LEFT_OUT: Record<string, string> = {
    agent_token: "agent tokens are secrets; each agent is connected again",
    content_report: "a report about the catalogue, whose titles the rescan rebuilds",
    credit: "a cast credit: its person is a catalogue person, rebuilt by the enrich",
    download: "offline copies live on the devices, which pair again",
    playback_session: "a playback that runs right now",
    profile_device: "the profile a device opens with; the devices sign in again",
    recovery_token: "a short-lived recovery link",
    report: "playback reports are diagnostics of this server",
    session: "sign-ins; everyone signs in again",
    share_link: "share links are left out (spec.md)",
    totp: "the TOTP secrets stay behind and are counted in the report",
  };
  const bundled = new Set(RULES.map((r) => r.table));
  const owned = (
    await a.db.sql<{ t: string }[]>`SELECT DISTINCT table_name AS t FROM information_schema.columns
      WHERE table_schema = ${a.db.schema} AND column_name IN ('person_id', 'profile_id') ORDER BY 1`
  ).map((r) => r.t);
  expect(owned).toContain("play_state");
  expect(owned.filter((t) => !bundled.has(t) && !LEFT_OUT[t])).toEqual([]);
  expect(Object.keys(LEFT_OUT).filter((t) => bundled.has(t))).toEqual([]);
});
