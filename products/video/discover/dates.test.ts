// When a film is out, per country (spec.md "Dates").
import { expect, test } from "bun:test";
import { filmDates, filmWaits } from "./dates.ts";

const TODAY = "2026-11-24";
/** `DE: "3 2026-12-17, 4 2027-03-03"`: TMDB's release type and day. */
const film = (by: Record<string, string>, over: { release_date?: string; status?: string } = {}) => ({
  release_date: "2026-11-12",
  release_dates: {
    results: Object.entries(by).map(([iso_3166_1, list]) => ({
      iso_3166_1,
      release_dates: list.split(", ").map((x) => {
        const [type, day] = x.split(" ");
        return { certification: "", type: Number(type), release_date: `${day}T00:00:00.000Z` };
      }),
    })),
  },
  ...over,
});

test("home is the earlier of digital and disc in the viewer's country, cinema that country's day", () => {
  const f = film({ DE: "5 2027-03-20, 3 2026-12-17, 4 2027-03-03", US: "3 2026-11-12, 4 2027-01-15" });
  expect(filmDates(f, "DE")).toEqual({ cinema: "2026-12-17", home: "2027-03-03", homeCountry: null });
  expect(filmWaits(f, "DE", TODAY)).toEqual({ expected: "2027-03-03" });
  expect(filmWaits(f, "DE", "2027-03-03")).toBeNull();
  // A country TMDB has nothing for: another's home day, named; TMDB's main date for cinemas.
  expect(filmDates(f, "IT")).toEqual({ cinema: "2026-11-12", home: "2027-01-15", homeCountry: "US" });
});

test("only in cinemas, not yet in cinemas, no date at all: waits without a day; the cinema day is never promised", () => {
  expect(filmWaits(film({ DE: "3 2026-11-12" }), "DE", TODAY)).toEqual({ expected: null });
  expect(filmWaits(film({ DE: "3 2027-05-01" }), "DE", TODAY)).toEqual({ expected: null });
  expect(filmWaits(film({}, { release_date: "", status: "Planned" }), "DE", TODAY)).toEqual({ expected: null });
});

test("out all the same: long after cinemas without a home date, released without any, a late reissue", () => {
  expect(filmWaits(film({ DE: "3 1985-05-01" }, { release_date: "1985-05-01" }), "DE", TODAY)).toBeNull();
  expect(filmWaits(film({}, { release_date: "", status: "Released" }), "DE", TODAY)).toBeNull();
  expect(filmWaits(film({ DE: "3 1985-05-01, 5 2027-02-01", US: "5 1999-01-01" }), "DE", TODAY)).toBeNull();
});

test("a film that goes straight to homes has no cinema date", () => {
  expect(filmDates(film({ US: "4 2026-11-12" }), "US")).toEqual({
    cinema: null,
    home: "2026-11-12",
    homeCountry: null,
  });
});
