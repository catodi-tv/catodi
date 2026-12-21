import { expect, test } from "bun:test";
import { translator } from "@catodi/i18n";
import type { S } from "./api.ts";
import { cachedPages, epsBand, gridWindow, railCaption, recentre, yearSpan } from "./grid.ts";
import { boxLines } from "./home.ts";

test("the window keeps three rows each side of the focused one, clamped at both ends", () => {
  expect(gridWindow(300, 0, 6)).toEqual({ from: 0, to: 24, above: 0, below: 46 });
  expect(gridWindow(300, 150, 6)).toEqual({ from: 132, to: 174, above: 22, below: 21 });
  expect(gridWindow(300, 299, 6)).toEqual({ from: 276, to: 300, above: 46, below: 0 });
});

test("a short grid, a partial last row, an empty grid and a nonsense row width", () => {
  expect(gridWindow(10, 3, 6)).toEqual({ from: 0, to: 10, above: 0, below: 0 });
  expect(gridWindow(61, 60, 6)).toEqual({ from: 42, to: 61, above: 7, below: 0 });
  expect(gridWindow(0, 0, 6)).toEqual({ from: 0, to: 0, above: 0, below: 0 });
  expect(gridWindow(5, 2, 0)).toEqual({ from: 0, to: 5, above: 0, below: 0 });
  expect(gridWindow(100, 500, 6).to).toBe(100); // a centre past the end (the grid shrank) clamps to the last row
});

test("the centre moves only when focus is two rows away", () => {
  expect(recentre(0, 5, 6)).toBe(0);
  expect(recentre(0, 11, 6)).toBe(0);
  expect(recentre(0, 12, 6)).toBe(12);
  expect(recentre(60, 48, 6)).toBe(48);
  expect(recentre(60, 54, 6)).toBe(60);
});

test("Back onto browse gets every page the cache holds, cursor by cursor, and pages on from the last", () => {
  const cache: Record<string, { items: number[]; nextCursor: string | null }> = {
    c2: { items: [61, 62], nextCursor: "c3" },
    c3: { items: [121], nextCursor: "c4" },
  };
  const peek = (c: string) => cache[c];
  expect(cachedPages("c2", peek)).toEqual({ items: [61, 62, 121], next: "c4" });
  expect(cachedPages(null, peek)).toEqual({ items: [], next: null });
  expect(cachedPages("c9", peek)).toEqual({ items: [], next: "c9" });
  cache.c3 = { items: [121], nextCursor: "c2" }; // a loop ends at the repeat
  expect(cachedPages("c2", peek).items).toEqual([61, 62, 121]);
});

const de = translator("de");
const band = (b: ReturnType<typeof epsBand>) =>
  b ? `${b.fresh ? `[${b.fresh}] ` : ""}${b.count}${b.of ? ` / ${b.of}` : ""} ${b.word}${b.done ? " ✓" : ""}` : null;

test("the episode band says each state of the design table", () => {
  expect(band(epsBand(de, { total: 32, watched: 0, new: 0 }))).toBe("32 Folgen"); // not started, and guests
  expect(band(epsBand(de, { total: 32, watched: 18, new: 0 }))).toBe("18 / 32 Folgen");
  expect(band(epsBand(de, { total: 16, watched: 14, new: 2 }))).toBe("[2 neu] 14 / 16 Folgen");
  expect(band(epsBand(de, { total: 32, watched: 32, new: 0 }))).toBe("32 / 32 Folgen ✓");
  expect(band(epsBand(de, { total: 1, watched: 0, new: 0 }))).toBe("1 Folge");
  expect(epsBand(de, undefined)).toBeNull(); // films
  expect(epsBand(de, { total: 0, watched: 0, new: 0 })).toBeNull();
});

test("the band's numbers and words in all five languages", () => {
  const eps = { total: 1504, watched: 1293, new: 1 };
  const got = (["en", "de", "it", "fr", "es"] as const).map((l) => band(epsBand(translator(l), eps)));
  expect(got[0]).toBe("[1 new] 1,293 / 1,504 episodes");
  expect(got[1]).toBe("[1 neu] 1.293 / 1.504 Folgen");
  expect(got[2]).toBe("[1 nuovo] 1.293 / 1.504 episodi");
  expect(got[3]?.replace(/\s/g, " ")).toBe("[1 nouveau] 1 293 / 1 504 épisodes");
  expect(got[4]).toBe("[1 nuevo] 1293 / 1504 episodios");
  expect(band(epsBand(translator("es"), { total: 12504, watched: 0, new: 0 }))).toBe("12.504 episodios");
});

test("the rail's caption: every title, the chosen genre, an old server without counts", () => {
  const page = {
    total: 1204,
    genres: [{ id: "18", name: "Drama", titles: 645 }],
  } as S["BrowseScreen"];
  expect(railCaption(de, page, undefined)).toBe("Alle Genres · 1204 Titel");
  expect(railCaption(de, page, "18")).toBe("Drama · 645 Titel");
  expect(railCaption(de, page, "99")).toBe(""); // a genre the page no longer lists
  const old = { genres: [{ id: "18", name: "Drama" }] } as unknown as S["BrowseScreen"];
  expect(railCaption(de, old, "18")).toBe("Drama");
});

test("a collection draws its box set from its own answer: no Home box set needed (W14.9)", () => {
  const t = translator("en");
  const c = { titles: 3, watched: 1, yearFrom: 2001, yearTo: 2005 } as S["Collection"];
  expect(boxLines(t, c)).toEqual({ meta: "3 titles · 2001–2005", watched: "1 of 3 watched" });
  expect(boxLines(t, { ...c, watched: 0, yearTo: 2001 }).meta).toBe("3 titles · 2001");
});

test("a collection's years", () => {
  const y = (year: number | null) => ({ year }) as S["Card"];
  expect(yearSpan([y(2018), y(2016), y(2024)])).toBe("2016–2024");
  expect(yearSpan([y(2016), y(null)])).toBe("2016");
  expect(yearSpan([y(null)])).toBe("");
});
