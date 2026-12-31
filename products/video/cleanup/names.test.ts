import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parse } from "@catodi/parse-name";
import { clean, fold, type Named, ownFolders, type Tidied, tidy } from "./names.ts";

const film: Named = { name: "Die Papierlaterne", year: 2019, known: ["Paper Beacon", "Die Papierlaterne"] };
const show: Named = { name: "Nordlicht: Hafen", year: 2011, known: ["Northern Light: Harbour"] };
const movie = (id: string, rel: string): Tidied => ({ id, rel, kind: "movie", titles: [null] });
const ep = (id: string, rel: string, ...titles: (string | null)[]): Tidied => ({ id, rel, kind: "episode", titles });
/** Only these folders hold files of others too. */
const shared =
  (...dirs: string[]) =>
  (d: string) =>
    !dirs.includes(d);
const run = (t: Named, files: Tidied[], own = shared()) =>
  Object.fromEntries([...tidy(t, files, own)].map(([id, x]) => [id, x.to]));

test("a film gets its own folder and a readable name that keeps what the old one said about the copy", () => {
  expect(
    run(film, [movie("a", "Paper.Beacon.2019.Directors.Cut.German.DL.1080p.BluRay.x264-BREEZE/bre-paper.mkv")]),
  ).toEqual({
    a: "Die Papierlaterne (2019)/Die Papierlaterne (2019) [German DL 1080p BluRay]-BREEZE.mkv",
  });
  expect(run(film, [movie("a", "Paper.Beacon.2019.Directors.Cut.German.1080p.WEB-DL.H264-BREEZE.mkv")])).toEqual({
    a: "Die Papierlaterne (2019)/Die Papierlaterne (2019) - Director's Cut [German 1080p WEB-DL]-BREEZE.mkv",
  });
  // A folder of others stays, with a new one in it; ID tags stay with the title.
  expect(run(film, [movie("a", "Kids/paper_beacon.avi")], shared("Kids"))).toEqual({
    a: "Kids/Die Papierlaterne (2019)/Die Papierlaterne (2019).avi",
  });
  expect(run(film, [movie("a", "Paper Beacon [tmdb-7]/paper_beacon-cd1.avi")])).toEqual({
    a: "Die Papierlaterne (2019) [tmdb-7]/Die Papierlaterne (2019) - cd1.avi",
  });
});

test("a season of hundreds keeps its three digits, so a file manager sorts it", () => {
  expect(run(show, [ep("a", "Northern.Light.Harbour/Season 1/northern.light.harbour.s01e007.mkv", "Nebel")])).toEqual({
    a: "Nordlicht - Hafen (2011)/Season 1/Nordlicht - Hafen - S01E007 - Nebel.mkv",
  });
});

test("what fits stays: another known name, another tool's style, a season folder in any language", () => {
  expect(
    run(film, [
      movie("a", "Paper Beacon (2019) {tmdb-7}/Paper Beacon (2019) Bluray-1080p.mkv"),
      movie("b", "Paper Beacon (2019) {tmdb-7}/Paper Beacon (2019) [WEBDL-720p][AAC 2.0]-BREEZE.mkv"),
    ]),
  ).toEqual({});
  expect(
    run(show, [
      ep("a", "Northern Light - Harbour (2011)/Staffel 1/Northern Light - Harbour - S01E01 - Fog.mkv", "Nebel"),
      ep("b", "Northern Light - Harbour (2011)/Specials/Northern Light Harbour - 0x02 - Extra.mkv", "Mehr"),
    ]),
  ).toEqual({});
});

test("a series: one folder, season folders like those there, episode names in the library's language", () => {
  expect(
    run(show, [
      ep("a", "Northern.Light.Harbour.S01.720p-GRP/northern.light.harbour.s01e01.720p.hdtv-grp.mkv", "Nebel"),
      ep("b", "Northern.Light.Harbour.S02.720p-GRP/northern.light.harbour.s02e01e02.720p.hdtv-grp.mkv", "Eis", "Tau"),
    ]),
  ).toEqual({
    a: "Nordlicht - Hafen (2011)/Season 01/Nordlicht - Hafen - S01E01 - Nebel [720p HDTV]-grp.mkv",
    b: "Nordlicht - Hafen (2011)/Season 02/Nordlicht - Hafen - S02E01-E02 - Eis + Tau [720p HDTV]-grp.mkv",
  });
  expect(
    run(show, [
      ep("a", "Nordlicht Hafen/Staffel 1/Nordlicht Hafen - S01E01.mkv", "Nebel"),
      ep("b", "Nordlicht Hafen/nordlicht.hafen.s02e03.mkv", "Folge 3"),
      ep("c", "Nordlicht Hafen/nordlicht.hafen.s00e01.mkv", null),
    ]),
  ).toEqual({
    a: "Nordlicht - Hafen (2011)/Staffel 1/Nordlicht Hafen - S01E01.mkv",
    b: "Nordlicht - Hafen (2011)/Staffel 2/Nordlicht - Hafen - S02E03.mkv",
    c: "Nordlicht - Hafen (2011)/Specials/Nordlicht - Hafen - S00E01.mkv",
  });
});

test("the numbers are the file's, never the catalog's; without a season and an episode the name stays", () => {
  expect(run(show, [ep("a", "Nordlicht Hafen/Season 17/nordlicht.hafen.S17E50.0416.mkv", "Ende")])).toEqual({
    a: "Nordlicht - Hafen (2011)/Season 17/Nordlicht - Hafen - S17E50 - 416 - Ende.mkv",
  });
  expect(run(show, [ep("a", "Nordlicht Hafen [tvdb-3]/[Breeze] Nordlicht Hafen - 0416.mkv", "Ende")])).toEqual({
    a: "Nordlicht - Hafen (2011) [tvdb-3]/[Breeze] Nordlicht Hafen - 0416.mkv",
  });
  // Below a folder with a year such a file would read as a film: the folder stays as it is then.
  expect(run(show, [ep("a", "Nordlicht Hafen/Nordlicht Hafen - 0416.mkv", "Ende")])).toEqual({});
});

test("extras keep their names and folders; two copies never get one name", () => {
  expect(
    run(film, [
      movie("a", "paper.beacon.2019/paper.beacon.2019.1080p.mkv"),
      movie("b", "paper.beacon.2019/paper_beacon_2019_1080p.mkv"),
      { id: "c", rel: "paper.beacon.2019/Trailers/teaser.mkv", kind: "extra", titles: [] },
    ]),
  ).toEqual({
    a: "Die Papierlaterne (2019)/Die Papierlaterne (2019) [1080p].mkv",
    b: "Die Papierlaterne (2019)/paper_beacon_2019_1080p.mkv",
    c: "Die Papierlaterne (2019)/Trailers/teaser.mkv",
  });
});

test("names every disk takes, and a title that is all punctuation tricks", () => {
  expect(clean('What/If: "Two"?')).toBe("What-If - 'Two'");
  expect(clean(".hack")).toBe("hack");
  expect(fold("Père & Fils: L'été")).toBe("pere fils lete");
  const long = "Ein sehr langer Folgentitel ".repeat(12);
  const [to] = Object.values(run(show, [ep("a", "x/nordlicht.hafen.s01e01.mkv", long)], shared("x")));
  expect(to).toBe("x/Nordlicht - Hafen (2011)/Season 01/Nordlicht - Hafen - S01E01.mkv");
});

test("the folder that is a title's own: named for it and its files only", () => {
  const f = (rel: string) => movie("a", rel);
  const of = (rel: string, own = shared()) => ownFolders(film, [f(rel)], own).get("a");
  expect(of("Kids/Paper Beacon/film.mkv")).toBe("Kids/Paper Beacon");
  expect(of("Kids/film.mkv")).toBeNull();
  expect(of("Paper Beacon/film.mkv", shared("Paper Beacon"))).toBeNull();
  expect(of("Paper Beacon/Paper Beacon (2019)/film.mkv")).toBe("Paper Beacon/Paper Beacon (2019)");
});

test("the corpus: every new name reads back as the old one, and tidying twice changes nothing more", () => {
  const rows = readFileSync(new URL("../../../packages/parse-name/parse.corpus.tsv", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => l.split("\t")[0] as string);
  let renamed = 0;
  for (const rel of rows) {
    const was = parse(rel);
    if (!was.title || !fold(was.title) || was.kind === "extra") continue;
    const t: Named = { name: was.title, year: was.year ?? 2001, known: [] };
    const file: Tidied = { id: "a", rel, kind: was.kind, titles: was.episodes.map(() => was.episodeTitle) };
    const own = (d: string) => d !== "movies" && d !== "tv";
    const to = tidy(t, [file], own).get("a")?.to;
    if (!to) continue;
    renamed++;
    const now = parse(to);
    const facts = (p: typeof was) => [p.kind, p.season, p.episodes, p.absolute, p.part, p.threeD];
    expect([rel, ...facts(now)]).toEqual([rel, ...facts(was)]);
    expect([rel, now.edition?.toLowerCase()]).toEqual([rel, was.edition?.toLowerCase()]);
    expect([rel, tidy(t, [{ ...file, rel: to }], own).get("a")]).toEqual([rel, undefined]);
  }
  expect(renamed).toBeGreaterThan(300);
});
