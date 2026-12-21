// W7.4 acceptance: Music's household bundle. Export → reset → import keeps persons, profiles, favourites, followed
// artists, playlists and the play history, on the server's real schema; the guard below makes every per-person and
// per-profile music table a decision.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportBundle, importBundle, RULES } from "@catodi/backup";
import { registry } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { MUSIC_MODULES } from "@catodi/music";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import postgres from "postgres";
import { MODULES } from "./app.ts";
import { exportCmd, importCmd } from "./cli.ts";

/** Per-person and per-profile music tables that stay out of the bundle, with the reason (products/music/admin/spec.md). */
const LEFT_OUT: Record<string, string> = {
  music_playback_pref:
    "levelling and gapless go back to their defaults after a reset (MUSIC-14 in docs/handoff.md: bundle it with the household)",
  music_queue: "where playback is right now; a reset starts with an empty queue",
  music_renderer_pref:
    "renderers are not bundled (the phones find them again), so their favourites cannot point at them",
  music_sync_receipt: "dedupes the phones' offline outboxes for this server; a reset server pairs the phones anew",
  music_connection: "holds the ListenBrainz and Last.fm tokens (secrets stay behind): each profile connects again",
  music_scrobble_outbox: "listens waiting for a connection that does not travel",
  music_mix: "the day's mixes; made anew from the bundled history on the first read",
  music_radio_state: "where a radio is right now; a reset starts it over",
  music_podcast_subscription:
    "points at podcasts, which are not bundled (their feeds are fetched again); subscribe again after a reset",
  music_episode_progress: "points at podcast episodes, which are not bundled",
};

const schema = registry(MODULES).schema;

test("every music table that belongs to a person or a profile is bundled or left out with a reason", () => {
  const bundled = new Set(RULES.map((r) => r.table));
  const owned = MUSIC_MODULES.flatMap((m) => Object.values(m.schema ?? {}))
    .filter((v) => is(v, PgTable))
    .map((v) => getTableConfig(v as PgTable))
    .filter((t) =>
      t.foreignKeys.some((fk) => ["person", "profile"].includes(getTableConfig(fk.reference().foreignTable).name)),
    )
    .map((t) => t.name);
  expect(owned).toContain("music_taste");
  expect(owned.filter((t) => !bundled.has(t) && !LEFT_OUT[t])).toEqual([]);
  expect(Object.keys(LEFT_OUT).filter((t) => bundled.has(t))).toEqual([]);
});

const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const pg = postgres(DB, { max: 1, onnotice: () => {} });
const schemas: string[] = [];
const fresh = async () => {
  const s = `music_bundle_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
  await pg.unsafe(`CREATE SCHEMA "${s}"`);
  schemas.push(s);
  return `${DB}?search_path=${s}`;
};
const tmp = mkdtempSync(join(tmpdir(), "catodi-music-bundle-"));
afterAll(async () => {
  for (const s of schemas) await pg.unsafe(`DROP SCHEMA "${s}" CASCADE`);
  await pg.end();
  rmSync(tmp, { recursive: true, force: true });
});

const US = "us_01kav9ft00b9d5mpjtb9d5mpjt";
const KID = "us_01kav9ft00b9d5mpjtb9d5mpjv";
const PR = "pr_01kav9ft00b9d5mpjtb9d5mpjt";
const PK = "pr_01kav9ft00b9d5mpjtb9d5mpjv";
const sealer = { seal: (plain: string) => `v1.test${plain.length}` };

async function household(url: string) {
  const db = await openDb(url, schema, { max: 2 });
  const s = db.sql;
  await s`INSERT INTO person (id, name, language, email, created_at) VALUES
    (${US}, 'Max', 'it', 'm@example.test', now()), (${KID}, 'Kid', 'de', NULL, now())`;
  await s`INSERT INTO profile (id, person_id, name, kids_max_age, audio_languages, subtitle_languages, subtitle_mode,
    chips, created_at) VALUES (${PR}, ${US}, 'Max', NULL, '["it"]', '[]', 'off', '[]', now()),
    (${PK}, ${KID}, 'Kid', 6, '["de"]', '[]', 'off', '[]', now())`;
  await s`INSERT INTO music_taste (profile_id, kind, ref_id, favourite, favourited_at, disliked, rating, updated_at)
    VALUES (${PR}, 'track', 'tr_1', true, now(), false, 5, now()), (${PR}, 'album', 'al_1', true, now(), false, NULL, now()),
    (${PK}, 'artist', 'ar_1', false, NULL, true, 2, now())`;
  await s`INSERT INTO music_follow (profile_id, artist_id, followed_at) VALUES (${PR}, 'ar_1', now())`;
  await s`INSERT INTO music_playlist (id, owner_id, name, kind, created_at, updated_at)
    VALUES ('pl_1', ${PR}, 'Morgen', 'plain', now(), now())`;
  await s`INSERT INTO music_playlist_item (id, playlist_id, track_id, position, added_by, added_at) VALUES
    ('pi_1', 'pl_1', 'tr_2', 0, ${PR}, now()), ('pi_2', 'pl_1', 'tr_1', 1, NULL, now())`;
  await s`INSERT INTO music_play (id, person_id, profile_id, track_id, started_at, played_ms, completed) VALUES
    ('e1', ${US}, ${PR}, 'tr_1', '2026-11-24T10:00:00Z', 180000, true),
    ('e2', ${KID}, NULL, 'tr_2', '2026-11-24T11:00:00Z', 1000, false)`;
  return db;
}

// `seq` is each server's own arrival order (not bundled), so it is left out of the comparison.
const rows = async (sql: postgres.Sql, table: string, order: string) =>
  sql
    .unsafe(`SELECT * FROM "${table}" ORDER BY ${order}`)
    .then((r) => JSON.parse(JSON.stringify(r)).map(({ seq: _, ...row }: Record<string, unknown>) => row));

const KEPT = [
  ["person", "id"],
  ["profile", "id"],
  ["music_taste", "profile_id, kind, ref_id"],
  ["music_follow", "profile_id, artist_id"],
  ["music_playlist", "id"],
  ["music_playlist_item", "id"],
  ["music_play", "person_id, id"],
] as const;

test("export → reset → import keeps persons, profiles, favourites, follows, playlists and history", async () => {
  const a = await household(await fresh());
  const bundle = await exportBundle(a.sql, schema, { secretSettings: [] });
  expect(bundle.tables.music_taste).toHaveLength(3);
  expect(bundle.tables.music_play).toHaveLength(2);
  expect(Object.keys((bundle.tables.music_play as Record<string, unknown>[])[0] ?? {})).not.toContain("seq");

  // The reset: a fresh database; the rescan brings the tracks back later under the same IDs.
  const b = await openDb(await fresh(), schema, { max: 2 });
  const dry = await importBundle(b.sql, schema, bundle, { dryRun: true, tokenbox: sealer });
  expect(dry.counts).toMatchObject({
    person: 2,
    profile: 2,
    music_taste: 3,
    music_follow: 1,
    music_playlist: 1,
    music_playlist_item: 2,
    music_play: 2,
  });
  expect(dry.parked).toBe(0);
  expect(dry.needInvite.sort()).toEqual(["Kid", "Max"]);
  await importBundle(b.sql, schema, bundle, { dryRun: false, tokenbox: sealer });
  for (const [t, o] of KEPT) expect(await rows(b.sql, t, o)).toEqual(await rows(a.sql, t, o));
  // Imported listens take this server's own numbers (the dry run used some up), so its scrobbler's cursor counts on.
  const seqs = await b.sql<{ n: number }[]>`SELECT count(DISTINCT seq)::int AS n FROM music_play WHERE seq > 0`;
  expect(seqs[0]?.n).toBe(2);
  // A second import never merges two households.
  await expect(importBundle(b.sql, schema, bundle, { dryRun: false, tokenbox: sealer })).rejects.toThrow(
    "already has 2 people",
  );
  await a.close();
  await b.close();
});

test("the music CLI: export, dry run, import into a fresh database, refusal on a used one", async () => {
  const from = await fresh();
  const a = await openDb(from, schema, { max: 1 });
  await a.sql`INSERT INTO person (id, name, language, email, created_at) VALUES (${US}, 'Max', 'it', NULL, now())`;
  await a.close();
  const out: string[] = [];
  const file = join(tmp, "music.json");
  expect(await exportCmd([file], from, (l) => out.push(l))).toBe(0);
  expect(out.at(-1)).toContain("1 people");
  const to = await fresh();
  const env = { CATODI_DATA: tmp };
  out.length = 0;
  expect(await importCmd([file, "--dry-run"], to, env, (l) => out.push(l))).toBe(0);
  expect(out[0]).toBe("Dry run: nothing was written.");
  expect(await importCmd([file], to, env, (l) => out.push(l))).toBe(0);
  expect(out.at(-1)).toContain("docker compose restart catodi-music");
  out.length = 0;
  expect(await importCmd([file], to, env, (l) => out.push(l))).toBe(1);
  expect(out[0]).toContain("Refused");
  expect(await importCmd([], to, env, (l) => out.push(l))).toBe(1);
});
