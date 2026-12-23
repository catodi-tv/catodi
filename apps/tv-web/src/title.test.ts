import { expect, test } from "bun:test";
import { translator } from "@catodi/i18n";
import type { S } from "./api.ts";
import {
  boxLines,
  castAndCrew,
  chips,
  episodeAt,
  episodeLine,
  episodeName,
  facts,
  initials,
  left,
  moreHint,
  playLang,
  progress,
  rowStart,
  seasonTab,
  seriesKind,
  seriesLangRow,
  seriesPlay,
  subtitleChips,
  versionChoices,
} from "./title.ts";

const de = translator("de");

const screen = (kind: "movie" | "series", o: Partial<S["TitleScreen"]> = {}) =>
  ({
    title: {
      kind,
      year: 2019,
      certification: "FSK 12",
      runtimeMs: 112 * 60000,
      genres: ["Drama", "Thriller", "Krimi", "Mystery"],
      imdbRating: { value: 7.4, votes: 18204 },
      cast: [],
      crew: [],
    },
    languages: [],
    copies: [],
    seasons: [],
    season: null,
    defaults: { copyId: null, lang: null, versionId: null },
    ...o,
  }) as unknown as S["TitleScreen"];

const ep = (n: number, o: Partial<S["Item"]> = {}) =>
  ({
    id: `it_${n}`,
    titleId: "ti_a",
    season: 2,
    number: n,
    name: `F${n}`,
    runtimeMs: 52 * 60000,
    langs: ["de", "en"],
    available: true,
    ...o,
  }) as S["Item"];
const nu = (item: S["Item"], positionMs: number | null, durationMs: number | null) =>
  ({ item, positionMs, durationMs }) as S["NextUp"];

test("the facts line: at most three genres, no runtime for a series, nothing empty", () => {
  expect(facts(de, screen("movie"))).toBe("2019 · FSK 12 · 112 Min. · Drama, Thriller, Krimi · IMDb 7.4");
  expect(facts(de, screen("series"))).not.toContain("Min.");
  const bare = screen("movie");
  Object.assign(bare.title, { year: null, certification: null, runtimeMs: null, genres: [], imdbRating: null });
  expect(facts(de, bare)).toBe("");
});

test("chips: copies and editions, the first on, then the missing languages dashed", () => {
  const s = screen("movie", {
    copies: [
      { audioLanguage: "de", edition: null },
      { audioLanguage: "de", edition: "Director’s Cut" },
      { audioLanguage: "it", edition: null },
    ] as S["Copy"][],
    languages: [
      { lang: "de", items: 1, of: 1 },
      { lang: "en", items: 0, of: 1 },
    ],
  });
  expect(chips(de, s).map(({ key, name, ...c }) => c)).toEqual([
    { label: "Deutsch", on: true, missing: false },
    { label: "Deutsch · Director’s Cut", on: false, missing: false },
    { label: "Italiano", on: false, missing: false },
    { label: "English (nicht vorhanden)", on: false, missing: true },
  ]);
  const series = screen("series", {
    languages: [
      { lang: "de", items: 8, of: 10 },
      { lang: "en", items: 10, of: 10 },
    ],
  });
  expect(chips(de, series).map((c) => c.label)).toEqual(["Deutsch: 8 von 10 Folgen", "English: 10 von 10 Folgen"]);
});

test("chips: the row Play starts is on (the remembered language), not the first", () => {
  const s = screen("movie", {
    copies: [
      { id: "cp_de", audioLanguage: "de", edition: null },
      { id: "cp_en", audioLanguage: "en", edition: null },
    ] as S["Copy"][],
    defaults: { copyId: "cp_en", lang: "en", versionId: null },
  });
  expect(playLang(s)).toBe("cp_en");
  expect(chips(de, s).map((c) => c.on)).toEqual([false, true]);
  // A copy picked on the page (the remote's tab) is on instead, keyed by its id for Play.
  expect(chips(de, s, "cp_de").map((c) => [c.key, c.on])).toEqual([
    ["cp_de", true],
    ["cp_en", false],
  ]);
  const series = screen("series", {
    languages: [
      { lang: "de", items: 8, of: 10 },
      { lang: "en", items: 10, of: 10 },
    ],
    defaults: { copyId: null, lang: "en", versionId: null },
  });
  expect(playLang(series)).toBe("en");
  expect(chips(de, series).map((c) => c.on)).toEqual([false, true]);
  // A default that names no row: the first is on.
  const gone = { ...series, defaults: { copyId: null, lang: "it", versionId: null } };
  expect(playLang(gone)).toBeNull();
  expect(chips(de, gone).map((c) => c.on)).toEqual([true, false]);
});

test("progress and time left", () => {
  expect(progress(null, 10)).toBe(0);
  expect(progress(10, 10)).toBe(0);
  expect(progress(5, 10)).toBe(0.5);
  expect(left(de, 74 * 60000, 112 * 60000)).toBe("noch 38 Min.");
  // T16: one wording and one rounding for the title page, Home and the resume sheet: over an hour reads in hours.
  expect(left(de, 0, 65 * 60000)).toBe(left(de, 0, 64.6 * 60000));
  expect(left(de, 0, 65 * 60000)).toContain("1 Std.");
});

test("the episode row opens on the card Back lands on, else on the next episode of its season", () => {
  const n = nu(ep(4), 0, 1); // season 2
  expect(rowStart("episode/it_9", n, 2)).toBe("episode/it_9");
  expect(rowStart("play", n, 2)).toBe("episode/it_4");
  expect(rowStart(undefined, n, 1)).toBeUndefined();
  expect(rowStart(undefined, null, 2)).toBeUndefined();
});

test("the series button and the episode lines", () => {
  const n = nu(ep(4), 10 * 60000, 51 * 60000);
  expect(seriesPlay(de, n, [])).toEqual({ it: "it_4", label: "S2 · F4 weiterschauen" });
  expect(seriesPlay(de, null, [ep(1, { available: false }), ep(2)])).toEqual({
    it: "it_2",
    label: "S2 · F2 abspielen",
  });
  expect(seriesPlay(de, null, [ep(1, { available: false })])).toBeNull();
  expect(episodeLine(de, ep(4), n, "de")).toBe("noch 41 Min.");
  expect(episodeLine(de, ep(5), n, "de")).toBe("52 Min.");
  expect(episodeLine(de, ep(6, { langs: ["en"] }), null, "de")).toBe("52 Min. · nur EN");
  expect(episodeLine(de, ep(7, { available: false }), null, "de")).toBe("Fehlt auf der Festplatte");
  // The episode's own play state: watched, started half way, and next-up winning over an old watched mark.
  const seen = { watched: true, positionMs: 0, durationMs: 3_120_000 };
  expect(episodeLine(de, ep(5), null, "de", seen)).toBe("Gesehen · 52 Min.");
  const half = { watched: false, positionMs: 1_560_000, durationMs: 3_120_000 };
  expect(episodeLine(de, ep(5), null, "de", half)).toBe("noch 26 Min.");
  expect(episodeAt(ep(5), null, half)).toEqual({ positionMs: 1_560_000, durationMs: 3_120_000 });
  expect(episodeAt(ep(5), null, seen)).toBeNull();
  expect(episodeLine(de, ep(4), n, "de", seen)).toBe("noch 41 Min.");
});

test("the hint names what one Down press shows, nothing without cast or collection", () => {
  const box = { id: "co_1", name: "Der Pate", titles: 3, watched: 1, yearFrom: 1972, yearTo: 1990, posters: [] };
  const cast = [{ id: "pe_1", name: "Al Pacino", character: null, photo: null }];
  const withAll = screen("movie", { collection: box } as never);
  (withAll.title as { cast: unknown[] }).cast = cast;
  expect(moreHint(de, withAll)).toBe("Besetzung, Teil der Sammlung „Der Pate“");
  expect(moreHint(de, withAll, 4)).toBe("Besetzung, Mehr wie das, Teil der Sammlung „Der Pate“");
  const bare = screen("movie", { collection: null } as never);
  (bare.title as { cast: unknown[] }).cast = [];
  expect(moreHint(de, bare)).toBe("");
  // Only "Mehr wie das", or only a director: still a second screen.
  expect(moreHint(de, bare, 2)).toBe("Mehr wie das");
  (bare.title as { crew: unknown[] }).crew = [{ id: "pe_2", name: "F. F. Coppola", job: "director", photo: null }];
  expect(moreHint(de, bare)).toBe("Besetzung");
  expect(boxLines(de, box)).toEqual({ meta: "3 Titel · 1972–1990", watched: "1 von 3 gesehen" });
  expect(boxLines(de, { ...box, watched: 3, yearTo: null })).toEqual({
    meta: "3 Titel · 1972",
    watched: "alle gesehen",
  });
});

test("initials of a cast member without a photo", () => {
  expect(initials("Al Pacino")).toBe("AP");
  expect(initials("Cher")).toBe("C");
  expect(initials("  ")).toBe("?");
});

test("cast and crew on TV: crew after the cast with its job, one card per person", () => {
  const cast = [{ id: "pe_1", name: "Al Pacino", character: "Michael", photo: null }];
  const crew = [
    { id: "pe_2", name: "F. F. Coppola", job: "director" as const, photo: null },
    { id: "pe_2", name: "F. F. Coppola", job: "writer" as const, photo: null },
    { id: "pe_1", name: "Al Pacino", job: "writer" as const, photo: null },
  ];
  expect(castAndCrew(de, cast, crew).map((p) => [p.name, p.role])).toEqual([
    ["Al Pacino", "Michael · Drehbuch"],
    ["F. F. Coppola", "Regie · Drehbuch"],
  ]);
});

test("a series' Audio row only when it says more than one complete language; every chip in the same form (C1-12)", () => {
  const one = screen("series", { languages: [{ lang: "en", items: 10, of: 10 }] });
  expect(seriesLangRow(one)).toBe(false);
  const partial = screen("series", { languages: [{ lang: "en", items: 8, of: 10 }] });
  expect(seriesLangRow(partial)).toBe(true);
  const three = screen("series", {
    languages: [
      { lang: "en", items: 233, of: 234 },
      { lang: "de", items: 71, of: 234 },
      { lang: "it", items: 234, of: 234 },
    ],
  });
  expect(seriesLangRow(three)).toBe(true);
  expect(chips(de, three).map((c) => c.label)).toEqual([
    "English: 233 von 234 Folgen",
    "Deutsch: 71 von 234 Folgen",
    "Italiano: 234 von 234 Folgen",
  ]);
  // A language picked on the page is on, and named for "Plays in …".
  expect(
    chips(de, three, "it")
      .filter((c) => c.on)
      .map((c) => c.name),
  ).toEqual(["Italiano"]);
  const missing = screen("series", {
    languages: [
      { lang: "de", items: 10, of: 10 },
      { lang: "it", items: 0, of: 10 },
    ],
  });
  expect(seriesLangRow(missing)).toBe(true);
});

test("a series says Serie and its seasons; specials do not count; a film has no kind line", () => {
  const se = (number: number, episodes = 10, watched = 0) =>
    ({ number, episodes, watched }) as S["TitleScreen"]["seasons"][number];
  expect(seriesKind(de, screen("series", { seasons: [se(0), se(1), se(2), se(3)] }))).toEqual({
    kind: "Serie",
    rest: "3 Staffeln",
  });
  expect(seriesKind(de, screen("series", { seasons: [se(1)] }))).toEqual({ kind: "Serie", rest: "1 Staffel" });
  expect(seriesKind(de, screen("series"))).toEqual({ kind: "Serie", rest: "" });
  expect(seriesKind(de, screen("movie"))).toBeNull();
  expect(seasonTab(de, se(2))).toBe("Staffel 2");
  expect(seasonTab(de, se(2, 10, 3))).toBe("Staffel 2 · 3/10");
  expect(seasonTab(de, se(1, 10, 10))).toBe("Staffel 1 ✓");
  expect(seasonTab(de, se(0, 2, 1))).toBe("Specials · 1/2");
});

test("languages are named from the tables (no Intl.DisplayNames on the C1); an untagged copy says so", () => {
  const s = screen("movie", { copies: [{ audioLanguage: null, edition: null }] as S["Copy"][] });
  expect(chips(de, s)[0]?.label).toBe("Unbekannte Sprache");
  const DN = (Intl as { DisplayNames?: unknown }).DisplayNames;
  // biome-ignore lint/suspicious/noExplicitAny: removing it the way Chromium 79 lacks it
  delete (Intl as any).DisplayNames;
  try {
    const it = screen("movie", { copies: [{ audioLanguage: "it", edition: null }] as S["Copy"][] });
    expect(chips(de, it)[0]?.label).toBe("Italiano");
  } finally {
    (Intl as { DisplayNames?: unknown }).DisplayNames = DN;
  }
});

test("an episode without a name of its own reads Episode N, not 1. 1 (T12)", () => {
  const e = (name: string, number: number | null) => ({ ...ep(3), name, number }) as unknown as S["Item"];
  expect(episodeName(de, e("3", 3))).toBe("Folge 3");
  expect(episodeName(de, e("", 3))).toBe("Folge 3");
  expect(episodeName(de, e("Der Leuchtturm", 3))).toBe("3. Der Leuchtturm");
  expect(episodeName(de, e("Special", null))).toBe("Special");
});

const file = (id: string, height: number, codec: string, missing = false) =>
  ({
    id,
    edition: null,
    size: 1e10,
    missingSince: missing ? "2026-12-01T00:00:00Z" : null,
    streams: [
      { kind: "video", codec: "h264", language: null, channels: null, width: (height * 16) / 9, height, hdr: "sdr" },
      { kind: "audio", codec, language: "de", channels: 6, width: null, height: null, hdr: null },
    ],
  }) as unknown as S["MediaVersion"];

test("version row: none for one present file; Automatic first, on unless the pick is a file of this copy", () => {
  const one = {
    id: "cp_de",
    audioLanguage: "de",
    versions: [file("mf_a", 1080, "dts"), file("mf_gone", 2160, "truehd", true)],
  } as S["Copy"];
  expect(versionChoices(de, one, null)).toEqual([]);
  const two = { ...one, versions: [file("mf_a", 2160, "truehd"), file("mf_b", 1080, "dts")] } as S["Copy"];
  expect(versionChoices(de, two, null)).toEqual([
    { key: "", label: "Automatisch", on: true },
    { key: "mf_a", label: "4K · Dolby TrueHD 5.1", on: false },
    { key: "mf_b", label: "1080p · DTS 5.1", on: false },
  ]);
  expect(versionChoices(de, two, "mf_b").map((v) => v.on)).toEqual([false, false, true]);
  // A remembered file of another copy (or gone) is Automatic here.
  expect(versionChoices(de, two, "mf_other").map((v) => v.on)).toEqual([true, false, false]);
});

test("subtitle row: the viewer's languages first, six chips and then +N; none is empty", () => {
  const s = screen("movie", {
    languages: [
      { lang: "it", items: 1, of: 1 },
      { lang: "de", items: 1, of: 1 },
    ],
  });
  const copy = (subs: string[]) => ({ subtitleLanguages: subs }) as S["Copy"];
  expect(subtitleChips(de, s, copy(["ar", "de", "en", "es", "fr", "it", "ja", "nl"]))).toEqual([
    "Italiano",
    "Deutsch",
    "العربية",
    "English",
    "Español",
    "Français",
    "+2",
  ]);
  expect(subtitleChips(de, s, copy([]))).toEqual([]);
});
