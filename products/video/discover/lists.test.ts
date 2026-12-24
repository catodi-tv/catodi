// video.discover (spec.md, Tests): the rows and the filtered list against the fake TMDB's invented titles.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { discover as contract } from "@catodi/contract";
import { inventedTitles, MOVIES, SHOWS } from "@catodi/fake-tmdb";
import { catalogueId, keys } from "@catodi/ids";
import type { Viewer } from "../catalog/index.ts";
import { videoKit } from "../catalog/testkit.ts";
import { rating } from "../ratings/schema.ts";
import { homeDate } from "./cards.ts";
import { createDiscover, type Filter, sourcesOf, windowOf } from "./lists.ts";
import * as schema from "./schema.ts";

const TODAY = "2026-11-24";
const HOUR = 3600_000;
const invented = inventedTitles(TODAY);
/** 45 more films in one tag, best known first; every ninth has an IMDb score of 8 or more. */
const crowd = Array.from({ length: 45 }, (_, i) => ({
  ...(MOVIES[3] as (typeof MOVIES)[number]),
  id: 5000 + i,
  title: `Crowd ${i}`,
  original: `Crowd ${i}`,
  text: { en: { name: `Crowd ${i}` } },
  date: "2015-05-01",
  popularity: 45 - i,
  imdb: `tt5${String(i).padStart(6, "0")}`,
  ratings: {},
  details: { keywords: [{ id: 77, name: "crowd" }], score: { average: 7.9, votes: 900 } },
}));
const k = await videoKit({
  schema,
  fake: { movies: [...MOVIES, ...invented.movies, ...crowd], shows: [...SHOWS, ...invented.shows] },
});
afterAll(() => k.close());
k.write(
  "de/Papierlaternen (2026) [tmdbid-9700001]/Papierlaternen.mkv",
  "secret/Der eiserne Obstgarten (2026) [tmdbid-9700002]/Obstgarten.mkv",
  "de/Heimvideo/Heimvideo ohne Treffer.mkv",
);
const lib = await k.library("de", "de");
const hidden = await k.library("secret", "de");
await k.scan(lib.id);
await k.scan(hidden.id);
await k.refreshAll();
const LANTERNS = catalogueId("ti", keys.tmdb("movie", 9700001));
const ORCHARD = catalogueId("ti", keys.tmdb("movie", 9700002));
await k.db.db.insert(rating).values(
  crowd.map((c, i) => ({
    imdbId: c.imdb,
    value: i % 9 === 0 ? 8.1 : 7.9,
    votes: 2000,
    updatedAt: new Date(`${TODAY}T00:00:00Z`),
  })),
);

const all: Viewer = await k.catalog.viewer(k.me());
const some: Viewer = { ...all, libraries: [lib.id] };
let kinds = new Set(["movie", "series"]);
let clock = Date.parse(`${TODAY}T10:00:00Z`);
beforeEach(() => {
  kinds = new Set(["movie", "series"]);
  k.fake.calls.length = 0;
});
const make = (over: Partial<Parameters<typeof createDiscover>[0]> = {}) =>
  createDiscover({
    db: k.db.db,
    catalog: k.catalog,
    wishKinds: async () => kinds,
    newEpisodes: async () => new Set(),
    now: () => clock,
    ...over,
  });
const d = make();
const row = (s: Awaited<ReturnType<typeof d.screen>>, key: string) => s.rows.find((r) => r.key === key)?.items ?? [];
const names = (xs: { name: string }[]) => xs.map((x) => x.name);
const q = (o: Partial<Parameters<typeof d.list>[1]>) => ({ type: "movie" as const, sort: "popular" as const, ...o });

test("the seasons are quarters; month, year and decades", () => {
  expect(windowOf("season", "2026-11-24")).toEqual(["2026-10-01", "2026-12-31"]);
  expect(windowOf("season", "2027-01-01")).toEqual(["2027-01-01", "2027-03-31"]);
  expect(windowOf("month", "2028-02-10")).toEqual(["2028-02-01", "2028-02-29"]);
  expect(windowOf("year", "2026-11-24")).toEqual(["2026-01-01", "2026-12-31"]);
  expect(windowOf("older", "2026-11-24")[1]).toBe("1989-12-31");
});

test("filters in TMDB's terms", () => {
  const of = (f: Partial<Filter>, country = "US") =>
    sourcesOf({ type: "movie", sort: "popular", ...f }, country, TODAY);
  expect(of({ genre: "18,35", tag: "270", original: "ko", when: "2010" })[0]?.query).toMatchObject({
    with_genres: "18,35",
    with_keywords: "270",
    with_original_language: "ko",
    "primary_release_date.gte": "2010-01-01",
    "primary_release_date.lte": "2019-12-31",
    sort_by: "popularity.desc",
  });
  // Nothing from the future unless asked for.
  expect(of({ when: "year", sort: "newest" })[0]?.query).toMatchObject({
    "primary_release_date.lte": TODAY,
    sort_by: "primary_release_date.desc",
    "vote_count.gte": 5,
  });
  // At home: the country's digital and disc dates, then the United States'; "this month" is about that date.
  const home = of({ out: "home", when: "month" }, "IT");
  expect(home.map((s) => s.query.region)).toEqual(["IT", "US"]);
  expect(home[0]?.query).toMatchObject({
    with_release_type: "4|5",
    "release_date.gte": "2026-11-01",
    "release_date.lte": TODAY,
  });
  expect(home[0]?.query["primary_release_date.gte"]).toBeUndefined();
  // A decade is about the film.
  expect(of({ out: "home", when: "1990" })[0]?.query).toMatchObject({
    "primary_release_date.gte": "1990-01-01",
    "release_date.lte": TODAY,
  });
  expect(of({ out: "cinema" })[0]?.query).toMatchObject({ with_release_type: "2|3", "release_date.gte": "2026-08-26" });
  expect(of({ out: "soon", sort: "newest" })[0]?.query).toMatchObject({
    "release_date.gte": "2026-11-25",
    sort_by: "release_date.asc",
  });
  const anime = of({ type: "anime", when: "season", sort: "score", genre: "35" })[0]?.query;
  expect(anime).toMatchObject({
    with_genres: "16,35",
    with_original_language: "ja",
    "air_date.gte": "2026-10-01",
    "air_date.lte": "2026-12-31",
    "first_air_date.lte": TODAY,
    sort_by: "vote_average.desc",
    "vote_count.gte": 20,
  });
  expect(of({ type: "series", genre: "10767" })[0]?.query.without_genres).toBe("10763");
  expect(of({ type: "series", out: "cinema" })).toEqual([]);
  expect(of({ type: "anime", original: "en" })).toEqual([]);
});

test("a film's home date: the country's, else the United States', else the first anywhere", () => {
  const home = { DE: "2027-03-03", US: "2027-01-10", FR: "2026-12-30" };
  expect(homeDate(home, "DE")).toEqual({ date: "2027-03-03", country: null });
  expect(homeDate(home, "IT")).toEqual({ date: "2027-01-10", country: "US" });
  expect(homeDate({ FR: "2026-12-30", GB: "2027-01-01" }, "IT")).toEqual({ date: "2026-12-30", country: "FR" });
  expect(homeDate({}, "IT")).toBeNull();
});

test("the screen: every row holds what its name says", async () => {
  const s = await d.screen(all);
  expect(contract.DiscoverScreen.parse(s)).toBeTruthy();
  expect(s.types).toEqual(["movie", "series", "anime"]);
  expect(s.rows.map((r) => r.key)).toEqual(["home", "anime", "series", "trending", "cinema", "soon", "added"]);
  for (const c of row(s, "home")) expect(c.date && c.date <= TODAY && c.date >= "2026-08-26").toBeTrue();
  expect(row(s, "home")).toHaveLength(8);
  expect(row(s, "cinema")).toHaveLength(6);
  for (const c of row(s, "soon")) expect(c.date && c.date > TODAY).toBeTrue();
  // By score; three fans make no 9.9; a Japanese name nobody here reads is the English one.
  expect(names(row(s, "anime")).slice(0, 3)).toEqual([
    "Tea House of the Seventh Wind",
    "Der Uhrwerkschrein",
    "My Neighbour Is a Retired Dragon",
  ]);
  expect(names(row(s, "anime"))).not.toContain("Torwart Null");
  expect(names(row(s, "series"))).toContain("Die Nachtarchivare");
  expect(names(row(s, "series"))).not.toContain("Der Uhrwerkschrein");
  // Few votes: no score rather than a wrong one. The year is the film's, not the country's date.
  expect(row(s, "cinema").find((c) => c.name === "Zwei linke Schuhe")).toMatchObject({ score: null, year: 2026 });
  // A film TMDB does not know is new in the library all the same.
  expect(row(s, "added").find((c) => c.name === "Heimvideo ohne Treffer")).toMatchObject({ subject: null });
});

test("a library the viewer may not see does not show: its titles look like any other the library lacks", async () => {
  const mine = row(await d.screen(all), "home");
  expect(mine.find((c) => c.subject === "tmdb:movie:9700002")).toMatchObject({ titleId: ORCHARD });
  const s = await d.screen(some);
  const orchard = row(s, "home").find((c) => c.subject === "tmdb:movie:9700002");
  expect(orchard).toMatchObject({ titleId: null, poster: null, missingLang: null });
  expect(row(s, "home").find((c) => c.subject === "tmdb:movie:9700001")?.titleId).toBe(LANTERNS);
  const added = row(s, "added").map((c) => c.titleId);
  expect(added).toContain(LANTERNS);
  expect(added).not.toContain(ORCHARD);
  // hideOwned must not tell either: the film stays.
  const list = await d.list(some, q({ out: "home", hideOwned: "1" }));
  const subjects = list.items.map((c) => c.subject);
  expect(subjects).toContain("tmdb:movie:9700002");
  expect(subjects).not.toContain("tmdb:movie:9700001");
});

test("in the library, but not in the viewer's first language", async () => {
  const it: Viewer = { ...all, audioLangs: ["it"] };
  const c = (await d.list(it, q({ out: "home" }))).items.find((x) => x.titleId === LANTERNS);
  expect(c?.missingLang).toBe("it");
});

test("score: only IMDb's counts, and short pages are filled from more TMDB pages", async () => {
  const first = await d.list(all, q({ tag: "77", score: 8 }));
  expect(first.items.map((c) => c.subject)).toEqual([0, 9, 18, 27, 36].map((i) => `tmdb:movie:${5000 + i}`));
  expect(first.items.every((c) => c.score?.source === "imdb" && c.score.value >= 8)).toBeTrue();
  expect(first.nextCursor).toBeNull();
  // TMDB says 8.2 to 8.6, IMDb nothing: left out.
  expect((await d.list(all, q({ out: "home", score: 8 }))).items).toEqual([]);
});

test("pages go on where the last one ended, without repeats", async () => {
  const seen: (string | null)[] = [];
  let cursor: string | undefined;
  do {
    const p = await d.list(all, q({ tag: "77", cursor }));
    seen.push(...p.items.map((c) => c.subject));
    cursor = p.nextCursor ?? undefined;
  } while (cursor);
  expect(seen).toHaveLength(45);
  expect(new Set(seen).size).toBe(45);
});

test("a country with few home dates goes on with films out at home in the United States", async () => {
  const it: Viewer = { ...all, country: "IT" };
  const home = row(await d.screen(it), "home");
  expect(home.length).toBeGreaterThan(5);
  expect(
    k.fake.calls.filter((c) => c.includes("/discover/movie") && c.includes("with_release_type=4%7C5")),
  ).toHaveLength(2);
});

test("a kids profile and a server without a target explore nothing, and TMDB is not asked", async () => {
  const fresh = make();
  const kid = await fresh.screen({ ...all, kidsMaxAge: 12 });
  expect(kid.types).toEqual([]);
  expect(kid.rows.every((r) => r.key === "added" || r.key === "episodes")).toBeTrue();
  expect(await fresh.list({ ...all, kidsMaxAge: 12 }, q({}))).toEqual({ items: [], nextCursor: null, genres: [] });
  expect(await fresh.tags({ ...all, kidsMaxAge: 12 }, "heist")).toEqual([]);
  kinds = new Set();
  expect((await fresh.screen(all)).types).toEqual([]);
  expect(k.fake.calls).toEqual([]);
  // Only series: no film rows, trending without films.
  kinds = new Set(["series"]);
  const s = await fresh.screen(all);
  expect(s.types).toEqual(["series", "anime"]);
  expect(s.rows.map((r) => r.key)).toEqual(["anime", "series", "trending", "added"]);
  expect(row(s, "trending").every((c) => c.kind === "series")).toBeTrue();
  expect((await fresh.list(all, q({}))).items).toEqual([]);
});

test("TMDB's answers are shared for hours, serve on while it is down, and never fail the screen", async () => {
  let down = false;
  let asked = 0;
  const real = k.catalog.tmdb as NonNullable<typeof k.catalog.tmdb>;
  const flaky = {
    ...real,
    discover: async (...a: Parameters<typeof real.discover>) => {
      asked++;
      if (down) throw new Error("down");
      return real.discover(...a);
    },
  };
  const fresh = make({ catalog: { ...k.catalog, tmdb: flaky } });
  const before = await fresh.screen(all);
  const first = asked;
  await fresh.screen(some);
  expect(asked).toBe(first);
  down = true;
  clock += 2 * 24 * HOUR;
  const after = await fresh.screen(all);
  expect(asked).toBeGreaterThan(first);
  expect(names(row(after, "home"))).toEqual(names(row(before, "home")));
  // Nothing kept: the library's own rows; the list says TMDB is not there.
  const cold = make({ catalog: { ...k.catalog, tmdb: flaky } });
  expect((await cold.screen(all)).rows.map((r) => r.key)).toEqual(["trending", "added"]);
  await expect(cold.list(all, q({}))).rejects.toThrow("catalog.tmdb-unavailable");
  clock -= 2 * 24 * HOUR;
});

test("a TMDB that never answers holds a page only so long", async () => {
  const real = k.catalog.tmdb as NonNullable<typeof k.catalog.tmdb>;
  const never = () => new Promise<never>(() => {});
  const stuck = make({ catalog: { ...k.catalog, tmdb: { ...real, discover: never, list: never } }, waitMs: 30 });
  const at = Date.now();
  expect((await stuck.screen(all)).rows.map((r) => r.key)).toEqual(["added"]);
  await stuck.screen(all);
  expect(Date.now() - at).toBeLessThan(1500);
});

test("genres in the viewer's language, without Animation for anime; tags by name", async () => {
  expect((await d.list(all, q({}))).genres).toContainEqual({ id: 80, name: "Krimi" });
  const anime = await d.list(all, q({ type: "anime" }));
  expect(anime.genres.map((g) => g.id)).not.toContain(16);
  expect(anime.genres).toContainEqual({ id: 35, name: "Komödie" });
  expect(await d.tags(all, "Time")).toEqual([{ id: 4379, name: "time travel" }]);
});
