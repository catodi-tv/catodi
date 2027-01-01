// The Discover page on the test Postgres with an invented library (rows only, no audio) and what the jobs would have
// kept of MusicBrainz and ListenBrainz (spec.md "Discover").
import { afterAll, beforeAll, expect, test } from "bun:test";
import "../scan/testkit.ts"; // first: the contract loads in an order that works (see taste/bounded.test.ts)
import { createLogger } from "@catodi/kernel";
import { sql } from "drizzle-orm";
import * as enrichSchema from "../enrich/schema.ts";
import { libraryQueries } from "../library/query.ts";
import * as librarySchema from "../library/schema.ts";
import * as queueSchema from "../queue/schema.ts";
import { type MusicKit, musicKit } from "../scan/testkit.ts";
import { librarySources } from "../taste/library.ts";
import * as tasteSchema from "../taste/schema.ts";
import type { Viewer } from "../taste/sources.ts";
import { ADULT, KID, OTHER, PEOPLE_TABLES, seedPeople } from "../taste/testkit.ts";
import { createCache } from "./cache.ts";
import { createDiscover } from "./discover.ts";
import * as discoverSchema from "./schema.ts";
import { createSimilar } from "./similar.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-20T12:00:00Z");
let clock = NOW;
let enabled = true;
let refreshed: readonly string[] = [];
let k: MusicKit;
let page: ReturnType<typeof createDiscover>;

const mbid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const iso = (at: number) => new Date(at).toISOString();
const x = (q: ReturnType<typeof sql>) => k.db.db.execute(q);

const artist = (name: string, n: number | null) =>
  x(sql`insert into artist (id, name, sort_name, search, mbid)
    values (${`ar_${name}`}, ${name}, ${name}, ${name.toLowerCase()}, ${n && mbid(n)})`);
/** An album of one song; `rg`: matched to MusicBrainz. */
async function album(
  id: string,
  by: string,
  title: string,
  o: { rg?: number; library?: string; song?: string; year?: number; addedAt?: number } = {},
) {
  const [al, tr, ar] = [`al_${id}`, `tr_${id}`, `ar_${by}`];
  const added = iso(o.addedAt ?? 0);
  await x(sql`insert into album (id, title, sort_title, added_at, search, year)
    values (${al}, ${title}, ${title}, ${added}, ${title}, ${o.year ?? null})`);
  await x(sql`insert into album_artist (album_id, artist_id, position) values (${al}, ${ar}, 0)`);
  await x(sql`insert into media_file (id, library_id, path, size, mtime, dev, inode, fp_quick, added_at, seen_at)
    values (${`mf_${id}`}, ${o.library ?? k.library.id}, ${`/m/${id}`}, 1, ${added}, 1, ${id}, ${id}, ${added}, ${added})`);
  await x(sql`insert into track (id, file_id, album_id, title, sort_title, track_number, duration_ms, codec, lossless,
      sample_rate, read_path, read_size, read_mtime, rules, album_tags, untagged, search, explicit)
    values (${tr}, ${`mf_${id}`}, ${al}, ${o.song ?? `Song ${id}`}, '', 1, 200000, 'flac', true, 44100, '', 1, ${added}, '',
      '{}', '{}', '', false)`);
  await x(sql`insert into track_artist (track_id, artist_id, role, position) values (${tr}, ${ar}, 'main', 0)`);
  if (o.rg)
    await x(
      sql`insert into album_info (album_id, release_group_mbid, fetched_at) values (${al}, ${mbid(o.rg)}, now())`,
    );
}
const listed = (by: string, rg: number, title: string, type: string, date: string | null) =>
  x(sql`insert into artist_discography (artist_id, release_group_mbid, title, type, first_date, seen_at)
    values (${`ar_${by}`}, ${mbid(rg)}, ${title}, ${type}, ${date}, now())`);
let plays = 0;
async function play(v: Viewer, track: string, times: number, at = NOW - DAY) {
  for (let i = 0; i < times; i++)
    await x(sql`insert into music_play (person_id, id, profile_id, track_id, started_at, played_ms, completed)
      values (${v.personId}, ${`p${plays++}`}, ${v.profileId}, ${track}, ${iso(at)}, 200000, true)`);
}
const alike = (n: number, list: [number, string, number][]) =>
  x(sql`insert into music_discover_cache (owner, key, body, fetched_at) values ('', ${`similar:${mbid(n)}`},
    ${JSON.stringify(list.map(([m, name, score]) => ({ mbid: mbid(m), name, score })))}::text::jsonb, now())`);

beforeAll(async () => {
  k = await musicKit({
    schema: { ...enrichSchema, ...librarySchema, ...queueSchema, ...tasteSchema, ...discoverSchema, ...PEOPLE_TABLES },
    fixtures: false,
  });
  await seedPeople(k.db);
  await x(
    sql`insert into library select (jsonb_populate_record(l, '{"id": "li_hidden", "name": "Hidden"}')).* from library l`,
  );

  // Ada is played a lot, Bram liked, Cleo followed, Gus disliked; Dex, Eve and Finn are in the library, never played.
  for (const [name, n] of [
    ["Ada", 1],
    ["Bram", 2],
    ["Cleo", 3],
    ["Dex", 4],
    ["Eve", 5],
    ["Finn", null],
    ["Gus", 7],
  ] as const)
    await artist(name, n);
  await album("fresh", "Ada", "Fresh", { rg: 101 });
  await album("wire", "Ada", "Wire (Deluxe Edition)", { song: "Known Song" });
  await album("hidden", "Bram", "Hidden", { rg: 201, library: "li_hidden" });
  await album("arrived", "Cleo", "Arrived", { year: 2026, addedAt: NOW - 5 * DAY });
  await album("reissue", "Cleo", "Reissue", { year: 1990, addedAt: NOW - 3 * DAY });
  await album("dex", "Dex", "Dex", { rg: 401 });
  await album("eve", "Eve", "Eve", { library: "li_hidden" });
  await album("finn", "Finn", "Finn");
  await album("gus", "Gus", "Gus");

  await listed("Ada", 101, "Fresh", "album", "2026-11-10");
  await listed("Ada", 102, "Fresh", "single", "2026-10-20"); // the album's own single
  await listed("Ada", 103, "Known Song", "single", "2026-11-01"); // on Wire
  await listed("Ada", 104, "Edge", "ep", "2026-08-22");
  await listed("Ada", 105, "Too Old", "ep", "2026-08-21");
  await listed("Ada", 106, "Soon", "album", "2027-02");
  await listed("Ada", 107, "Wire", "album", "2012"); // not matched, known by its title
  await listed("Ada", 108, "Lost", "album", "2015-03-01");
  await listed("Ada", 109, "Lost Longer", "album", "2010");
  await listed("Ada", 110, "Lost Longest", "album", "2005");
  await listed("Ada", 111, "Undated", "album", null);
  await listed("Ada", 112, "Lost Live", "live", "2014");
  await listed("Bram", 201, "Hidden", "album", "2026-11-15");
  await listed("Bram", 202, "Month Only", "single", "2026-11");
  await listed("Bram", 203, "Bram Lost", "album", "2000");

  await play(ADULT, "tr_fresh", 20);
  await play(KID, "tr_fresh", 5);
  await play(OTHER, "tr_hidden", 2);
  const like = (v: Viewer, kind: string, ref: string, disliked = false) =>
    x(sql`insert into music_taste (profile_id, kind, ref_id, favourite, disliked, updated_at)
      values (${v.profileId}, ${kind}, ${ref}, ${!disliked}, ${disliked}, now())`);
  await like(ADULT, "artist", "ar_Bram");
  await like(ADULT, "artist", "ar_Gus", true);
  await play(ADULT, "tr_gus", 9);
  await x(
    sql`insert into music_follow (profile_id, artist_id, followed_at) values (${ADULT.profileId}, 'ar_Cleo', now())`,
  );

  await alike(1, [
    [50, "Outsider", 1],
    [2, "Bram", 0.9],
    [7, "Gus", 0.9],
    [4, "Dex", 0.8],
    [6, "FINN", 0.5],
    [5, "Eve", 0.4],
  ]);
  await alike(2, [
    [60, "Second", 1],
    [50, "Outsider", 0.5],
  ]);

  const sources = librarySources(
    k.db,
    libraryQueries(k.db, (id) => `/art/${id}`),
    async (person) => (person === OTHER.personId ? [k.library.id] : null),
  );
  const similar = createSimilar({
    db: k.db,
    cache: createCache({ db: k.db, log: createLogger("error", () => {}) }),
    sources: () => sources,
    ask: async () => {
      throw new Error("the page asks nobody");
    },
    enabled: () => enabled,
  });
  page = createDiscover({
    sources: () => sources,
    similar,
    refresh: async (ids) => {
      refreshed = ids;
    },
    enabled: () => enabled,
    now: () => clock,
  });
});
afterAll(async () => {
  await k?.close();
});

const short = (list: { name: string; album: unknown }[]) => list.map((r) => (r.album ? `${r.name} (here)` : r.name));

test("new releases: 90 days back, newest first, then announced ones; what the library has opens its album", async () => {
  const s = await page.screen(ADULT);
  expect(s.state).toBe("ready");
  expect(short(s.releases)).toEqual(["Hidden (here)", "Arrived (here)", "Fresh (here)", "Month Only", "Edge", "Soon"]);
  expect(s.releases.find((r) => r.name === "Edge")).toEqual({
    subject: `mbid:release-group:${mbid(104)}`,
    name: "Edge",
    artist: "Ada",
    date: "2026-08-22",
    posterUrl: `https://coverartarchive.org/release-group/${mbid(104)}/front-250`,
    album: null,
  });
  expect(refreshed).toEqual(["ar_Ada", "ar_Bram", "ar_Cleo"]);
  // The window moves with the day.
  clock = NOW + DAY;
  expect(short((await page.screen(ADULT)).releases)).not.toContain("Edge");
  clock = NOW;
});

test("missing albums: studio albums the library lacks, one of each artist first, newest first, two at most", async () => {
  expect(short((await page.screen(ADULT)).missing)).toEqual(["Lost", "Bram Lost", "Lost Longer"]);
});

test("artists: who most of the profile's artists point to, with the reason, never one it knows or dislikes", async () => {
  const { artists } = await page.screen(ADULT);
  expect(artists.map((a) => [a.name, a.artist?.id ?? null, a.because])).toEqual([
    ["Outsider", null, ["Ada", "Bram"]],
    ["Dex", "ar_Dex", ["Ada"]],
    ["Second", null, ["Bram"]],
    ["Finn", "ar_Finn", ["Ada"]], // no MusicBrainz ID in the library: known by its name
    ["Eve", "ar_Eve", ["Ada"]],
  ]);
});

test("a library the person may not see: its albums and artists are neither shown nor offered", async () => {
  // Two listens are not enough to go by; the page says so.
  expect(await page.screen(OTHER)).toEqual({ state: "listen", releases: [], artists: [], missing: [] });
  await play(OTHER, "tr_hidden", 3);
  await play(OTHER, "tr_fresh", 5);
  const s = await page.screen(OTHER);
  expect(short(s.releases)).toEqual(["Fresh (here)", "Month Only", "Edge", "Soon"]);
  expect(short(s.missing)).not.toContain("Hidden");
  expect(s.artists.map((a) => a.name)).toEqual(["Outsider", "Second", "Gus", "Dex", "Finn"]);
});

test("a kids profile sees only what the library has", async () => {
  const s = await page.screen(KID);
  expect(short(s.releases)).toEqual(["Fresh (here)"]);
  expect(s.missing).toEqual([]);
  expect(s.artists.map((a) => a.name)).toEqual(["Bram", "Gus", "Dex", "Finn", "Eve"]);
});

test("old listens count less, and lookups switched off show what is kept", async () => {
  await x(sql`update music_play set started_at = ${iso(NOW - 4 * 365 * DAY)} where profile_id = ${KID.profileId}`);
  expect((await page.screen(KID)).state).toBe("listen");
  enabled = false;
  const s = await page.screen(ADULT);
  expect([s.state, s.releases.length]).toEqual(["off", 6]);
  enabled = true;
});
