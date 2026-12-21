// Library suggestions (spec.md "Suggestions") on real layouts, as plain folder lists: no disk, no database.
import { expect, test } from "bun:test";
import { guessLanguage, kindOfName, suggest } from "./files.ts";

const root = "/media";
const folders = (rels: string[], held: Record<string, string> = {}) =>
  rels.map((r) => ({
    path: `${root}/${r}`,
    language: guessLanguage(`${root}/${r}`, root),
    libraryId: held[r] ?? null,
  }));
const short = (s: { name: string; paths: string[] }[]) =>
  s.map((x) => [x.name, ...x.paths.map((p) => p.slice(root.length + 1))]);

/** The household: four roots with de, en, it, plus trash (and scripts in one), as onboarding.ts builds it. */
const roots = ["movies-nas", "tv-nas", "movies-one18T", "tv-one18T"];
const household = roots.flatMap((r) => [
  r,
  ...["de", "en", "it", "trash", ...(r === "movies-nas" ? ["scripts"] : [])].map((d) => `${r}/${d}`),
]);

test("the household layout: six libraries, each language of a kind across both disks", () => {
  const s = suggest(folders(household), root);
  expect(short(s)).toEqual([
    ["Movies · de", "movies-nas/de", "movies-one18T/de"],
    ["Movies · en", "movies-nas/en", "movies-one18T/en"],
    ["Movies · it", "movies-nas/it", "movies-one18T/it"],
    ["TV · de", "tv-nas/de", "tv-one18T/de"],
    ["TV · en", "tv-nas/en", "tv-one18T/en"],
    ["TV · it", "tv-nas/it", "tv-one18T/it"],
  ]);
  expect(s.map((x) => [x.kind, x.language])).toEqual([
    ["movies", "de"],
    ["movies", "en"],
    ["movies", "it"],
    ["tv", "de"],
    ["tv", "en"],
    ["tv", "it"],
  ]);
});

test("a language folder holding kind folders: the kind folders, never the parent", () => {
  expect(short(suggest(folders(["de", "de/movies", "de/serien", "it", "it/Filme"]), root))).toEqual([
    ["Movies · de", "de/movies"],
    ["TV · de", "de/serien"],
    ["Movies · it", "it/Filme"],
  ]);
});

test("titles that happen to name a language are never suggested; nested kind/language folders are", () => {
  const s = suggest(folders(["movies", "movies/It (2017)", "movies/The Italian Job", "nas", "nas/movies/de"]), root);
  expect(short(s)).toEqual([
    ["Movies", "movies"],
    ["Movies · de", "nas/movies/de"],
  ]);
});

test("a language folder of unknown kind is its own library, named by its path; trash and scripts never", () => {
  const s = suggest(
    folders(["anime-nas", "anime-nas/de", "anime-one18T", "anime-one18T/de", "trash", "scripts"]),
    root,
  );
  expect(short(s)).toEqual([
    ["anime-nas/de", "anime-nas/de"],
    ["anime-one18T/de", "anime-one18T/de"],
  ]);
  expect(s[0]?.kind).toBeNull();
});

test("folders in, around or equal to a library are left out; names never collide with a library's", () => {
  const libs = [
    { name: "movies · DE", paths: [`${root}/movies-nas/de`] },
    { name: "TV · de", paths: [`${root}/tv-nas`] },
  ];
  const s = suggest(folders(household, { "movies-nas/de": "lb_x" }), root, libs);
  expect(short(s).find((x) => x[0]?.startsWith("Movies · de"))).toEqual(["Movies · de 2", "movies-one18T/de"]);
  expect(short(s).find((x) => x[0]?.startsWith("TV · de"))).toEqual(["TV · de 2", "tv-one18T/de"]);
  expect(s.flatMap((x) => x.paths).some((p) => p.startsWith(`${root}/tv-nas/`))).toBe(false);
});

test("the docs' films and series, and their names in our five languages, need no language folder", () => {
  const s = suggest(folders(["films", "series", "music", "Filme alt"]), root);
  expect(s).toEqual([
    { name: "Movies", kind: "movies", language: null, paths: ["/media/films"] },
    { name: "TV", kind: "tv", language: null, paths: ["/media/series"] },
  ]);
  for (const n of ["movies", "Movie", "Film", "Filme", "Spielfilme", "Cinema", "Cine", "Películas", "peliculas"])
    expect([n, suggest(folders([n]), root)[0]?.kind]).toEqual([n, "movies"]);
  for (const n of ["TV", "TV Shows", "tvshows", "tv-series", "Serie", "Serie TV", "Serien", "Séries", "Se\u0301ries"])
    expect([n, suggest(folders([n]), root)[0]?.kind]).toEqual([n, "tv"]);
});

test("kinds read from words, not substrings", () => {
  expect([kindOfName("movies-nas"), kindOfName("Serien"), kindOfName("moviestar"), kindOfName("Film (DE)")]).toEqual([
    "movies",
    "tv",
    null,
    "movies",
  ]);
});
