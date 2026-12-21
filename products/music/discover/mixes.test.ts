// Mixes on a generated library (rows only, no audio) and the real sources: one read for all mixes, the same answers
// as reading each mix on its own, and a bounded number of statements per request whatever the number of mixes.
import { afterAll, beforeAll, expect, test } from "bun:test";
import "../scan/testkit.ts"; // first: the contract loads in an order that works (see taste/bounded.test.ts)
import { sql } from "drizzle-orm";
import * as enrichSchema from "../enrich/schema.ts";
import { libraryQueries } from "../library/query.ts";
import * as librarySchema from "../library/schema.ts";
import * as queueSchema from "../queue/schema.ts";
import { type MusicKit, musicKit } from "../scan/testkit.ts";
import { librarySources } from "../taste/library.ts";
import * as tasteSchema from "../taste/schema.ts";
import { createTaste } from "../taste/taste.ts";
import { ADULT, OTHER, PEOPLE_TABLES, seedPeople } from "../taste/testkit.ts";
import { createRadio, type Radio } from "./radio.ts";
import * as discoverSchema from "./schema.ts";

const TRACKS = Number(process.env.MIX_TRACKS ?? 20_000);
const ALBUMS = TRACKS / 10;
const ARTISTS = Math.max(10, ALBUMS / 2);
let k: MusicKit;
let radio: Radio;
let taste: ReturnType<typeof createTaste>;
let statements = 0;
let lookups = 0;

beforeAll(async () => {
  k = await musicKit({
    schema: { ...enrichSchema, ...librarySchema, ...queueSchema, ...tasteSchema, ...discoverSchema, ...PEOPLE_TABLES },
    fixtures: false,
  });
  await seedPeople(k.db);
  const x = (q: ReturnType<typeof sql>) => k.db.db.execute(q);
  await x(sql`insert into artist (id, name, sort_name, search)
    select 'ar_' || g, 'Artist ' || g, 'artist ' || g, 'artist ' || g from generate_series(0, ${ARTISTS - 1}) g`);
  // Half the albums came in this week (the "new" mix), the rest a year ago.
  await x(sql`insert into album (id, title, sort_title, added_at, search, year)
    select 'al_' || g, 'Record ' || g, 'record ' || g,
      now() - case when g % 2 = 0 then interval '2 days' else interval '400 days' end, 'record ' || g, 1970 + g % 50
    from generate_series(1, ${ALBUMS}) g`);
  await x(sql`insert into media_file (id, library_id, path, size, mtime, dev, inode, fp_quick, added_at, seen_at)
    select 'mf_' || g, ${k.library.id}, '/m/' || g || '.flac', 1, now(), 1, g::text, md5(g::text), now(), now()
    from generate_series(1, ${TRACKS}) g`);
  await x(sql`insert into track (id, file_id, album_id, title, sort_title, track_number, duration_ms, codec, lossless,
      sample_rate, read_path, read_size, read_mtime, rules, album_tags, untagged, search)
    select 'tr_' || lpad(g::text, 6, '0'), 'mf_' || g, 'al_' || ((g + 9) / 10), 'Song ' || g, 'song ' || g, g % 10,
      200000, 'flac', true, 44100, '/m/' || g || '.flac', 1, now(), '', '{}', '{}', 'song ' || g
    from generate_series(1, ${TRACKS}) g`);
  await x(sql`insert into track_artist (track_id, artist_id, role, position)
    select 'tr_' || lpad(g::text, 6, '0'), 'ar_' || (((g + 9) / 10) % ${ARTISTS}), 'main', 0
    from generate_series(1, ${TRACKS}) g`);
  await x(sql`insert into genre (id, name) select 'ge_' || g, 'Genre ' || g from generate_series(0, 19) g`);
  // Artist a plays genre a % 20, so artists group by sound.
  await x(sql`insert into track_genre (track_id, genre_id)
    select 'tr_' || lpad(g::text, 6, '0'), 'ge_' || ((((g + 9) / 10) % ${ARTISTS}) % 20) from generate_series(1, ${TRACKS}) g`);
  // Anna listens to the first 60 artists' tracks: recently, and twice long ago (rediscover).
  await x(sql`insert into music_play (person_id, id, track_id, started_at, played_ms, completed)
    select ${ADULT.personId}, 'p' || g, 'tr_' || lpad((1 + (g * 7) % 600)::text, 6, '0'),
      now() - (g % 40) * interval '1 day' - case when g % 3 = 0 then interval '200 days' else interval '1 day' end,
      200000, true
    from generate_series(1, 900) g`);
  await x(sql`analyze`);
  // Counts every statement sent; the library restriction is a statement of its own, as core.access' is.
  (k.db.sql.options as { debug?: unknown }).debug = () => void statements++;
  const librariesOf = async () => {
    lookups++;
    await k.db.sql`select 1`;
    return null;
  };
  taste = createTaste({ db: k.db });
  taste.useSources(
    librarySources(
      k.db,
      libraryQueries(k.db, (id) => `/s/x/art/${id}`),
      librariesOf,
    ),
  );
  radio = createRadio({ db: k.db, taste, random: () => 0.5 });
}, 120_000);
afterAll(async () => {
  await k?.close();
});

/** The mix as one row read on its own: its autoplay IDs, then their facts for the album covers. */
async function alone(row: typeof discoverSchema.musicMix.$inferSelect) {
  const trackIds = await taste.autoplay(ADULT, row.trackIds);
  const facts = new Map((await taste.sources().tracks(trackIds)).map((t) => [t.id, t]));
  return {
    id: row.id,
    kind: row.kind,
    titleParts: row.titleParts,
    albumIds: [...new Set(trackIds.flatMap((id) => facts.get(id)?.albumId ?? []))].slice(0, 4),
    trackCount: trackIds.length,
    generatedAt: row.generatedAt.toISOString(),
  };
}

// Builds and reads on 20 000 tracks: a loaded CI runner needs more than bun's default 5 s (the counts are the check).
test("all mixes come from one read: the same as each read alone, in a bounded number of statements", async () => {
  await radio.mixes(ADULT); // builds today's mixes
  // A dislike since the build: the read leaves it out at once.
  const rows = await k.db.db.select().from(discoverSchema.musicMix).orderBy(discoverSchema.musicMix.position);
  expect(rows.length).toBeGreaterThanOrEqual(5);
  await taste.set(ADULT, "track", rows[0]?.trackIds[0] as string, { disliked: true });
  const want = (await Promise.all(rows.map(alone))).filter((m) => m.trackCount > 0);

  statements = 0;
  lookups = 0;
  const got = await radio.mixes(ADULT);
  expect(got).toEqual(want);
  expect(got[0]?.trackCount).toBe((rows[0]?.trackIds.length ?? 0) - 1);
  // The mix rows, the library restriction once, the autoplay facts and dislikes, the cover facts.
  expect(lookups).toBe(1);
  expect(statements).toBeLessThanOrEqual(5);
}, 30_000);

test("a profile with too few listens reads no library, not even on the day's first visit", async () => {
  statements = 0;
  lookups = 0;
  let t = performance.now();
  expect(await radio.mixes(OTHER)).toEqual([]); // the day's first visit: one count says "nothing to make"
  const first = performance.now() - t;
  expect(lookups).toBe(0);
  // The mix rows, the listen count, the day's marker (a transaction: begin, the profile's lock, the first row,
  // delete, insert, commit).
  expect(statements).toBeLessThanOrEqual(9);
  statements = 0;
  t = performance.now();
  expect(await radio.mixes(OTHER)).toEqual([]);
  console.log(
    `no-mixes visit on ${TRACKS} tracks: first ${first.toFixed(1)} ms, again ${(performance.now() - t).toFixed(1)} ms`,
  );
  expect(lookups).toBe(0);
  expect(statements).toBeLessThanOrEqual(2);
});

test("a profile that reaches 10 listens during the day gets its mixes at once, then keeps them", async () => {
  const listen = (from: number, to: number) =>
    k.db.db.execute(sql`insert into music_play (person_id, id, track_id, started_at, played_ms, completed)
      select ${OTHER.personId}, 'o' || g, 'tr_' || lpad(g::text, 6, '0'), now() - interval '1 hour', 200000, true
      from generate_series(${from}::int, ${to}::int) g`);
  // Nine listens and a short skip: still too few, and still no library read.
  await listen(1, 9);
  await k.db.db.execute(sql`insert into music_play (person_id, id, track_id, started_at, played_ms, completed)
    values (${OTHER.personId}, 'skip', 'tr_000500', now(), 5000, false)`);
  lookups = 0;
  expect(await radio.mixes(OTHER)).toEqual([]);
  expect(lookups).toBe(0);
  // The tenth listen and more: the next visit builds today's mixes.
  await listen(10, 300);
  const got = await radio.mixes(OTHER);
  expect(got.length).toBeGreaterThan(0);
  expect(lookups).toBeGreaterThan(0);
  // Built: later visits read them, never build again today.
  const ids = got.map((m) => m.id);
  lookups = 0;
  expect((await radio.mixes(OTHER)).map((m) => m.id)).toEqual(ids);
}, 30_000);

test("visits at the same moment build the day's mixes once: never two sets side by side", async () => {
  const mixRows = () => k.db.db.select().from(discoverSchema.musicMix).where(sql`profile_id = ${ADULT.profileId}`);
  // Yesterday's mixes: the next visits all rebuild at once.
  await k.db.db.execute(sql`update music_mix set generated_at = now() - interval '1 day'
    where profile_id = ${ADULT.profileId}`);
  // One library read for all six: the others wait for that build instead of making their own.
  const liked = taste.liked;
  let reads = 0;
  taste.liked = (id) => {
    reads++;
    return liked(id);
  };
  const got = await Promise.all(Array.from({ length: 6 }, () => radio.mixes(ADULT))).finally(() => {
    taste.liked = liked;
  });
  expect(reads).toBe(1);
  const rows = await mixRows();
  expect(new Set(rows.map((r) => r.position)).size).toBe(rows.length);
  // Every visit got the same set: the one that stayed.
  const ids = rows.map((r) => r.id).sort();
  for (const g of got) for (const m of g) expect(ids).toContain(m.id);
}, 30_000);
