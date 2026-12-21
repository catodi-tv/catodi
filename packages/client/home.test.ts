import { expect, test } from "bun:test";
import { genreKind, homeSections, panelKind, yearRating } from "./home.ts";

test("sections follow the profile's rows, between Continue and Discover", () => {
  expect(homeSections(["top", "recent", "trending", "tonight", "arrivals"])).toEqual([
    "continue",
    "top",
    "recent",
    "trending",
    "tonight",
    "arrivals",
    "discover",
  ]);
  // Rows switched off are absent from `rows`; unknown or repeated keys are dropped.
  expect(homeSections(["genres", "nope", "genres"])).toEqual(["continue", "genres", "discover"]);
  expect(homeSections([])).toEqual(["continue", "discover"]);
});

test("a genre panel of series opens Series; otherwise the genre's kind", () => {
  expect(genreKind("10765")).toBe("series");
  expect(genreKind("18")).toBe("movie");
  expect(panelKind({ id: "18", cards: [{ kind: "series" }, { kind: "series" }] })).toBe("series");
  expect(panelKind({ id: "18", cards: [{ kind: "series" }, { kind: "movie" }] })).toBe("movie");
  expect(panelKind({ id: "10765", cards: [] })).toBe("series");
});

test("card meta: year · ★ rating with a non-breaking star", () => {
  expect(yearRating({ year: 2021, imdbRating: 7.8 }, "en")).toBe("2021 · ★ 7.8");
  expect(yearRating({ year: null, imdbRating: 7 }, "de")).toBe("★ 7,0");
  expect(yearRating({ year: 1999, imdbRating: null })).toBe("1999");
});
