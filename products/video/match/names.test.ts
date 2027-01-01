// Name shapes that once stayed unmatched (staging's Health page, 26 Nov), with invented titles, each against a fake
// TMDB that answers the way TMDB does for such a case (localised names, alternative titles; ids made up, 9_000_xxx).
// Never the real TMDB, never real media: the files are a few bytes under a temp media root.
import { afterAll, expect, test } from "bun:test";
import { type FakeMovie, type FakeShow, MOVIES, SHOWS } from "@catodi/fake-tmdb";
import { and, eq } from "drizzle-orm";
import { externalId, item } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";
import { queries, similarity, titleKey } from "./match.ts";

const movie = (id: number, name: string, date: string, more: Partial<FakeMovie> = {}): FakeMovie => ({
  id,
  title: name,
  original: name,
  originalLanguage: "en",
  date,
  runtime: 100,
  genres: [],
  popularity: 10,
  imdb: null,
  text: { en: { name } },
  ratings: {},
  posters: [],
  backdrops: [],
  cast: [],
  ...more,
});
const show = (id: number, name: string, date: string, more: Partial<FakeShow> = {}): FakeShow => ({
  id,
  name,
  original: name,
  originalLanguage: "en",
  date,
  genres: [],
  popularity: 10,
  imdb: null,
  tvdb: null,
  text: { en: { name } },
  ratings: {},
  posters: [],
  backdrops: [],
  cast: [],
  seasons: { 1: 10 },
  ...more,
});

/** [library, path, the TMDB id it must match] */
const CASES: [string, string, string][] = [
  // Folders with the English name of a film that is called otherwise in the library's language, next to another film
  // of that name: a year off, and of the same year.
  ["movies/de", "Night Call (2020)/Bis.zum.Ufer.2020.German.DL.1080p.WEB.x264.mkv", "movie:9000032"],
  ["movies/de", "The Wide Green (1988)/The.Wide.Green.1988.German.DL.1080p.mkv", "movie:9000034"],
  // A folder a year before TMDB's date, next to a film nobody knows of exactly that year; and a name two films share
  // only once its number word is a digit.
  ["movies/it", "Impact (2004)/Impact - Contatto (2004) 1080p ITA ENG.mkv", "movie:9000036"],
  ["movies/en", "Eleven Two (2009)/Eleven.Two.2009.1080p.BluRay.x264.mkv", "movie:9000038"],
  ["movies/de", "Die Weisse Gasse (2011)/Die.Weisse.Gasse.2011.German.1080p.mkv", "movie:9000040"],
  ["movies/de", "Snow Lanterns (2025)/Snow.Lanterns.2025.German.1080p.WEB.x264.mkv", "movie:9000001"],
  ["movies/de", "Ein Einhalb Schneider (2008)/Ein.Einhalb.Schneider.2008.German.DL.1080p.mkv", "movie:9000002"],
  ["movies/de", "Pocket Giants 3 (2026)/Pocket.Giants.3.2026.German.WEB.mkv", "movie:9000003"],
  [
    "movies/en",
    "The Mighty Four First Light (2025)/The.Mighty.4.First.Light.2025.GERMAN.DL.2160p.HDR.DV.WEB.H265-NOGRP.mkv",
    "movie:9000004",
  ],
  ["movies/en", "410 to Mesa (2007)/410.to.Mesa.2007.1080p.BluRay.x264.mkv", "movie:9000005"],
  ["movies/en", "Star Harbor Iron Tide (2009)/Star Harbor - Movie 10 (2009) Iron Tide [1080p].mkv", "movie:9000006"],
  [
    "movies/en",
    "Star Harbor Pilot's Compass on the Island of Silent Birds (2002)/Star Harbor - Movie 03 (2002) Pilot's Compass [1080p] [x265] [pseudo].mkv",
    "movie:9000007",
  ],
  [
    "movies/en",
    "Star Harbor 3D Paper Kite Chase (2011)/Star Harbor - Movie 11 (2011) 3D - Paper Kite Chase [1080p] [x265] [pseudo].mkv",
    "movie:9000008",
  ],
  ["movies/en", "The Hidden Garden of Mirelle (2010)/The.Hidden.Garden.of.Mirelle.2010.1080p.mkv", "movie:9000009"],
  ["movies/en", "Q7 The Movie (2025)/Q7.The.Movie.2025.2160p.WEB-DL.mkv", "movie:9000010"],
  ["movies/de", "Blue - Going Blue (2022)/Blue.Going.Blue.2022.German.DL.1080p.mkv", "movie:9000011"],
  ["tv/de", "Beacon (2022) [tvdbid-900389]/Season 1/Beacon.S01E01.German.DL.1080p.WEB.x264.mkv", "tv:9000101"],
  ["tv/en", "Ember (2004) [tvdbid-900796]/Movies/[Kumo] Ember Movie - Echoes of Nobody (2006).mkv", "movie:9000012"],
  [
    "tv/en",
    "Ember (2004) [tvdbid-900796]/Movies/[Kumo] Ember Movie - The SilverFrost Revolt (2007).mkv",
    "movie:9000013",
  ],
  ["tv/en", "Ember (2004) [tvdbid-900796]/Movies/[Kumo] Ember Movie - Fade to Grey (2008).mkv", "movie:9000014"],
  ["tv/en", "Ember (2004) [tvdbid-900796]/Movies/[Kumo] Ember Movie - Ash Verse (2010).mkv", "movie:9000015"],
  [
    "tv/it",
    "Lumécat - Aim to Be a Lumécat Master (2023)/Season 1/Lumécat - Aim to Be a Lumécat Master - S01E01.mkv",
    "tv:9000102",
  ],
];

const movies: FakeMovie[] = [
  ...MOVIES,
  movie(9000001, "Snow Lanterns – Ain't No Cloud High Enough", "2025-10-23", {
    originalLanguage: "de",
    text: { en: { name: "Snow Lanterns – Ain't No Cloud High Enough" }, de: { name: "Snow Lanterns" } },
  }),
  movie(9000002, "1½ Tailors: In Search of the Golden Thread of Wendelgard", "2008-12-18", {
    original: "1½ Schneider – Auf der Suche nach dem goldenen Faden der Wendelgard",
    originalLanguage: "de",
    text: {
      en: { name: "1½ Tailors: In Search of the Golden Thread of Wendelgard" },
      de: { name: "1½ Schneider – Auf der Suche nach dem goldenen Faden der Wendelgard" },
    },
  }),
  movie(9000020, "Pocket Giants", "2015-06-17", { popularity: 90 }),
  movie(9000003, "Pocket Giants & Monsters", "2026-07-01", {
    alternatives: [{ country: "US", title: "Pocket Giants 3" }],
  }),
  movie(9000004, "The Mighty 4: First Light", "2025-07-23"),
  movie(9000021, "4:10 to Mesa", "1957-08-07"),
  movie(9000005, "4:10 to Mesa", "2007-09-06"),
  movie(9000006, "Star Harbor Film: Iron Tide", "2009-12-12", { originalLanguage: "ja" }),
  movie(9000007, "Star Harbor: Pilot's Compass in the Silent Bird Island", "2002-03-02", { originalLanguage: "ja" }),
  movie(9000008, "Star Harbor 3D: Kamidako Chase", "2011-03-19", {
    originalLanguage: "ja",
    alternatives: [{ country: "US", title: "Star Harbor 3D: Paper Kite Chase" }],
  }),
  // The franchise's other films around 2011, all more popular: Kamidako Chase is not among the five checked first.
  ...Array.from({ length: 6 }, (_, i) =>
    movie(9000050 + i, `Star Harbor 3D Adventure ${i + 1}`, `${i % 2 ? 2010 : 2012}-05-01`, {
      originalLanguage: "ja",
      popularity: 50 + i,
    }),
  ),
  movie(9000009, "Mirelle", "2010-07-17", {
    original: "庭のミレル",
    originalLanguage: "ja",
    alternatives: [{ country: "US", title: "The Hidden Garden of Mirelle" }],
  }),
  movie(9000022, "Q7: The Academy", "2025-04-29"),
  movie(9000010, "Q7", "2025-06-25", { popularity: 60 }),
  movie(9000023, "Blue", "2010-10-13", { popularity: 40 }),
  movie(9000011, "Going Blue", "2022-03-01", { text: { en: { name: "Going Blue" }, de: { name: "Blau" } } }),
  movie(9000012, "Ember: Echoes of Nobody", "2006-12-16", { originalLanguage: "ja" }),
  movie(9000013, "Ember: The SilverFrost Revolt", "2007-12-22", { originalLanguage: "ja" }),
  movie(9000014, "Ember: Fade to Grey", "2008-12-13", { originalLanguage: "ja" }),
  movie(9000030, "Comet: Return", "2024-08-13", { popularity: 90 }),
  movie(9000031, "Comet", "1979-05-25", { popularity: 20 }),
  movie(9000032, "Night Call", "2020-09-02", {
    original: "Rivage",
    originalLanguage: "fr",
    text: { en: { name: "Night Call" }, de: { name: "Bis zum Ufer" } },
  }),
  movie(9000033, "Night Call", "2021-01-01", { popularity: 30 }),
  movie(9000034, "The Wide Green", "1988-05-10", {
    original: "Le Grand Vert",
    originalLanguage: "fr",
    popularity: 60,
    text: { en: { name: "The Wide Green" }, de: { name: "Im Rausch der Wälder" } },
  }),
  movie(9000035, "The Wide Green", "1988-02-01", { popularity: 2 }),
  movie(9000036, "Impact", "2005-05-06", {
    text: { en: { name: "Impact" }, it: { name: "Impact - Contatto" } },
    details: { score: { average: 7, votes: 4000 } },
  }),
  movie(9000037, "Impact", "2004-10-16", { details: { score: { average: 5, votes: 3 } } }),
  movie(9000038, "Eleven Two", "2009-12-03", { details: { score: { average: 6, votes: 900 } } }),
  movie(9000039, "Eleven 2", "2009-09-09", { details: { score: { average: 7, votes: 9000 } } }),
  movie(9000040, "Die weiße Gasse", "2011-03-03", { originalLanguage: "de" }),
  movie(9000015, "Ember: Ash Verse", "2010-12-04", { originalLanguage: "ja" }),
];
const shows: FakeShow[] = [
  ...SHOWS,
  // Many more popular shows named like it: the right one is not on the first page of a search without the year.
  ...Array.from({ length: 25 }, (_, i) =>
    show(9000200 + i, `Beacon ${i + 1}`, `${1990 + i}-01-01`, { popularity: 50 }),
  ),
  // TMDB has no TVDB link for it, so the folder's id finds nothing and the name has to.
  show(9000101, "Beacon", "2022-09-21", { text: { en: { name: "Beacon" }, de: { name: "Beacon" } } }),
  show(9000102, "Lumécat: To Be a Lumécat Master", "2023-01-13", {
    original: "ルメキャット めざせルメキャットマスター",
    originalLanguage: "ja",
    text: { en: { name: "Lumécat: To Be a Lumécat Master" }, it: { name: "Lumécat: Diventa un Maestro Lumécat" } },
    alternatives: [{ country: "JP", title: "Lumécat: Aim to Be a Lumécat Master" }],
    seasons: { 1: 11 },
  }),
];

const k = await videoKit({ fake: { movies, shows } });
afterAll(() => k.close());

const tmdbOf = async (path: string) => {
  const v = (await k.files.versionsOf((await k.db.db.select({ id: item.id }).from(item)).map((r) => r.id))).find(
    (x) => x.path === path,
  );
  const [it] = await k.db.db
    .select({ t: item.titleId })
    .from(item)
    .where(eq(item.id, v?.itemId ?? ""));
  const [ext] = await k.db.db
    .select({ v: externalId.value })
    .from(externalId)
    .where(and(eq(externalId.owner, it?.t ?? ""), eq(externalId.source, "tmdb")));
  return ext?.v;
};

test("title keys: punctuation, number words, half, movie words", () => {
  expect(titleKey("4:10 to Mesa")).toBe(titleKey("410 to Mesa"));
  expect(titleKey("The Mighty 4: First Light")).toBe(titleKey("The Mighty Four First Light"));
  expect(titleKey("1½ Schneider")).toBe(titleKey("Ein Einhalb Schneider"));
  expect(titleKey("Q7 The Movie")).toBe(titleKey("Q7"));
  expect(titleKey("Ember Movie - Fade to Grey")).toBe(titleKey("Ember: Fade to Grey"));
  expect(titleKey("Movie")).toBe("movie");
  expect(titleKey("Pocket Giants 3")).not.toBe(titleKey("Pocket Giants"));
  expect(queries("Ein Einhalb Schneider")).toContain("1½ Schneider");
  expect(queries("410 to Mesa")).toContain("to Mesa");
  expect(queries("Blue - Going Blue")).toContain("Going Blue");
  expect(queries("Ember Movie - Fade to Grey")).toContain("Ember - Fade to Grey");
  expect(
    similarity(
      "Star Harbor Pilot's Compass on the Island of Silent Birds",
      "Star Harbor: Pilot's Compass in the Silent Bird Island",
    ),
  ).toBeGreaterThanOrEqual(0.75);
});

test("every once-unmatched name shape now matches", async () => {
  for (const folder of new Set(CASES.map((c) => c[0]))) {
    k.write(...CASES.filter((c) => c[0] === folder).map((c) => `${folder}/${c[1]}`));
    const lang = folder.split("/")[1] ?? "en";
    const lb = await k.library(folder, lang);
    await k.scan(lb.id);
  }
  const got = Object.fromEntries(await Promise.all(CASES.map(async (c) => [c[1], await tmdbOf(c[1])])));
  expect(got).toEqual(Object.fromEntries(CASES.map((c) => [c[1], c[2]])));
});

test("near misses stay unmatched: another year, another number", async () => {
  k.write("movies/xx/Pocket Giants (2026)/Pocket.Giants.2026.mkv", "movies/xx/Blue (2022)/Blue.2022.mkv");
  const lb = await k.library("movies/xx", "en");
  await k.scan(lb.id);
  expect(await tmdbOf("Pocket Giants (2026)/Pocket.Giants.2026.mkv")).toBeUndefined();
  expect(await tmdbOf("Blue (2022)/Blue.2022.mkv")).toBeUndefined();
});

test("an exact title beats a more popular 'Title: Subtitle' hit when the file has no year", async () => {
  k.write("movies/yy/Comet/Comet.mkv");
  const lb = await k.library("movies/yy", "en");
  await k.scan(lb.id);
  expect(await tmdbOf("Comet/Comet.mkv")).toBe("movie:9000031");
});
