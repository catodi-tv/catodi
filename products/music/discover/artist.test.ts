// The artist screen on a generated library (20 000 tracks, 200 000 plays; rows only, no audio): one answer with the
// artist, Beliebt and the follow state, in a few statements; Beliebt reads only the artist's plays, through indexes,
// and equals counting every play.
import { afterAll, beforeAll, expect, test } from "bun:test";
import "../scan/testkit.ts"; // first: the contract loads in an order that works (see taste/bounded.test.ts)
import { createLogger } from "@catodi/kernel";
import { sql } from "drizzle-orm";
import * as enrichSchema from "../enrich/schema.ts";
import { libraryQueries } from "../library/query.ts";
import * as librarySchema from "../library/schema.ts";
import * as queueSchema from "../queue/schema.ts";
import { type MusicKit, musicKit } from "../scan/testkit.ts";
import { createFollow } from "../taste/follow.ts";
import { librarySources, topPlayedQuery } from "../taste/library.ts";
import * as tasteSchema from "../taste/schema.ts";
import type { MusicSources } from "../taste/sources.ts";
import { ADULT, KID, PEOPLE_TABLES, seedPeople } from "../taste/testkit.ts";
import { createCache } from "./cache.ts";
import { type Charts, createCharts } from "./charts.ts";
import { ARTIST_POPULAR, artistScreen } from "./index.ts";
import * as discoverSchema from "./schema.ts";

const TRACKS = 20_000;
const PLAYS = 200_000;
const ARTISTS = 1_000; // 2 000 albums of 10 tracks, album i by artist i % 1000: 20 tracks per artist
let k: MusicKit;
let src: MusicSources;
let charts: Charts;
let follow: ReturnType<typeof createFollow>;
let library: { q: ReturnType<typeof libraryQueries> };
let statements = 0;

beforeAll(async () => {
  k = await musicKit({
    schema: { ...enrichSchema, ...librarySchema, ...queueSchema, ...tasteSchema, ...discoverSchema, ...PEOPLE_TABLES },
    fixtures: false,
  });
  await seedPeople(k.db);
  const x = (q: ReturnType<typeof sql>) => k.db.db.execute(q);
  await x(sql`insert into artist (id, name, sort_name, search)
    select 'ar_' || g, 'Artist ' || g, 'artist ' || g, 'artist ' || g from generate_series(0, ${ARTISTS - 1}) g`);
  await x(sql`insert into album (id, title, sort_title, added_at, search, year)
    select 'al_' || g, 'Record ' || g, 'record ' || g, now(), 'record ' || g, 1970 + g % 50
    from generate_series(1, ${TRACKS / 10}) g`);
  await x(sql`insert into album_artist (album_id, artist_id, position)
    select 'al_' || g, 'ar_' || (g % ${ARTISTS}), 0 from generate_series(1, ${TRACKS / 10}) g`);
  await x(sql`insert into media_file (id, library_id, path, size, mtime, dev, inode, fp_quick, added_at, seen_at)
    select 'mf_' || g, ${k.library.id}, '/m/' || g || '.flac', 1, now(), 1, g::text, md5(g::text), now(), now()
    from generate_series(1, ${TRACKS}) g`);
  // Every 7th track is explicit (a kids profile does not see it).
  await x(sql`insert into track (id, file_id, album_id, title, sort_title, track_number, duration_ms, codec, lossless,
      sample_rate, read_path, read_size, read_mtime, rules, album_tags, untagged, search, explicit)
    select 'tr_' || lpad(g::text, 6, '0'), 'mf_' || g, 'al_' || ((g + 9) / 10), 'Song ' || g, 'song ' || g, g % 10,
      200000, 'flac', true, 44100, '/m/' || g || '.flac', 1, now(), '', '{}', '{}', 'song ' || g, g % 7 = 0
    from generate_series(1, ${TRACKS}) g`);
  await x(sql`insert into track_artist (track_id, artist_id, role, position)
    select 'tr_' || lpad(g::text, 6, '0'), 'ar_' || (((g + 9) / 10) % ${ARTISTS}), 'main', 0
    from generate_series(1, ${TRACKS}) g`);
  // Every 10th track features the next artist.
  await x(sql`insert into track_artist (track_id, artist_id, role, position)
    select 'tr_' || lpad(g::text, 6, '0'), 'ar_' || ((((g + 9) / 10) + 1) % ${ARTISTS}), 'featured', 1
    from generate_series(10, ${TRACKS}, 10) g`);
  // Plays skewed towards low track numbers within each artist; every 5th one skipped (not completed).
  await x(sql`insert into music_play (person_id, id, track_id, started_at, played_ms, completed)
    select ${ADULT.personId}, 'p' || g, 'tr_' || lpad((1 + (g * 7919 + (g % 13) * (g % 13)) % ${TRACKS})::text, 6, '0'),
      now() - (g % 400) * interval '1 hour', 200000, g % 5 <> 0
    from generate_series(1, ${PLAYS}) g`);
  await x(sql`analyze`);
  (k.db.sql.options as { debug?: unknown }).debug = (_c: unknown, q: string) => {
    statements++;
    if (process.env.SHOWQ) console.log(q.replace(/\s+/g, " ").slice(0, 160));
  };
  const q = libraryQueries(k.db, (id) => `/s/x/art/${id}`);
  library = { q };
  src = librarySources(k.db, q, async () => null);
  const sources = () => src;
  const never = async () => {
    throw new Error("no network in this test");
  };
  charts = createCharts({
    db: k.db,
    cache: createCache({ db: k.db, log: createLogger("error", () => {}) }),
    sources,
    listenbrainz: { get: never } as never,
    accounts: {} as never,
    topSongs: async () => [],
  });
  follow = createFollow({ db: k.db, sources });
}, 180_000);
afterAll(async () => {
  await k?.close();
});

/** The old Beliebt: every play read, counted per track of the artist. */
async function counted(artistId: string) {
  const own = new Set(
    (await src.find({ artist: artistId }))
      .filter((t) => t.main.includes(artistId) || t.featured.includes(artistId))
      .map((t) => t.id),
  );
  const n = new Map<string, number>();
  for (const p of await src.plays({}))
    if (own.has(p.trackId) && p.completed) n.set(p.trackId, (n.get(p.trackId) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([id]) => id);
}

test("Beliebt equals counting every play, for main and featured credits, and a kids profile's skips explicit", async () => {
  for (const id of ["ar_1", "ar_42", "ar_999"]) {
    const want = await counted(id);
    expect(want.length).toBeGreaterThan(10);
    expect((await charts.popular(ADULT, { artist: id })).map((c) => c.id)).toEqual(want.slice(0, 20));
    expect((await charts.popular(ADULT, { artist: id }, 5)).map((c) => c.id)).toEqual(want.slice(0, 5));
    const kid = (await charts.popular(KID, { artist: id }, 5)).map((c) => c.id);
    const clean = want.filter((t) => Number(t.slice(3)) % 7 !== 0);
    expect(kid).toEqual(clean.slice(0, 5));
  }
  // A featured-only track counts for the featured artist (tr_000010 is on al_1 by ar_1, featuring ar_2).
  expect(await src.topPlayed({ artist: "ar_2" }, 100)).toContain("tr_000010");
  expect(await src.topPlayed({ artist: "ar_nobody" }, 5)).toEqual([]);
});

test("a genre's top: its tracks' completed plays, most first, and the bounded read", async () => {
  // Every 3rd of the first 3 000 tracks is in ge_x.
  await k.db.db.execute(sql`insert into genre (id, name) values ('ge_x', 'X')`);
  await k.db.db.execute(sql`insert into track_genre (track_id, genre_id)
    select 'tr_' || lpad(g::text, 6, '0'), 'ge_x' from generate_series(3, 3000, 3) g`);
  const n = new Map<string, number>();
  for (const p of await src.plays({}))
    if (p.completed && Number(p.trackId.slice(3)) <= 3000 && Number(p.trackId.slice(3)) % 3 === 0)
      n.set(p.trackId, (n.get(p.trackId) ?? 0) + 1);
  const want = [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([id]) => id);
  expect(await src.topPlayed({ genre: "ge_x" }, 10)).toEqual(want.slice(0, 10));
  expect((await charts.popular(ADULT, { genre: "ge_x" }, 10)).map((c) => c.id)).toEqual(want.slice(0, 10));
  expect(await src.topPlayed({ genre: "ge_none" }, 10)).toEqual([]);
});

/** Every plan node, flattened. */
type Node = { "Node Type": string; "Relation Name"?: string; "Actual Rows"?: number; Plans?: Node[] };
const nodes = (n: Node): Node[] => [n, ...(n.Plans ?? []).flatMap(nodes)];

test("bounded: Beliebt scans neither music_play nor track_artist and reads only the artist's plays", async () => {
  const [row] = [
    ...(await k.db.db.execute(sql`explain (analyze, format json) ${topPlayedQuery({ artist: "ar_42" }, 10)}`)),
  ] as {
    "QUERY PLAN": [{ Plan: Node }];
  }[];
  const all = nodes((row as { "QUERY PLAN": [{ Plan: Node }] })["QUERY PLAN"][0].Plan);
  const scans = all.filter((n) => n["Node Type"] === "Seq Scan").map((n) => n["Relation Name"]);
  expect(scans).toEqual([]);
  // About 20 tracks with about 10 plays each; nothing near the 200 000 plays.
  expect(Math.max(...all.map((n) => n["Actual Rows"] ?? 0))).toBeLessThan(1_000);
});

test("the screen: artist, discography, Beliebt and follow state in one answer, in a few statements", async () => {
  const lv = { libraries: null, kids: false };
  await artistScreen({ library, charts, follow }, ADULT, lv, "ar_7"); // warm: the driver's one-off type lookups
  statements = 0;
  const before = await artistScreen({ library, charts, follow }, ADULT, lv, "ar_42");
  const count = statements;
  expect(before.artist.id).toBe("ar_42");
  expect(before.artist.albums.map((a) => a.id).sort()).toEqual(["al_1042", "al_42"]);
  expect(before.popular.map((c) => c.id)).toEqual((await counted("ar_42")).slice(0, ARTIST_POPULAR));
  expect(before.following).toBe(false);
  // music.library's artist read with its albums and credits, Beliebt (its IDs, then the cards with their albums'
  // artists) and the follow row: 14 statements, the same whatever the size of the history or the library (none reads per album or per play).
  expect(count).toBeLessThanOrEqual(14);
  statements = 0;
  await artistScreen({ library, charts, follow }, ADULT, lv, "ar_999");
  expect(statements).toBe(count);
  await follow.follow(ADULT, "ar_42");
  expect((await artistScreen({ library, charts, follow }, ADULT, lv, "ar_42")).following).toBe(true);
  expect((await artistScreen({ library, charts, follow }, KID, lv, "ar_42")).following).toBe(false);
  await expect(artistScreen({ library, charts, follow }, ADULT, lv, "ar_nobody")).rejects.toThrow("music.not-found");
});
