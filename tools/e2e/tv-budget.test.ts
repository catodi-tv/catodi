import { expect, test } from "bun:test";
import { createFakeTmdb, FAKE_TMDB_TOKEN } from "../fake-tmdb/index.ts";
import { budgetLibrary, CALIBRATION, imageSize, median, nextRate, p90 } from "./tv-budget.ts";

test("the budget library fills home's rows: distinct names, four genres of 75 films, files named for the scanner", () => {
  const lib = budgetLibrary();
  expect(lib.movies).toHaveLength(300);
  expect(new Set(lib.movies.map((m) => m.title)).size).toBe(300);
  expect(new Set(lib.shows.map((s) => s.name)).size).toBe(12);
  for (const g of [18, 80, 35, 878]) expect(lib.movies.filter((m) => m.genres[0] === g)).toHaveLength(75);
  expect(lib.files).toHaveLength(300 + 24 + 11 * 2);
  expect(new Set(lib.files).size).toBe(lib.files.length);
  expect(lib.files[0]).toBe("filme-de/Amber Harbour (1980)/Amber Harbour (1980).mp4");
  expect(lib.files).toContain("shows-en/Velvet Static Show/Season 01/Velvet Static Show - S01E24.mp4");
});

test("the fake TMDB finds every generated title by its file name and year", async () => {
  const lib = budgetLibrary();
  const tmdb = createFakeTmdb({ movies: lib.movies, shows: lib.shows });
  const search = async (kind: string, q: string, year: string) => {
    const y = kind === "movie" ? "year" : "first_air_date_year";
    const r = await tmdb.handle(
      new Request(`https://api.themoviedb.org/3/search/${kind}?query=${encodeURIComponent(q)}&${y}=${year}`, {
        headers: { authorization: `Bearer ${FAKE_TMDB_TOKEN}` },
      }),
    );
    return ((await r.json()) as { results: { id: number }[] }).results.map((x) => x.id);
  };
  for (const m of lib.movies) expect(await search("movie", m.title, m.date.slice(0, 4))).toEqual([m.id]);
  for (const s of lib.shows) expect(await search("tv", s.name, "")).toEqual([s.id]);
});

test("image sizes: posters 2:3, backdrops and stills 16:9, at the asked width", () => {
  expect(imageSize("w342", "poster-900001.jpg")).toEqual([342, 513]);
  expect(imageSize("w1280", "backdrop-900001.jpg")).toEqual([1280, 720]);
  expect(imageSize("w300", "still-950001-1-1.jpg")).toEqual([300, 169]);
});

test("median of odd and even runs; the calibration loop is plain ES5 and returns a number", () => {
  expect(median([1900, 1200, 2500])).toBe(1900);
  expect(median([1000, 2000])).toBe(1500);
  expect(p90([5, 1, 9, 3, 7, 2, 8, 4, 6, 10])).toBe(9);
  expect(typeof new Function(`return ${CALIBRATION}`)()).toBe("number");
  expect(CALIBRATION).not.toMatch(/=>|\blet\b|\bconst\b/);
});

test("the CDP rate converges on the asked slowdown, within 15 %, between 1 and 100", () => {
  expect(nextRate(10, 9.2, 10)).toBe(10); // close enough
  expect(nextRate(10, 4, 10)).toBe(25); // the throttle gave 4× for 10: ask for more
  expect(nextRate(25, 14, 10)).toBe(18); // overshot: back off
  expect(nextRate(80, 2, 10)).toBe(100); // capped
  expect(nextRate(2, 40, 10)).toBe(1); // never below full speed
  expect(nextRate(10, 0, 10)).toBe(100); // a loop that took no time scales from a floor, never divides by zero
});
