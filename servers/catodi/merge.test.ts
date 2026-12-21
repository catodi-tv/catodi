// The user-state merge on Catodi's real schema (core/backup merge-spec.md): people matched and created, watch state,
// My list and playlists merged additively; a second run is a no-op, a newer Catodi change wins, nothing is unwatched,
// a removed entry stays removed, an unresolved title goes in once it arrives.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapPath, mergeState, readStateFile, retryWaiting, type StateFile } from "@catodi/backup";
import { registry } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import postgres from "postgres";
import { MODULES } from "./app.ts";
import { importCmd } from "./cli.ts";

const schema = registry(MODULES).schema;
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const pg = postgres(DB, { max: 1, onnotice: () => {} });
const name = `merge_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const url = `${DB}?search_path=${name}`;
const db = await openDb(url, schema, { max: 2 });
const s = db.sql;
const tmp = mkdtempSync(join(tmpdir(), "catodi-merge-"));
afterAll(async () => {
  await db.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
  rmSync(tmp, { recursive: true, force: true });
});

const ANNA = "us_01kav9ft00b9d5mpjtb9d5mpjt";
const PR = "pr_01kav9ft00b9d5mpjtb9d5mpjt";
const NOW = Date.parse("2026-12-01T12:00:00Z");
const now = () => NOW;

await s`INSERT INTO person (id, name, language, email, created_at) VALUES (${ANNA}, 'Anna', 'de', 'Anna@Example.test', now())`;
await s`INSERT INTO profile (id, person_id, name, kids_max_age, audio_languages, subtitle_languages, subtitle_mode, chips,
  created_at) VALUES (${PR}, ${ANNA}, 'Anna', NULL, '["de"]', '[]', 'off', '[]', now())`;
await s`INSERT INTO identity (person_id, kind, subject, created_at) VALUES (${ANNA}, 'password', '', now())`;
await s`INSERT INTO library (id, name, created_at) VALUES ('lb_1', 'Films', now())`;
// A film known by its TMDB key, a show only by the enrich's TVDB ID, a film only by its file.
await s`INSERT INTO title (id, kind, added_at) VALUES ('ti_movie', 'movie', now()), ('ti_show', 'series', now()),
  ('ti_file', 'movie', now())`;
await s`INSERT INTO id_key (kind, key, id) VALUES ('ti', 'tmdb:movie:603', 'ti_movie')`;
await s`INSERT INTO external_id (owner, source, value) VALUES ('ti_show', 'tvdb', '81189')`;
await s`INSERT INTO season (id, title_id, number) VALUES ('se_1', 'ti_show', 1)`;
await s`INSERT INTO item (id, title_id, season_id, kind, number, added_at) VALUES
  ('it_movie', 'ti_movie', NULL, 'movie', NULL, now()), ('it_e2', 'ti_show', 'se_1', 'episode', 2, now()),
  ('it_file', 'ti_file', NULL, 'movie', NULL, now())`;
await s`INSERT INTO media_file (id, library_id, path, size, mtime, dev, inode, fp_quick, item_id, added_at, seen_at)
  VALUES ('mf_1', 'lb_1', '/media/films/Other (2001)/Other.mkv', 1, now(), 1, '1', 'x', 'it_file', now(), now())`;

const play = (ref: string[], o: Record<string, unknown>) => ({ ref, updatedAt: "2026-10-01T20:00:00Z", ...o });
const file = (o: { movie?: Record<string, unknown>; episode?: Record<string, unknown> } = {}): StateFile =>
  readStateFile({
    format: "catodi-user-state",
    version: 1,
    source: "old-server",
    people: [
      {
        key: "a1",
        name: "Anna B.",
        email: "anna@example.test",
        video: {
          plays: [
            play(["tmdb:movie:603"], { watched: true, watchedAt: "2026-10-01T20:00:00Z", playCount: 2, ...o.movie }),
            play(["tvdb:series:81189:s1e2"], { positionSeconds: 1200, ...o.episode }),
            play(["imdb:tt0000001", "path:/old/films/Other (2001)/Other.mkv"], { watched: true, playCount: 1 }),
            play(["tmdb:movie:999"], { positionSeconds: 600 }),
          ],
          myList: [{ ref: ["tmdb:movie:603"] }, { ref: ["tmdb:tv:555"] }],
          playlists: [{ key: "p1", name: "Xmas", entries: [{ ref: ["tmdb:movie:603"] }, { ref: ["tmdb:movie:999"] }] }],
        },
        music: { follows: [{ ref: ["name:someone"] }] },
      },
      {
        key: "b2",
        name: "Ben",
        email: "ben@example.test",
        language: "it",
        video: { plays: [play(["tmdb:movie:603"], { watched: true, playCount: 1 })] },
      },
    ],
  });
const pathMap = [{ from: "/old/films", to: "/media/films" }];
const state = async (profile: string, item: string) =>
  (
    await s<{ position_ms: number; watched: boolean; play_count: number; updated_at: Date }[]>`
      SELECT position_ms, watched, play_count, updated_at FROM play_state WHERE profile_id = ${profile} AND item_id = ${item}`
  )[0];
const entries = async (kind: string) =>
  (
    await s<{ ref: string }[]>`SELECT e.ref FROM list_entry e JOIN list l ON l.id = e.list_id
      WHERE l.profile_id = ${PR} AND l.kind = ${kind} ORDER BY e.position`
  ).map((r) => r.ref);

test("a dry run reports and writes nothing", async () => {
  const r = await mergeState(s, file(), { dryRun: true, pathMap, now });
  expect(r.people.map((p) => p.match)).toEqual(["email", "created"]);
  expect(r.kinds["video.play"]).toEqual({ new: 4, unchanged: 0, catodiNewer: 0, unresolved: 1 }); // Anna 3 + Ben 1;
  expect(r.skipped).toEqual(["music"]);
  expect(r.needSignIn).toEqual([]); // Ben is created with his e-mail as proxy e-mail
  expect((await s`SELECT 1 FROM state_merge`).length).toBe(0);
  expect((await s`SELECT 1 FROM person`).length).toBe(1);
  expect((await s`SELECT 1 FROM identity`).length).toBe(1);
});

test("the first run merges; a person made here gets the file's e-mail as proxy e-mail", async () => {
  const r = await mergeState(s, file(), { dryRun: false, pathMap, now });
  expect(r.kinds["video.play"]).toEqual({ new: 4, unchanged: 0, catodiNewer: 0, unresolved: 1 }); // Anna 3 + Ben 1;
  expect(r.kinds["video.myList"]).toEqual({ new: 2, unchanged: 0, catodiNewer: 0, unresolved: 0 });
  expect(r.kinds["video.entry"]).toEqual({ new: 1, unchanged: 0, catodiNewer: 0, unresolved: 1 });
  expect(await state(PR, "it_movie")).toMatchObject({ watched: true, play_count: 2, position_ms: 0 });
  expect(await state(PR, "it_e2")).toMatchObject({ watched: false, position_ms: 1_200_000 });
  expect(await state(PR, "it_file")).toMatchObject({ watched: true, play_count: 1 });
  expect((await s`SELECT 1 FROM play_event WHERE profile_id = ${PR}`).length).toBe(2);
  // A film not in the library goes on My list as its TMDB subject, as Catodi's own list does.
  expect(await entries("watchlist")).toEqual(["ti_movie", "tmdb:tv:555"]);
  expect(await entries("playlist")).toEqual(["it_movie"]);
  const ben = r.people[1]?.person as string;
  expect(r.needSignIn).toEqual([]);
  expect([...(await s`SELECT person_id, kind, subject FROM identity ORDER BY kind`)]).toEqual([
    { person_id: ANNA, kind: "password", subject: "" }, // a matched person's sign-in is left alone
    { person_id: ben, kind: "proxy", subject: "ben@example.test" },
  ]);
  const [p] = await s`SELECT name, language FROM person WHERE id = ${ben}`;
  expect(p).toEqual({ name: "Ben", language: "it" });
  const [bp] = await s<{ id: string }[]>`SELECT id FROM profile WHERE person_id = ${ben}`;
  expect(await state(bp?.id as string, "it_movie")).toMatchObject({ watched: true, play_count: 1 });
});

test("a second run with the same file changes nothing", async () => {
  const before = await s`SELECT * FROM play_state ORDER BY profile_id, item_id`;
  const r = await mergeState(s, file(), { dryRun: false, pathMap, now });
  expect(r.people.map((p) => p.match)).toEqual(["earlier", "earlier"]);
  expect(Object.values(r.kinds).reduce((a, n) => a + n.new + n.catodiNewer, 0)).toBe(0);
  expect(r.kinds["video.play"]).toEqual({ new: 0, unchanged: 4, catodiNewer: 0, unresolved: 1 }); // Anna 3 + Ben 1
  expect(await s`SELECT * FROM play_state ORDER BY profile_id, item_id`).toEqual(before);
});

test("never unwatches, adds only new plays, and a newer Catodi position wins", async () => {
  // Catodi: the episode moved on after the source's state.
  await s`UPDATE play_state SET position_ms = 300000, updated_at = '2026-11-01T20:00:00Z'
    WHERE profile_id = ${PR} AND item_id = 'it_e2'`;
  const r = await mergeState(
    s,
    file({ movie: { watched: false, playCount: 3, positionSeconds: 900 }, episode: { positionSeconds: 1500 } }),
    { dryRun: false, pathMap, now },
  );
  expect(r.kinds["video.play"]).toMatchObject({ new: 1, catodiNewer: 1 });
  // Same updatedAt as before: the position is no newer, the third play counts once.
  expect(await state(PR, "it_movie")).toMatchObject({ watched: true, play_count: 3 });
  expect(await state(PR, "it_e2")).toMatchObject({ position_ms: 300_000 });
});

test("a source finish keeps a newer resume made here, and still counts", async () => {
  await s`UPDATE play_state SET position_ms = 300000, updated_at = '2026-11-01T20:00:00Z'
    WHERE profile_id = ${PR} AND item_id = 'it_e2'`;
  await mergeState(
    s,
    file({ episode: { watched: true, watchedAt: "2026-10-15T20:00:00Z", playCount: 1, positionSeconds: 0 } }),
    { dryRun: false, pathMap, now },
  );
  expect(await state(PR, "it_e2")).toMatchObject({ watched: false, position_ms: 300_000, play_count: 1 });
});

test("entries removed here are not added again", async () => {
  await s`DELETE FROM list_entry WHERE ref IN ('ti_movie', 'it_movie')`;
  await mergeState(s, file(), { dryRun: false, pathMap, now });
  expect(await entries("watchlist")).toEqual(["tmdb:tv:555"]);
  expect(await entries("playlist")).toEqual([]);
});

test("an unresolved title waits and goes in once it is there (hourly retry), then counts as unchanged", async () => {
  await s`INSERT INTO title (id, kind, added_at) VALUES ('ti_new', 'movie', now())`;
  await s`INSERT INTO item (id, title_id, kind, added_at) VALUES ('it_new', 'ti_new', 'movie', now())`;
  await s`INSERT INTO id_key (kind, key, id) VALUES ('ti', 'tmdb:movie:999', 'ti_new')`;
  expect(await retryWaiting(s, now)).toBe(2);
  expect(await state(PR, "it_new")).toMatchObject({ position_ms: 600_000 });
  expect(await entries("playlist")).toEqual(["it_new"]);
  const r = await mergeState(s, file(), { dryRun: false, pathMap, now });
  // The retry kept the file's hash (jsonb reorders the stored fact's keys): nothing is applied again.
  expect(r.kinds["video.play"]).toMatchObject({ new: 0, catodiNewer: 0, unresolved: 0 });
  expect(r.kinds["video.entry"]).toMatchObject({ new: 0, unresolved: 0 });
});

test("the CLI merges a file and refuses one of another format", async () => {
  const f = join(tmp, "state.json");
  writeFileSync(f, JSON.stringify({ format: "catodi-user-state", version: 1, source: "cli", people: [] }));
  const lines: string[] = [];
  expect(await importCmd(["--merge", f, "--dry-run", "--map", "/a=/b"], url, {}, (l) => lines.push(l))).toBe(0);
  expect(lines[0]).toBe("Dry run: nothing was written.");
  writeFileSync(f, JSON.stringify({ format: "other" }));
  lines.length = 0;
  expect(await importCmd(["--merge", f], url, {}, (l) => lines.push(l))).toBe(1);
  expect(lines[0]).toContain("not a Catodi user-state file");
});

test("a source finish before a resume here, reported later, keeps the resume (T1 finish < T2 here < T3 report)", async () => {
  await s`UPDATE play_state SET position_ms = 300000, watched = false, updated_at = '2026-11-01T20:00:00Z'
    WHERE profile_id = ${PR} AND item_id = 'it_e2'`;
  const episode = { watched: true, watchedAt: "2026-10-15T20:00:00Z", updatedAt: "2026-11-20T20:00:00Z" };
  await mergeState(s, file({ episode: { ...episode, positionSeconds: 0, playCount: 1 } }), {
    dryRun: false,
    pathMap,
    now,
  });
  expect(await state(PR, "it_e2")).toMatchObject({ watched: false, position_ms: 300_000 });
});

test("My list takes no second form of a title it holds", async () => {
  await s`INSERT INTO list_entry (list_id, ref, position, added_at)
    SELECT id, 'tmdb:movie:603', 4096, now() FROM list WHERE profile_id = ${PR} AND kind = 'watchlist'`;
  const other = readStateFile({
    format: "catodi-user-state",
    version: 1,
    source: "another-server",
    people: [
      { key: "a1", name: "Anna B.", email: "anna@example.test", video: { myList: [{ ref: ["tmdb:movie:603"] }] } },
    ],
  });
  const r = await mergeState(s, other, { dryRun: false, now });
  expect(r.kinds["video.myList"]).toMatchObject({ new: 0, catodiNewer: 1 });
  expect(await entries("watchlist")).toEqual(["tmdb:tv:555", "tmdb:movie:603"]);
});

test("a path map matches folders with or without a trailing slash, and the root", () => {
  expect(mapPath("/old/a.mkv", [{ from: "/old/", to: "/new" }])).toBe("/new/a.mkv");
  expect(mapPath("/old/a.mkv", [{ from: "/old", to: "/new/" }])).toBe("/new/a.mkv");
  expect(mapPath("/older/a.mkv", [{ from: "/old/", to: "/new" }])).toBe("/older/a.mkv");
  expect(mapPath("/films/x", [{ from: "/", to: "/media" }])).toBe("/media/films/x");
  expect(mapPath("/films/x", [{ from: "/films", to: "/" }])).toBe("/x");
  expect(mapPath("/films", [{ from: "/films", to: "/" }])).toBe("/");
});

test("an imported My list subject shows its TMDB name, year and poster; without them its ref", async () => {
  const asked: string[] = [];
  const describe = async (language: string, subject: string) => {
    asked.push(`${language} ${subject}`);
    if (subject === "tmdb:tv:778") throw new Error("TMDB is down");
    return { name: "Wanted", year: 2020, posterUrl: "https://img/p.jpg" };
  };
  const other = readStateFile({
    format: "catodi-user-state",
    version: 1,
    source: "third-server",
    people: [
      {
        key: "a1",
        name: "Anna B.",
        email: "anna@example.test",
        video: { myList: [{ ref: ["tmdb:tv:777"] }, { ref: ["tmdb:tv:778"] }, { ref: ["tmdb:movie:603"] }] },
      },
    ],
  });
  await mergeState(s, other, { dryRun: false, now, describe });
  expect(asked).toEqual(["de tmdb:tv:777", "de tmdb:tv:778"]);
  expect([
    ...(await s`SELECT ref, name, year, poster_url FROM list_entry WHERE ref IN ('tmdb:tv:777', 'tmdb:tv:778') ORDER BY ref`),
  ]).toEqual([
    { ref: "tmdb:tv:777", name: "Wanted", year: 2020, poster_url: "https://img/p.jpg" },
    { ref: "tmdb:tv:778", name: null, year: null, poster_url: null },
  ]);
});

test("a person made without an e-mail gets no sign-in and is reported in needSignIn", async () => {
  const other = readStateFile({
    format: "catodi-user-state",
    version: 1,
    source: "fourth-server",
    people: [
      { key: "a1", name: "Anna B.", email: "ANNA@example.test " },
      { key: "c3", name: "Cleo" },
    ],
  });
  const r = await mergeState(s, other, { dryRun: false, now });
  const cleo = r.people[1]?.person as string;
  expect(r.people.map((p) => p.match)).toEqual(["email", "created"]);
  expect(r.needSignIn).toEqual([{ name: "Cleo", person: cleo }]);
  expect((await s`SELECT 1 FROM identity WHERE person_id = ${cleo}`).length).toBe(0);
  expect([...(await s`SELECT kind FROM identity WHERE person_id = ${ANNA}`)]).toEqual([{ kind: "password" }]);
});
