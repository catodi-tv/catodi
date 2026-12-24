import { expect, test } from "bun:test";
import { languages, translator } from "@catodi/i18n";
import { datesLine, discoverBy, type Subject, subjectFacts } from "./subject.ts";

const now = Date.parse("2026-12-24T10:00:00Z");
const none = { cinema: null, home: null, homeCountry: null, firstAired: null, lastAired: null, next: null };
const film = (dates: Partial<Subject["dates"]>, year: number | null = 2026) =>
  ({ kind: "movie", year, status: "released", dates: { ...none, ...dates } }) as const;
const series = (dates: Partial<Subject["dates"]>, status: Subject["status"] = "running") =>
  ({ kind: "series", year: 2026, status, dates: { ...none, ...dates } }) as const;
const en = (s: Parameters<typeof datesLine>[0]) => datesLine(s, translator("en"), "en", now);

test("a film: cinema, then at home from about or since, another country's date marked", () => {
  expect(en(film({ cinema: "2026-12-17", home: "2027-03-03" }))).toBe("In cinemas Dec 17 · At home from about Mar 3");
  expect(en(film({ home: "2026-12-24" }))).toBe("At home since Dec 24");
  // The year only when it is not plain which one.
  expect(en(film({ home: "2027-09-03" }))).toBe("At home from about Sep 3, 2027");
  expect(en(film({ home: "2027-03-03", homeCountry: "US" }))).toBe("At home from about Mar 3 (US)");
});

test("no date for home is said of a new film only", () => {
  expect(en(film({ cinema: "2026-12-17" }))).toBe("In cinemas Dec 17 · No date for home yet");
  expect(en(film({ cinema: "1972-03-24" }, 1972))).toBe("In cinemas Mar 24, 1972");
  expect(en(film({}))).toBe("No date for home yet");
  expect(en(film({}, null))).toBe("No date for home yet");
  expect(en(film({}, 1972))).toBeNull();
});

test("a series: it starts, its next episode, or when it ended", () => {
  const next = { date: "2027-01-07", season: 1, episode: 7 };
  expect(en(series({ firstAired: "2026-11-12", next }))).toBe("Next episode Jan 7 (S1 · E7)");
  expect(en(series({ firstAired: "2027-02-12", next: { ...next, date: "2027-02-12" } }))).toBe("Starts Feb 12");
  expect(en(series({ lastAired: "2024-05-01" }, "ended"))).toBe("Ended 2024");
  // A next episode TMDB has not moved on from says nothing; nor does a running series without one.
  expect(en(series({ next: { ...next, date: "2026-12-01" } }))).toBeNull();
  expect(en(series({ lastAired: "2026-12-01" }))).toBeNull();
});

test("every language fills every line, in its own dates", () => {
  const all = [
    film({ cinema: "2026-12-17", home: "2027-03-03" }),
    film({ cinema: "2026-12-17", home: "2026-12-20" }),
    film({ cinema: "2026-12-17" }),
    series({ next: { date: "2026-12-28", season: 1, episode: 7 } }),
    series({ firstAired: "2026-12-28" }),
    series({ lastAired: "2024-05-01" }, "ended"),
  ];
  for (const l of languages)
    for (const s of all) expect(datesLine(s, translator(l), l, now), l).toMatch(/^[^{}]*\d[^{}]*$/);
  expect(datesLine(all[0] as never, translator("de"), "de", now)).toBe("Kinostart 17. Dez. · Zu Hause ab etwa 3. März");
});

test("the facts name the score's source", () => {
  const s = { kind: "movie", year: 2026, runtimeMin: 118, seasons: null, tmdb: { value: 7.3, votes: 911 } } as const;
  const t = translator("en");
  expect(subjectFacts({ ...s, imdb: { value: 7.6, votes: 18234 } }, t, "en").join(" · ")).toBe(
    "Movie · 2026 · 118 min · IMDb 7.6 (18,234 votes)",
  );
  expect(subjectFacts({ ...s, imdb: null }, t, "en", true).at(-1)).toBe("TMDB 7.3");
  expect(
    subjectFacts({ kind: "series", year: null, runtimeMin: 45, seasons: 1, imdb: null, tmdb: null }, t, "en"),
  ).toEqual(["Series", "1 season"]);
});

test("genres and tags open Discover on the title's type", () => {
  expect(discoverBy({ kind: "series", anime: true }, { genre: 16 })).toBe("/discover?type=anime&genre=16");
  expect(discoverBy({ kind: "movie", anime: false }, { tag: 9, name: "cat & mouse" })).toBe(
    "/discover?type=movie&tag=9&tagName=cat%20%26%20mouse",
  );
});
