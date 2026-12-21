// The user-state merge on Catodi Music's real schema (core/backup merge-spec.md): listens, favourites, ratings, follows
// and playlists merged additively and repeatably; a newer change here wins, a removed playlist entry stays removed.
import { afterAll, expect, test } from "bun:test";
import { mergeState, readStateFile } from "@catodi/backup";
import { registry } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import postgres from "postgres";
import { MODULES } from "./app.ts";

const schema = registry(MODULES).schema;
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const pg = postgres(DB, { max: 1, onnotice: () => {} });
const name = `music_merge_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const db = await openDb(`${DB}?search_path=${name}`, schema, { max: 2 });
const s = db.sql;
afterAll(async () => {
  await db.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
});

const US = "us_01kav9ft00b9d5mpjtb9d5mpjt";
const PR = "pr_01kav9ft00b9d5mpjtb9d5mpjt";
const now = () => Date.parse("2026-12-01T12:00:00Z");
await s`INSERT INTO person (id, name, language, email, created_at) VALUES (${US}, 'Mia', 'en', 'mia@example.test', now())`;
await s`INSERT INTO profile (id, person_id, name, kids_max_age, audio_languages, subtitle_languages, subtitle_mode, chips,
  created_at) VALUES (${PR}, ${US}, 'Mia', NULL, '["en"]', '[]', 'off', '[]', now())`;
await s`INSERT INTO library (id, name, created_at) VALUES ('lb_1', 'Music', now())`;
await s`INSERT INTO media_file (id, library_id, path, size, mtime, dev, inode, fp_quick, added_at, seen_at) VALUES
  ('mf_1', 'lb_1', '/music/a/1.flac', 1, now(), 1, '1', 'x', now(), now()),
  ('mf_2', 'lb_1', '/music/a/2.flac', 1, now(), 1, '2', 'y', now(), now())`;
await s`INSERT INTO artist (id, name, sort_name, mbid, search) VALUES ('ar_1', 'Band', 'Band', 'mb-artist', 'band')`;
await s`INSERT INTO album (id, title, sort_title, added_at, mbid, search) VALUES ('al_1', 'LP', 'LP', now(), 'mb-release', 'lp')`;
await s`INSERT INTO track (id, file_id, album_id, title, sort_title, duration_ms, codec, lossless, sample_rate, read_path,
  read_size, read_mtime, rules, mbid, album_tags, untagged, search) VALUES
  ('tr_1', 'mf_1', 'al_1', 'One', 'One', 200000, 'flac', true, 44100, '/music/a/1.flac', 1, now(), 'r', 'mb-rec-1', '{}', '{}', 'one'),
  ('tr_2', 'mf_2', 'al_1', 'Two', 'Two', 180000, 'flac', true, 44100, '/music/a/2.flac', 1, now(), 'r', NULL, '{}', '{}', 'two')`;

const file = (o: { plays?: number; rating?: number; ratingAt?: string } = {}) =>
  readStateFile({
    format: "catodi-user-state",
    version: 1,
    source: "old-server",
    people: [
      {
        key: "m",
        name: "Mia",
        email: "MIA@example.test",
        video: { plays: [] },
        music: {
          plays: [{ ref: ["mbid:MB-REC-1"], playCount: o.plays ?? 2, lastPlayedAt: "2026-11-01T10:00:00Z" }],
          favourites: [
            { kind: "track", ref: ["path:/old/a/2.flac"], at: "2026-10-01T10:00:00Z" },
            { kind: "album", ref: ["mbid:mb-release"] },
          ],
          ratings: [
            { kind: "track", ref: ["mbid:mb-rec-1"], rating: o.rating ?? 4, at: o.ratingAt ?? "2026-10-01T10:00:00Z" },
          ],
          follows: [{ ref: ["mbid:unknown", "name:Band"] }],
          playlists: [
            { key: "p", name: "Mix", entries: [{ ref: ["mbid:mb-rec-1"] }, { ref: ["path:/old/a/2.flac"] }] },
          ],
        },
      },
    ],
  });
const pathMap = [{ from: "/old", to: "/music" }];
const run = (f = file()) => mergeState(s, f, { dryRun: false, pathMap, now });
const plays = async () => (await s`SELECT 1 FROM music_play WHERE track_id = 'tr_1'`).length;

test("the first run merges every kind; the second changes nothing", async () => {
  const r = await run();
  expect(r.people).toEqual([{ key: "m", name: "Mia", person: US, match: "email" }]);
  expect(r.skipped).toEqual(["video"]);
  for (const k of ["music.play", "music.favourite", "music.rating", "music.follow", "music.entry"])
    expect(r.kinds[k]?.unresolved).toBe(0);
  expect(await plays()).toBe(2);
  const fav = [...(await s`SELECT kind, ref_id FROM music_taste WHERE favourite ORDER BY kind`)];
  expect(fav).toEqual([
    { kind: "track", ref_id: "tr_2" },
    { kind: "album", ref_id: "al_1" },
  ]);
  expect([...(await s`SELECT artist_id FROM music_follow`)]).toEqual([{ artist_id: "ar_1" }]);
  expect((await s`SELECT track_id FROM music_playlist_item ORDER BY position`).map((x) => x.track_id)).toEqual([
    "tr_1",
    "tr_2",
  ]);
  const again = await run();
  expect(Object.values(again.kinds).reduce((a, n) => a + n.new + n.catodiNewer, 0)).toBe(0);
  expect(await plays()).toBe(2);
});

test("a higher play count adds only the new listens, under import: IDs (never scrobbled)", async () => {
  await run(file({ plays: 5 }));
  expect(await plays()).toBe(5);
  const all = await s`SELECT id FROM music_play`;
  expect(all.every((x) => String(x.id).startsWith("import:"))).toBe(true);
});

test("a rating changed here later wins; an older one gives way", async () => {
  await s`UPDATE music_taste SET rating = 2, rating_at = '2026-11-15T00:00:00Z' WHERE ref_id = 'tr_1'`;
  const r = await run(file({ rating: 5, ratingAt: "2026-11-01T00:00:00Z" }));
  expect(r.kinds["music.rating"]?.catodiNewer).toBe(1);
  expect((await s`SELECT rating FROM music_taste WHERE ref_id = 'tr_1'`)[0]?.rating).toBe(2);
  await run(file({ rating: 5, ratingAt: "2026-11-20T00:00:00Z" }));
  expect((await s`SELECT rating FROM music_taste WHERE ref_id = 'tr_1'`)[0]?.rating).toBe(5);
});

test("an unfavourite and a removed playlist entry stay", async () => {
  await s`UPDATE music_taste SET favourite = false, pref_at = now() WHERE ref_id = 'tr_2'`;
  await s`DELETE FROM music_playlist_item WHERE track_id = 'tr_2'`;
  await run(file({ plays: 6 }));
  expect((await s`SELECT favourite FROM music_taste WHERE ref_id = 'tr_2'`)[0]?.favourite).toBe(false);
  expect((await s`SELECT track_id FROM music_playlist_item`).map((x) => x.track_id)).toEqual(["tr_1"]);
});
