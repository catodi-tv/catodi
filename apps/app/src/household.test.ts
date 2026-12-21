import { describe, expect, test } from "bun:test";
import { strings } from "@catodi/i18n";
import {
  entryLabel,
  fileSize,
  issueKey,
  type ListEntry,
  moveUpBefore,
  problemKey,
  ratingValue,
  reportStateKey,
  smartFields,
  smartFilter,
} from "./household.ts";

const entry = (over: Partial<ListEntry>): ListEntry => ({ ref: "r", card: null, item: null, wanted: null, ...over });
const item = {
  id: "it_1",
  kind: "episode" as const,
  titleId: "ti_1",
  season: 2,
  number: 5,
  name: "Pilot",
  overview: null,
  airDate: null,
  runtimeMs: null,
  still: null,
  langs: [],
  joinedTo: null,
  available: true,
};

describe("household helpers", () => {
  test("ratings: one decimal in the locale, empty without one", () => {
    expect(ratingValue(7, "en")).toBe("7.0");
    expect(ratingValue(7.84, "de")).toBe("7,8");
    expect(ratingValue(null)).toBe("");
  });

  test("move up takes the entry before; the first has none", () => {
    const xs = ["a", "b", "c"];
    expect(moveUpBefore(xs, 0, (x) => x)).toBeUndefined();
    expect(moveUpBefore(xs, 2, (x) => x)).toBe("b");
    expect(moveUpBefore(xs, 5, (x) => x)).toBeUndefined();
  });

  test("entry labels: a title, an episode, a film item, a wanted subject", () => {
    expect(entryLabel(entry({ card: { id: "ti_9", name: "Heat" } }))).toEqual({
      name: "Heat",
      titleId: "ti_9",
      itemId: null,
    });
    expect(entryLabel(entry({ item: { item, titleName: "Andor" } })).name).toBe("Andor · 2×05 Pilot");
    expect(entryLabel(entry({ item: { item: { ...item, kind: "movie" }, titleName: "Heat" } })).name).toBe("Heat");
    expect(entryLabel(entry({ ref: "tmdb:movie:1", wanted: { name: "Dune", year: 2021 } }))).toEqual({
      name: "Dune (2021)",
      titleId: null,
      itemId: null,
    });
  });

  test("a smart filter carries only what was set", () => {
    expect(smartFilter({ kind: null, unwatched: false, minRating: null, sort: "added" })).toEqual({ sort: "added" });
    expect(smartFilter({ kind: "movie", unwatched: true, minRating: 7, sort: "rating" })).toEqual({
      sort: "rating",
      kind: "movie",
      unwatched: true,
      minRating: 7,
    });
  });

  test("editing a smart filter keeps what the form does not show and drops what it turned off", () => {
    const saved = { sort: "year" as const, kind: "movie" as const, minRating: 7, langs: ["it"], yearFrom: 1990 };
    expect(smartFields(saved)).toEqual({ kind: "movie", unwatched: false, minRating: 7, sort: "year" });
    expect(smartFilter({ kind: null, unwatched: true, minRating: null, sort: "name" }, saved)).toEqual({
      sort: "name",
      unwatched: true,
      langs: ["it"],
      yearFrom: 1990,
    });
    expect(smartFields(null)).toEqual({ kind: null, unwatched: false, minRating: null, sort: "added" });
  });

  test("file sizes", () => {
    expect(fileSize(2_500_000_000)).toBe("2.5 GB");
    expect(fileSize(300_000)).toBe("1 MB");
    expect(fileSize(450_000_000)).toBe("450 MB");
  });

  test("every label key exists", () => {
    for (const k of [...Object.values(problemKey), ...Object.values(reportStateKey), ...Object.values(issueKey)])
      expect(strings.en[k]).toBeString();
  });
});
