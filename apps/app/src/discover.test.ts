import { expect, test } from "bun:test";
import type { Schemas } from "@catodi/client";
import {
  activeChips,
  DECADES,
  DEFAULT_HOME_ROWS,
  type DiscoverCard,
  discoverMeta,
  type Explore,
  type ExploreParams,
  exploreAll,
  exploreChips,
  exploreCount,
  exploreFrom,
  exploreHref,
  exploreParams,
  exploreQuery,
  type Filters,
  filterCount,
  filterLine,
  filterQuery,
  filtersFrom,
  GOAL_PAGES,
  loadsOn,
  moveRow,
  NO_FILTERS,
  nextGoal,
  rowList,
  searchNothing,
  switchRow,
  tidy,
  toggle,
  withType,
} from "./discover.ts";

const label = {
  seen: (s: string) => s,
  decade: (d: string) => `${d}s`,
  rating: (n: number) => `IMDb ${n}+`,
  picture: (p: string) => p,
};

test("filters: the count is groups in use, the query joins lists, toggling keeps the canonical order", () => {
  expect(filterCount(NO_FILTERS)).toBe(0);
  expect(filterQuery(NO_FILTERS)).toEqual({
    seen: undefined,
    decade: undefined,
    rating: undefined,
    picture: undefined,
  });
  const f = { seen: "unwatched" as const, decades: ["2010" as const, "2000" as const], pictures: ["4k" as const] };
  // Two decades are one group.
  expect(filterCount(f)).toBe(3);
  expect(filterQuery(f)).toMatchObject({ seen: "unwatched", decade: "2010,2000", picture: "4k" });
  expect(toggle(["2010"], "2020", DECADES)).toEqual(["2020", "2010"]);
  expect(toggle(["2020", "2010"], "2020", DECADES)).toEqual(["2010"]);
});

test("one chip per group, decades oldest first; the heading's line reads as a sentence and each chip clears its group", () => {
  const f = {
    seen: "unwatched" as const,
    decades: ["2010" as const, "2000" as const],
    rating: 7 as const,
    pictures: ["4k" as const, "hdr" as const],
  };
  const chips = activeChips(f, label);
  expect(chips.map((c) => c.label)).toEqual(["unwatched", "2000s, 2010s", "IMDb 7+", "4k, hdr"]);
  expect(chips.find((c) => c.key === "picture")?.clear).toEqual({ ...f, pictures: [] });
  expect(chips.find((c) => c.key === "decade")?.clear.decades).toEqual([]);
  expect(chips.find((c) => c.key === "seen")?.clear.seen).toBeUndefined();
  expect(filterLine(f, { ...label, seen: () => "Ungesehen" }, "de")).toBe(
    "ungesehen · 2000s und 2010s · IMDb 7+ · 4k und hdr",
  );
  expect(filterLine({ ...NO_FILTERS, decades: ["2000", "2010"] }, label, "en")).toBe("2000s and 2010s");
  expect(activeChips(NO_FILTERS, label)).toEqual([]);
});

test("Home rows move one place and stop at the ends; switching keeps the place", () => {
  const keys = (r: { key: string }[]) => r.map((x) => x.key);
  expect(keys(moveRow(DEFAULT_HOME_ROWS, "because", -1)).slice(0, 3)).toEqual(["arrivals", "because", "recent"]);
  expect(keys(moveRow(DEFAULT_HOME_ROWS, "arrivals", -1))).toEqual(keys(DEFAULT_HOME_ROWS));
  expect(keys(moveRow(DEFAULT_HOME_ROWS, "top", 1))).toEqual(keys(DEFAULT_HOME_ROWS));
  const off = switchRow(DEFAULT_HOME_ROWS, "recent");
  expect(off.find((r) => r.key === "recent")?.on).toBe(false);
  expect(keys(off)).toEqual(keys(DEFAULT_HOME_ROWS));
  expect(DEFAULT_HOME_ROWS.find((r) => r.key === "trending")?.on).toBe(false);
});

test("tidy: filters that can never match go: a title to come has no rating and no past, anime is Japanese", () => {
  const f: Explore = { ...exploreAll("movie"), when: "2010", score: 7, original: "en", sort: "score" };
  expect(tidy(f)).toEqual(f);
  const soon = { when: undefined, score: undefined, sort: "popular", original: "en" };
  expect(tidy({ ...f, out: "soon" })).toMatchObject(soon);
  expect(tidy({ ...f, out: "soon", when: "month" }).when).toBe("month");
  expect(withType(f, "anime").original).toBeUndefined();
});

test("Discover's list and its address: names round trip, junk and what does not fit the type are dropped", () => {
  const f = exploreFrom({
    type: "movie",
    when: "2010",
    out: "cinema",
    score: "7",
    genre: "28,35,28,x",
    tag: "10051,4379",
    tagName: "heist,time travel",
    original: "ja",
    hideOwned: "1",
    sort: "newest",
  }) as Explore;
  expect(f.genre).toEqual([28, 35]);
  expect(f.tag[1]).toEqual({ id: 4379, name: "time travel" });
  expect(exploreFrom(exploreParams(f) as ExploreParams)).toEqual(f);
  expect(exploreQuery(f)).toEqual({
    type: "movie",
    when: "2010",
    out: "cinema",
    score: 7,
    genre: "28,35",
    tag: "10051,4379",
    original: "ja",
    hideOwned: "1",
    sort: "newest",
  });
  expect(exploreCount(f)).toBe(7);
  expect(exploreFrom({ genre: "28" })).toBeNull();
  // Leaving the list takes every parameter out of the address.
  expect(Object.values(exploreParams(null)).every((v) => v === undefined)).toBe(true);
  expect(exploreHref(exploreAll("anime"))).toEqual({ pathname: "/discover", params: { type: "anime" } });
  expect(exploreFrom({ type: "series", out: "cinema", score: "5", original: "xx yy", sort: "name" })).toEqual(
    exploreAll("series"),
  );
  // One tag may hold a comma; a tag without its name still shows.
  expect(exploreFrom({ type: "movie", tag: "1", tagName: "london, england" })?.tag).toEqual([
    { id: 1, name: "london, england" },
  ]);
  expect(exploreFrom({ type: "movie", tag: "1" })?.tag).toEqual([{ id: 1, name: "#1" }]);
  // Films and series have their own genres; anime shares the series'.
  expect(withType(f, "series")).toMatchObject({ genre: [], out: undefined, score: 7 });
  expect(withType({ ...exploreAll("series"), genre: [16] }, "anime").genre).toEqual([16]);
});

test("Discover's chips: one per value, each clears its own", () => {
  const f: Explore = { ...exploreAll("movie"), score: 8, genre: [28, 35], tag: [{ id: 1, name: "heist" }] };
  const chips = exploreChips(f, {
    when: String,
    out: String,
    score: (n) => `IMDb ${n}+`,
    genre: (g) => `g${g}`,
    original: String,
    hideOwned: "hide",
  });
  expect(chips.map((c) => c.label)).toEqual(["IMDb 8+", "g28", "g35", "heist"]);
  expect(chips[1]?.clear.genre).toEqual([35]);
  expect(chips[3]?.clear).toEqual({ ...f, tag: [] });
});

test("a row's See all: the list behind it, none for the library's rows or a kind nobody can request", () => {
  const all = ["movie", "series", "anime"] as const;
  expect(rowList("home", all)).toMatchObject({ type: "movie", out: "home" });
  expect(rowList("anime", all)).toMatchObject({ type: "anime", when: "season", sort: "score" });
  // It mixes the types.
  expect(rowList("trending", all)).toBeNull();
  expect(rowList("cinema", ["series", "anime"])).toBeNull();
  expect(rowList("episodes", all)).toBeNull();
});

test("a card's line: the star is IMDb's, TMDB's score is named, the date or the year", () => {
  const now = Date.parse("2026-12-24T10:00:00Z");
  const c = { score: { value: 7.84, source: "imdb" }, date: "2026-12-01", year: 2026 } as DiscoverCard;
  expect(discoverMeta(c, true, "en", now)).toBe("★ 7.8 · Dec 1");
  expect(discoverMeta({ ...c, score: { value: 6, source: "tmdb" } }, false, "de", now)).toBe("TMDB 6,0 · 2026");
  expect(discoverMeta({ ...c, score: null, date: null }, true, "en", now)).toBe("2026");
  expect(discoverMeta({ ...c, score: null, date: null, year: null }, true, "en", now)).toBe("");
  // Over New Year a date needs no year; from half a year away the year says it.
  expect(discoverMeta({ ...c, date: "2027-02-11" }, true, "de", now)).toBe("★ 7,8 · 11. Feb.");
  expect(discoverMeta({ ...c, date: "2019-09-11" }, true, "en", now)).toBe("★ 7.8 · 2019");
});

test("the list loads by itself until it is full or has asked its pages, and goes on only for a new goal", () => {
  // A strict filter: one card a page, always another page.
  let goal = { items: 40, pages: GOAL_PAGES };
  const now = { items: 0, pages: 1 };
  while (loadsOn(goal, now)) {
    now.items++;
    now.pages++;
  }
  expect(now.pages).toBe(GOAL_PAGES);
  goal = nextGoal(now, 40);
  expect(loadsOn(goal, now)).toBe(true);
  expect(loadsOn(goal, { items: goal.items, pages: 2 })).toBe(false);
});

test("search: people without titles are a result, not 'nothing found'", () => {
  const r = (items: number, other: number, people: number) =>
    ({
      items: Array.from({ length: items }, (_, i) => ({ id: `ti_${i}` })),
      otherLanguages: { count: other, langs: [] },
      people: Array.from({ length: people }, (_, i) => ({ id: `pe_${i}`, name: "N", photo: null, titles: 1 })),
    }) as unknown as Schemas["SearchResult"];
  expect(searchNothing(r(0, 0, 0))).toBe(true);
  expect(searchNothing(r(0, 0, 2))).toBe(false);
  expect(searchNothing(r(0, 3, 0))).toBe(false);
  expect(searchNothing(r(1, 0, 0))).toBe(false);
});

test("filterLine works without Intl.ListFormat (Hermes on Android has none)", () => {
  const intl = Intl as { ListFormat?: unknown };
  const had = intl.ListFormat;
  delete intl.ListFormat;
  try {
    expect(filterLine({ ...NO_FILTERS, decades: ["2000", "2010"] }, label, "en")).toBe("2000s, 2010s");
  } finally {
    intl.ListFormat = had;
  }
});

test("filters survive the URL: filterQuery's words read back, unknown values dropped", () => {
  const f: Filters = { seen: "unwatched", decades: ["2010", "1990"], rating: 7, pictures: ["hdr"] };
  const q = filterQuery(f);
  expect(filtersFrom({ ...q, rating: String(q.rating) })).toEqual(f);
  expect(filtersFrom({ seen: "maybe", decade: "1990,1850", rating: "9", picture: "8k" })).toEqual({
    decades: ["1990"],
    pictures: [],
  });
  expect(filtersFrom({})).toEqual(NO_FILTERS);
});
