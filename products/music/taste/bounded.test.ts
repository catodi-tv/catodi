// A generated library of 20 000 tracks (rows only, no audio): the request paths read only what can match, through
// indexes, and give the same answers as the old whole-library reads (`tracks()` passed as `all`).
import { afterAll, beforeAll, expect, test } from "bun:test";
// First: loading the contract through the catalogue alone trips a cycle in it (the test kit loads it in an order that
// works, as the server does).
import "../scan/testkit.ts";
import { sql } from "drizzle-orm";
import { matchRecordings, type Recording, recordingQuery } from "../discover/match.ts";
import * as enrichSchema from "../enrich/schema.ts";
import { libraryQueries } from "../library/query.ts";
import { albumFor, entityFor, entityTracks, groupTracks } from "../requests/catalog.ts";
import type { Entity } from "../requests/musicbrainz.ts";
import { type MusicKit, musicKit } from "../scan/testkit.ts";
import { FACT_PAGE, findQuery, librarySources } from "./library.ts";
import type { MusicSources, TrackFact, TrackQuery } from "./sources.ts";

const TRACKS = 20_000;
const ALBUMS = 2_000; // 10 tracks each
const ARTISTS = 1_000;
let k: MusicKit;
let src: MusicSources;
let all: TrackFact[];

beforeAll(async () => {
  k = await musicKit({ schema: enrichSchema, fixtures: false });
  const lib = k.library.id;
  const x = (q: ReturnType<typeof sql>) => k.db.db.execute(q);
  // Album i by artist i % 1000; track n on album ceil(n / 10); every 10th track features the next artist.
  await x(sql`insert into artist (id, name, sort_name, mbid, search)
    select 'ar_' || g, 'Artist A' || g, 'artist a' || g, 'arm-' || g, 'artist a' || g from generate_series(0, ${ARTISTS - 1}) g`);
  await x(sql`insert into album (id, title, sort_title, added_at, search)
    select 'al_' || g, 'Record B' || g, 'record b' || g, now(), 'record b' || g || ' artist a' || (g % ${ARTISTS})
    from generate_series(1, ${ALBUMS}) g`);
  // Every other album has a release group; the rest are found by name only.
  await x(sql`insert into album_info (album_id, release_group_mbid, fetched_at)
    select 'al_' || g, 'rg-' || g, now() from generate_series(2, ${ALBUMS}, 2) g`);
  await x(sql`insert into media_file (id, library_id, path, size, mtime, dev, inode, fp_quick, added_at, seen_at)
    select 'mf_' || g, ${lib}, '/m/' || g || '.flac', 1, now(), 1, g::text, md5(g::text), now(), now()
    from generate_series(1, ${TRACKS}) g`);
  await x(sql`insert into track (id, file_id, album_id, title, sort_title, track_number, duration_ms, codec, lossless,
      sample_rate, read_path, read_size, read_mtime, rules, album_tags, untagged, search, mbid)
    select 'tr_' || lpad(g::text, 6, '0'), 'mf_' || g, 'al_' || ((g + 9) / 10), 'Song C' || g, 'song c' || g, g % 10,
      200000, 'flac', true, 44100, '/m/' || g || '.flac', 1, now(), '', '{}', '{}',
      'song c' || g || ' artist a' || (((g + 9) / 10) % ${ARTISTS}), case when g % 3 <> 0 then 'rec-' || g end
    from generate_series(1, ${TRACKS}) g`);
  await x(sql`insert into track_artist (track_id, artist_id, role, position)
    select 'tr_' || lpad(g::text, 6, '0'), 'ar_' || (((g + 9) / 10) % ${ARTISTS}), 'main', 0
    from generate_series(1, ${TRACKS}) g`);
  await x(sql`insert into track_artist (track_id, artist_id, role, position)
    select 'tr_' || lpad(g::text, 6, '0'), 'ar_' || ((((g + 9) / 10) + 1) % ${ARTISTS}), 'featured', 1
    from generate_series(10, ${TRACKS}, 10) g`);
  await x(sql`insert into genre (id, name) select 'ge_' || g, 'Genre ' || g from generate_series(0, 49) g`);
  await x(sql`insert into track_genre (track_id, genre_id)
    select 'tr_' || lpad(g::text, 6, '0'), 'ge_' || (g % 50) from generate_series(1, ${TRACKS}) g`);
  // A missing file: never a candidate.
  await x(sql`update media_file set missing_since = now() where id = 'mf_7'`);
  await x(sql`analyze`);
  src = librarySources(
    k.db,
    libraryQueries(k.db, (id) => `/s/x/art/${id}`),
    async () => null,
  );
  all = await src.tracks();
}, 120_000);
afterAll(async () => {
  await k?.close();
});

test("the whole library still reads in full, in ID order, across keyset pages", () => {
  expect(TRACKS - 1).toBeGreaterThan(FACT_PAGE * 2);
  expect(all).toHaveLength(TRACKS - 1);
  const ids = all.map((t) => t.id);
  expect(ids).toEqual([...ids].sort());
  expect(ids).not.toContain("tr_000007");
});

const groups = [
  { releaseGroupMbid: "rg-42", title: "Nothing alike", artist: "Nobody" }, // by ID
  { releaseGroupMbid: "rg-none", title: "Record B43", artist: "Artist A43" }, // by name and artist
  { releaseGroupMbid: "rg-none", title: "record b43!", artist: "The Artist A43 & Friends" }, // normalised
  { releaseGroupMbid: "rg-none", title: "Record B43", artist: "Artist A44" }, // wrong artist
  { releaseGroupMbid: "rg-none", title: "Record B999999", artist: "Artist A1" }, // not there
];

test("album of a release group: the same answers as over the whole library", async () => {
  const some = await groupTracks(src, groups);
  expect(some.length).toBeLessThan(100);
  for (const g of groups) {
    const want = await albumFor(src, g, all);
    expect(await albumFor(src, g)).toBe(want);
    expect(await albumFor(src, g, some)).toBe(want);
  }
  expect(await albumFor(src, groups[0] as (typeof groups)[0])).toBe("al_42");
  expect(await albumFor(src, groups[1] as (typeof groups)[0])).toBe("al_43");
  expect(await albumFor(src, groups[3] as (typeof groups)[0])).toBeNull();
});

const entity = (mbid: string, name: string, artist: string): Entity => ({
  mbid,
  name,
  artist,
  year: null,
});

test("track and artist of a MusicBrainz entity: the same answers as over the whole library", async () => {
  const recordings = [
    entity("rec-100", "x", "y"), // by ID
    entity("rec-unknown", "Song C300", "Artist A30"), // by title and main artist (C300 is on album 30)
    entity("rec-unknown", "Song C300", "Artist A31"), // featured only: no
    entity("rec-unknown", "Song C1", "Nobody"),
  ];
  const artists = [entity("arm-5", "?", "?"), entity("arm-none", "Artist A77", "Artist A77"), entity("x", "Q", "Q")];
  for (const [kind, list] of [
    ["recording", recordings],
    ["artist", artists],
  ] as const) {
    const some = await entityTracks(src, kind, list);
    expect(some.length).toBeLessThan(200);
    for (const e of list) {
      const want = await entityFor(src, kind, e, all);
      expect(await entityFor(src, kind, e)).toBe(want);
    }
  }
  expect(await entityFor(src, "recording", recordings[1] as Entity)).toBe("tr_000300");
  expect(await entityFor(src, "artist", artists[1] as Entity)).toBe("ar_77");
});

test("chart matching on the candidates equals matching on everything", async () => {
  const recs: Recording[] = [
    ...Array.from({ length: 60 }, (_, i) => ({
      title: `Song C${i * 97 + 1}`,
      artist: `Artist A${Math.floor((i * 97 + 10) / 10) % ARTISTS}`,
      recordingMbid: null,
      listens: null,
    })),
    { title: "whatever", artist: "", recordingMbid: "rec-500", listens: null },
    { title: "Song C10 (feat. Someone)", artist: "Artist A2 feat. Artist A1", recordingMbid: null, listens: null },
  ];
  const some = await src.find(recordingQuery(recs));
  expect(some.length).toBeLessThan(200);
  expect(matchRecordings(some, recs)).toEqual(matchRecordings(all, recs));
  expect(matchRecordings(some, recs).filter((m) => m.length).length).toBeGreaterThan(50);
});

test("an album's and an artist's tracks", async () => {
  expect((await src.find({ album: "al_5" })).map((t) => t.id)).toEqual(
    all.filter((t) => t.albumId === "al_5").map((t) => t.id),
  );
  const own = (await src.find({ artist: "ar_9" })).map((t) => t.id);
  expect(own).toEqual(all.filter((t) => t.main.includes("ar_9") || t.featured.includes("ar_9")).map((t) => t.id));
  expect(own.length).toBeGreaterThan(20);
  expect(await src.find({})).toEqual([]);
});

/** Every plan node, flattened. */
type Node = { "Node Type": string; "Relation Name"?: string; "Actual Rows"?: number; Plans?: Node[] };
const nodes = (n: Node): Node[] => [n, ...(n.Plans ?? []).flatMap(nodes)];
async function plan(q: TrackQuery) {
  const query = findQuery(q, null);
  if (!query) throw new Error("empty");
  const [row] = [...(await k.db.db.execute(sql`explain (analyze, format json) ${query}`))] as {
    "QUERY PLAN": [{ Plan: Node }];
  }[];
  if (!row) throw new Error("no plan");
  return nodes(row["QUERY PLAN"][0].Plan);
}

// The tables a request may not scan: one row per track (or more). Album and artist tables are ten times smaller; the
// planner may scan one when a word is in nearly every name (as "record" is here), which reads no track.
const BIG = ["track", "track_artist", "track_genre", "media_file"];

test("bounded: no sequential scan of the track-sized tables, few rows read anywhere", async () => {
  const queries: TrackQuery[] = [
    { album: "al_5" },
    { artist: "ar_9" },
    { recordingMbids: ["rec-1", "rec-2"], titles: ["Song C1234", "Song C77"] },
    { releaseGroupMbids: ["rg-42"], albums: ["Record B43"] },
    { artistMbids: ["arm-5"], artists: ["Artist A77"] },
  ];
  for (const q of queries) {
    const all = await plan(q);
    const scans = all
      .filter((n) => n["Node Type"] === "Seq Scan" && BIG.includes(n["Relation Name"] ?? ""))
      .map((n) => n["Relation Name"]);
    expect({ q, scans }).toEqual({ q, scans: [] });
    // Index nodes may visit more than they keep, but nothing near the library's size.
    expect(Math.max(...all.map((n) => n["Actual Rows"] ?? 0))).toBeLessThan(500);
  }
});

test("an artist's MusicBrainz ID lines up with its place in the credit when an earlier artist has none", async () => {
  const x = (q: ReturnType<typeof sql>) => k.db.db.execute(q);
  await x(sql`insert into artist (id, name, sort_name, mbid, search) values
    ('ar_nombid', 'Duo One', 'duo one', null, 'duo one'), ('ar_withmbid', 'Duo Two', 'duo two', 'arm-duo', 'duo two')`);
  await x(sql`insert into track_artist (track_id, artist_id, role, position) values
    ('tr_000002', 'ar_nombid', 'main', 1), ('tr_000002', 'ar_withmbid', 'main', 2)`);
  const [t] = await src.tracks(["tr_000002"]);
  expect(t?.main.slice(1)).toEqual(["ar_nombid", "ar_withmbid"]);
  expect(t?.artistMbids.slice(1)).toEqual(["", "arm-duo"]);
  const e: Entity = { mbid: "arm-duo", name: "Duo Two", artist: "Duo Two", year: null };
  expect(await entityFor(src, "artist", e)).toBe("ar_withmbid");
});
