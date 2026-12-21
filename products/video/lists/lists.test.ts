// video.lists and smart lists against a real Postgres schema and the catalogue on the fake TMDB (lists/spec.md and
// smartlists/spec.md, Tests): CRUD and ordering, the watchlist, subjects that turn into cards, profiles and kids,
// and smart lists over a small test library.
import { afterAll, expect, test } from "bun:test";
import { person } from "@catodi/identity";
import { catalogueId, keys } from "@catodi/ids";
import { Problem } from "@catodi/kernel";
import { profile, subtitleMode } from "@catodi/profiles";
import { and, eq, inArray } from "drizzle-orm";
import { externalId, title } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";
import { rating } from "../ratings/schema.ts";
import { playState } from "../state/schema.ts";
import { createLists, type Who } from "./lists.ts";
import { GAP, reposition } from "./position.ts";
import { list, listEntry, listKind } from "./schema.ts";

const k = await videoKit({ schema: { person, profile, subtitleMode, playState, listKind, list, listEntry } });
afterAll(() => k.close());

const DAY = 24 * 3600_000;
const GF = catalogueId("ti", keys.tmdb("movie", 238));
const MATRIX = catalogueId("ti", keys.tmdb("movie", 603));
const INT = catalogueId("ti", keys.tmdb("movie", 77338));
const FRIENDS = catalogueId("ti", keys.tmdb("tv", 1668));
const me = k.me();
const KIDS = "pr_01kav9ft00b9d5mpjtb9d5mpkk";
await k.db.db.insert(person).values({ id: me.person.id, name: "Me", language: "de", createdAt: new Date() });
for (const [id, kidsMaxAge] of [
  [k.profile.id, null],
  [KIDS, 12],
] as const)
  await k.db.db.insert(profile).values({
    id,
    personId: me.person.id,
    name: id,
    kidsMaxAge,
    audioLanguages: ["de", "en"],
    subtitleLanguages: [],
    subtitleMode: "foreign",
    chips: [],
    createdAt: new Date(),
  });

// Friends (Italian) first; 40 days later the German films.
k.write(
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E02.mkv",
);
const it = await k.library("it", "it");
await k.scan(it.id);
k.tick(40 * DAY);
k.write("de/Der Pate (1972) [tmdbid-238]/Der.Pate.1972.German.mkv", "de/Matrix (1999) [tmdbid-603]/Matrix.1999.mkv");
const de = await k.library("de", "de");
await k.scan(de.id);
await k.refreshAll();
await k.catalog.daily(); // genre names

const grown: Who = { viewer: await k.catalog.viewer(me), profileId: k.profile.id };
const kids: Who = { viewer: { ...grown.viewer, kidsMaxAge: 12 }, profileId: KIDS };
const emitted: { type: string; subject: string; audience: string }[] = [];
const lists = createLists({
  db: k.db,
  events: { emit: async (_tx, e) => void emitted.push(e) },
  catalog: k.catalog,
  now: () => Date.parse("2027-01-05T10:00:00Z"),
});
const episodes = (await k.catalog.seasonItems(grown.viewer, FRIENDS, 1)).filter((e) => e.available);
const [e1, e2] = episodes;
if (!e1 || !e2) throw new Error("fixture: Friends is not placed");
const GF_ITEM = catalogueId("it", keys.tmdb("movie", 238));

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof Problem ? e.def.code : String(e);
  }
};
const refs = async (who: Who, ls: string) => (await lists.entries(who, ls, { limit: 200 })).items.map((e) => e.ref);

test("reposition: midpoint, to the front, to the end, renumbering when the gap runs out", () => {
  const order = [
    { key: "a", position: GAP },
    { key: "b", position: 2 * GAP },
    { key: "c", position: 3 * GAP },
  ];
  expect(reposition(order, "c", "b")).toEqual([{ key: "c", position: GAP + GAP / 2 }]);
  expect(reposition(order, "c", "a")).toEqual([{ key: "c", position: 0 }]);
  expect(reposition(order, "a", null)).toEqual([{ key: "a", position: 4 * GAP }]);
  expect(reposition(order, "a", "a")).toEqual([]);
  expect(reposition(order, "x", null)).toBeNull();
  expect(reposition(order, "a", "x")).toBeNull();
  const tight = [
    { key: "a", position: 10 },
    { key: "b", position: 11 },
    { key: "c", position: 12 },
  ];
  expect(reposition(tight, "c", "b")).toEqual([
    { key: "a", position: GAP },
    { key: "c", position: 2 * GAP },
    { key: "b", position: 3 * GAP },
  ]);
});

test("the watchlist is made once, comes first, and cannot be renamed or deleted", async () => {
  const [a, b] = await Promise.all([lists.watchlist(grown), lists.watchlist(grown)]);
  expect(a?.id).toBe(b?.id ?? "");
  const all = await lists.all(grown);
  expect(all.map((l) => l.kind)).toEqual(["watchlist"]);
  expect(all[0]?.name).toBeNull();
  expect(await code(lists.update(grown, a.id, { name: "x" }))).toBe("list.watchlist-fixed");
  expect(await code(lists.remove(grown, a.id))).toBe("list.watchlist-fixed");
});

test("playlists: create, rename, add twice is one entry, move, remove, delete", async () => {
  const p = await lists.create(grown, { kind: "playlist", name: "Abend" });
  expect(p).toMatchObject({ kind: "playlist", name: "Abend", entries: 0, filter: null });
  expect((await lists.update(grown, p.id, { name: "Freitag" })).name).toBe("Freitag");
  expect((await lists.add(grown, p.id, e1.id)).created).toBe(true);
  const again = await lists.add(grown, p.id, e1.id);
  expect(again.created).toBe(false);
  expect(again.entry.item?.item.id).toBe(e1.id);
  await lists.add(grown, p.id, e2.id);
  await lists.add(grown, p.id, GF_ITEM);
  expect(await refs(grown, p.id)).toEqual([e1.id, e2.id, GF_ITEM]);
  await lists.move(grown, p.id, GF_ITEM, e1.id);
  expect(await refs(grown, p.id)).toEqual([GF_ITEM, e1.id, e2.id]);
  await lists.move(grown, p.id, e1.id, e2.id);
  await lists.move(grown, p.id, e1.id, e2.id); // no change
  await lists.move(grown, p.id, GF_ITEM, null);
  expect(await refs(grown, p.id)).toEqual([e1.id, e2.id, GF_ITEM]);
  expect(await code(lists.move(grown, p.id, "it_gone", null))).toBe("list.not-found");
  await lists.removeEntry(grown, p.id, e2.id);
  await lists.removeEntry(grown, p.id, e2.id); // not there: fine
  expect(await refs(grown, p.id)).toEqual([e1.id, GF_ITEM]);
  expect((await lists.get(grown, p.id)).entries).toBe(2);
  expect(await code(lists.add(grown, p.id, GF))).toBe("list.wrong-ref");
  expect(await code(lists.add(grown, p.id, "tmdb:movie:603"))).toBe("list.wrong-ref");
  expect(emitted.at(-1)).toMatchObject({ type: "list.changed", subject: p.id, audience: me.person.id });
  await lists.remove(grown, p.id);
  expect(await code(lists.get(grown, p.id))).toBe("list.not-found");
});

test("renumbering when moves use up the gap keeps the order", async () => {
  const p = await lists.create(grown, { kind: "playlist", name: "Gap" });
  for (const id of [e1.id, e2.id, GF_ITEM]) await lists.add(grown, p.id, id);
  // Moving the last entry before the second again and again halves the gap until it is gone.
  for (let i = 0; i < 12; i++) {
    const order = await refs(grown, p.id);
    await lists.move(grown, p.id, order[2] ?? "", order[1] ?? null);
  }
  const rows = await lists.entries(grown, p.id, { limit: 10 });
  expect(rows.items).toHaveLength(3);
  expect(new Set(rows.items.map((e) => e.ref)).size).toBe(3);
});

test("the watchlist holds titles and subjects; a subject shows as a card once its title arrives", async () => {
  const w = await lists.watchlist(grown);
  await lists.add(grown, w.id, GF);
  expect(await code(lists.add(grown, w.id, e1.id))).toBe("list.wrong-ref");
  expect(await code(lists.add(grown, w.id, "imdb:tt0068646"))).toBe("list.wrong-ref");
  // A subject the library has is stored as its title, and both forms are one entry.
  const mx = await lists.add(grown, w.id, "tmdb:movie:603");
  expect(mx.entry.ref).toBe(MATRIX);
  expect((await lists.add(grown, w.id, MATRIX)).created).toBe(false);
  expect(await lists.onWatchlist(grown, "tmdb:movie:603")).toBe(true);
  // Not in the library yet: a wanted entry with TMDB's German name.
  const want = await lists.add(grown, w.id, "tmdb:movie:77338");
  expect(want.entry.wanted).toMatchObject({ subject: "tmdb:movie:77338", name: "Ziemlich beste Freunde", year: 2011 });
  expect(want.entry.card).toBeNull();
  expect(await lists.onWatchlist(grown, "tmdb:movie:77338")).toBe(true);
  expect(await code(lists.add(grown, w.id, "tmdb:movie:999999"))).toBe("catalog.not-found");

  k.write("de/Ziemlich beste Freunde (2011) [tmdbid-77338]/Ziemlich.beste.Freunde.2011.mkv");
  await k.scan(de.id);
  await k.refreshAll();
  const entries = (await lists.entries(grown, w.id, { limit: 50 })).items;
  expect(entries.map((e) => e.ref)).toEqual([GF, MATRIX, "tmdb:movie:77338"]);
  expect(entries[2]?.card?.id).toBe(INT);
  expect(entries[2]?.wanted).toBeNull();
  expect(await lists.onWatchlist(grown, INT)).toBe(true);
  // Removing by the title takes the subject entry off too.
  await lists.removeEntry(grown, w.id, INT);
  expect(await refs(grown, w.id)).toEqual([GF, MATRIX]);
});

test("another profile's list is not found; a kids profile does not see an entry above its limit", async () => {
  const p = await lists.create(grown, { kind: "playlist", name: "Mine" });
  expect(await code(lists.entries(kids, p.id, { limit: 10 }))).toBe("list.not-found");
  expect(await code(lists.add(kids, p.id, e1.id))).toBe("list.not-found");
  const kw = await lists.watchlist(kids);
  // The Godfather is 16 in Germany: hidden from a 12 profile, so it cannot be added either.
  expect(await code(lists.add(kids, kw.id, GF))).toBe("catalog.not-found");
  await lists.add(kids, kw.id, FRIENDS);
  await k.db.db.insert(listEntry).values({ listId: kw.id, ref: GF, position: 99 * GAP, addedAt: new Date() });
  expect(await refs(kids, kw.id)).toEqual([FRIENDS]);
  expect((await lists.all(kids))[0]?.entries).toBe(1);
  // The row stays: a grown-up viewer on the same list would see it.
  expect(await refs({ ...kids, viewer: grown.viewer }, kw.id)).toEqual([FRIENDS, GF]);
});

test("limits: at most 100 lists per profile", async () => {
  const before = (await lists.all(grown)).length;
  for (let i = before; i < 100; i++) await lists.create(grown, { kind: "playlist", name: `P${i}` });
  expect(await code(lists.create(grown, { kind: "playlist", name: "one too many" }))).toBe("list.too-many");
  await k.db.db.delete(list);
});

test("smart lists: German films added in the last 30 days, unwatched series, IMDb rating, every sort", async () => {
  const s = (filter: Parameters<typeof lists.create>[1]["filter"]) =>
    lists.create(grown, { kind: "smart", name: "S", filter });
  const titles = async (ls: string) =>
    (await lists.entries(grown, ls, { limit: 200 })).items.map((e) => e.card?.id ?? e.ref);

  const recentGerman = await s({ kind: "movie", langs: ["de"], addedWithinDays: 30, sort: "name" });
  expect(recentGerman.entries).toBe(3);
  // Sorted by German name: Der Pate, Matrix, Ziemlich beste Freunde.
  expect(await titles(recentGerman.id)).toEqual([GF, MATRIX, INT]);
  expect(await code(lists.add(grown, recentGerman.id, GF))).toBe("list.smart-read-only");
  expect(await code(lists.move(grown, recentGerman.id, GF, null))).toBe("list.smart-read-only");

  const series = await s({ kind: "series", unwatched: true, sort: "added" });
  expect(await titles(series.id)).toEqual([FRIENDS]);
  await k.db.db
    .insert(playState)
    .values([e1, e2].map((e) => ({ profileId: k.profile.id, itemId: e.id, watched: true, updatedAt: new Date() })));
  expect(await titles(series.id)).toEqual([]);
  expect((await lists.get(grown, series.id)).entries).toBe(0);

  const score = new Map([
    [GF, 9.2],
    [MATRIX, 8.7],
    [FRIENDS, 8.9],
    [INT, 6.5],
  ]);
  const imdb = await k.db.db
    .select()
    .from(externalId)
    .where(and(eq(externalId.source, "imdb"), inArray(externalId.owner, [...score.keys()])));
  expect(imdb.length).toBe(4);
  await k.db.db
    .insert(rating)
    .values(imdb.map((x) => ({ imdbId: x.value, value: score.get(x.owner) ?? 0, votes: 1000, updatedAt: new Date() })));
  const rated = await s({ minRating: 7, sort: "rating" });
  expect(await titles(rated.id)).toEqual([GF, FRIENDS, MATRIX]);

  const byYear = await s({ sort: "year" });
  expect(await titles(byYear.id)).toEqual([INT, MATRIX, FRIENDS, GF]);
  const byAdded = await s({ sort: "added", yearFrom: 1990, yearTo: 2000 });
  expect(await titles(byAdded.id)).toEqual([MATRIX, FRIENDS]);
  const comedy = await s({ genres: ["35"], sort: "added" });
  expect(new Set(await titles(comedy.id))).toEqual(new Set([INT, FRIENDS]));

  // Paging and a filter change.
  const page = await lists.entries(grown, byYear.id, { limit: 3 });
  expect(page.nextCursor).toBe("3");
  expect((await lists.entries(grown, byYear.id, { limit: 3, cursor: "3" })).items.map((e) => e.ref)).toEqual([GF]);
  await lists.update(grown, byYear.id, { filter: { kind: "series", sort: "year" } });
  expect(await titles(byYear.id)).toEqual([FRIENDS]);

  expect(await code(s({ yearFrom: 2001, yearTo: 2000, sort: "added" }))).toBe("list.invalid-filter");
  expect(await code(s({ genres: ["424242"], sort: "added" }))).toBe("list.invalid-filter");
  expect(await code(lists.create(grown, { kind: "smart", name: "no filter" }))).toBe("list.invalid-filter");
  const p = await lists.create(grown, { kind: "playlist", name: "plain" });
  expect(await code(lists.update(grown, p.id, { filter: { sort: "added" } }))).toBe("list.invalid-filter");
});

test("asking whether a title is on the watchlist writes nothing: a profile without one has nothing on it", async () => {
  const fresh: Who = { viewer: grown.viewer, profileId: "pr_01kav9ft00b9d5mpjtb9d5mpzz" };
  expect(await lists.onWatchlist(fresh, GF)).toBe(false);
  expect(await k.db.db.select().from(list).where(eq(list.profileId, fresh.profileId))).toEqual([]);
});

test("a title whose files are all missing can be added, and added again: one entry, hidden until the files are back", async () => {
  const w = await lists.watchlist(grown);
  await k.db.db.update(title).set({ available: false }).where(eq(title.id, MATRIX));
  expect(await lists.add(grown, w.id, MATRIX)).toMatchObject({ created: true, entry: { ref: MATRIX } });
  expect(await lists.add(grown, w.id, MATRIX)).toMatchObject({ created: false, entry: { ref: MATRIX } });
  expect(await refs(grown, w.id)).not.toContain(MATRIX);
  await k.db.db.update(title).set({ available: true }).where(eq(title.id, MATRIX));
  expect((await refs(grown, w.id)).filter((r) => r === MATRIX)).toHaveLength(1);
});
