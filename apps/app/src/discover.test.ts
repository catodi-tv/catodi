import { expect, test } from "bun:test";
import type { Schemas } from "@catodi/client";
import {
  activeChips,
  DECADES,
  DEFAULT_HOME_ROWS,
  entryAction,
  type Filters,
  filterCount,
  filterLine,
  filterQuery,
  filtersFrom,
  moveRow,
  NO_FILTERS,
  searchNothing,
  shortDate,
  switchRow,
  toggle,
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

test("what an entry offers: play when it is there, a language wish when only that is missing, wish otherwise", () => {
  const may = { mayRequest: true, requested: false };
  expect(entryAction({ titleId: "ti_x", subject: "tmdb:movie:1", missingLang: null }, may)).toBe("play");
  expect(entryAction({ titleId: "ti_x", subject: "tmdb:movie:1", missingLang: "de" }, may)).toBe("play-wish-lang");
  expect(
    entryAction({ titleId: "ti_x", subject: "tmdb:movie:1", missingLang: "de" }, { ...may, mayRequest: false }),
  ).toBe("play");
  expect(entryAction({ titleId: null, subject: "tmdb:movie:2", missingLang: null }, may)).toBe("wish");
  // Without the request right, a title the library lacks offers nothing.
  expect(
    entryAction({ titleId: null, subject: "tmdb:movie:2", missingLang: null }, { ...may, mayRequest: false }),
  ).toBe("none");
  expect(entryAction({ titleId: null, subject: "tmdb:movie:2", missingLang: null }, { ...may, requested: true })).toBe(
    "requested",
  );
  // Kids and people who may not request: no button, never a "Wünschen".
  expect(
    entryAction({ titleId: null, subject: "tmdb:movie:2", missingLang: null }, { mayRequest: false, requested: false }),
  ).toBe("none");
  expect(entryAction({ titleId: null, subject: null, missingLang: null }, may)).toBe("none");
});

test("a release date is short in the locale and shows the year only when it is not this year", () => {
  const now = Date.parse("2026-11-27T10:00:00Z");
  expect(shortDate("2026-11-20", "de", now)).toBe("20. Nov.");
  expect(shortDate("2026-11-20", "en", now)).toBe("Nov 20");
  expect(shortDate("2027-01-05", "de", now)).toContain("2027");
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
