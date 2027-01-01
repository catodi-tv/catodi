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
    a: "Die Papierlaterne (2019)/Die Papierlaterne (2019) - Director's Cut [German DL 1080p BluRay]-BREEZE.mkv",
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

test("a film's folder with a short name is renamed, never gets a second one inside; another year stays", () => {
  const t: Named = { name: "Beacon Runners: No Hill - Too Steep", year: 2019, known: [] };
  expect(run(t, [movie("a", "Runners (2019)/Beacon.Runners.No.Hill.Too.Steep.2019.1080p.WEB.x264-GRP.mkv")])).toEqual({
    a: "Beacon Runners No Hill - Too Steep (2019)/Beacon Runners No Hill - Too Steep (2019) [1080p WEB]-GRP.mkv",
  });
  for (const year of [2018, 2020])
    expect(
      run(film, [movie("a", `Paper Beacon (${year})/Paper.Beacon.${year}.German.1080p.WEB.x264-GRP.mkv`)]),
    ).toEqual({});
  // Others lie in it: not the film's own.
  expect(run(film, [movie("a", "Best of (2019)/Paper.Beacon.2019.mkv")], shared("Best of (2019)"))).toEqual({
    a: "Best of (2019)/Die Papierlaterne (2019)/Die Papierlaterne (2019).mkv",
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

const huette: Named = { name: "Die Hütte am See", year: 2010, known: ["The Lake Hut"] };
/** The new paths; a second time must change nothing. */
function once(t: Named, files: Tidied[], own = shared()) {
  const to = run(t, files, own);
  const then = files.map((f) => ({ ...f, rel: to[f.id] ?? f.rel }));
  expect([files[0]?.rel, run(t, then, own)]).toEqual([files[0]?.rel, {}]);
  return to;
}

test("no word that says something about the copy goes missing", () => {
  const release = "Die.Huette.am.See.2010.German.DL.1080p.BluRay.x264-GRP";
  // The scene's layout: the folder says it all, the file is shortened.
  expect(once(huette, [movie("a", `${release}/grp-dhas-1080p.mkv`)])).toEqual({
    a: "Die Hütte am See (2010)/Die Hütte am See (2010) [German DL 1080p BluRay]-GRP.mkv",
  });
  expect(once(huette, [movie("a", `${release.replace("German", "EXTENDED.German")}/grp-lakehut.mkv`)])).toEqual({
    a: "Die Hütte am See (2010)/Die Hütte am See (2010) - Extended [German DL 1080p BluRay]-GRP.mkv",
  });
  // What no tidy name says keeps the old one: the film gets a folder, a release folder that says it stays as it is.
  for (const word of [
    "Langfassung",
    "Kinofassung",
    "VERSIONE.ESTESA",
    "Marlow.Cut",
    "Extended.Directors.Cut",
    "Teil.1",
    "1of2",
    "Disc.2",
    "Part.II",
    "German.MD.TS",
    "German.Subbed",
    "CAM",
    "Open.Matte",
  ]) {
    const name = `The.Lake.Hut.2010.${word}.German.1080p.BluRay.x264-GRP`;
    expect(once(huette, [movie("a", `${name}.mkv`)])).toEqual({ a: `Die Hütte am See (2010)/${name}.mkv` });
    expect([word, once(huette, [movie("a", `${name}/grp-lakehut.mkv`)])]).toEqual([word, {}]);
    expect([word, once(huette, [movie("a", `The Lake Hut (2010)/${name}.mkv`)])]).toEqual([word, {}]);
  }
  // Also in the file's own name, where the folder does not say it.
  for (const file of ["grp-lakehut-dc", "grp-lakehut-kinofassung", "grp-lakehut.teil2", "grp-lakehut-720p"])
    expect([file, once(huette, [movie("a", `${release}/${file}.mkv`)])]).toEqual([file, {}]);
  // `part1` stays what it is called.
  expect(once(huette, [movie("a", "the.lake.hut.2010.part1.dvdrip.avi")])).toEqual({
    a: "Die Hütte am See (2010)/Die Hütte am See (2010) - part1 [DVDRip].avi",
  });
});

test("half episodes, and second ones the parser does not read, keep their names", () => {
  const dir = "Nordlicht - Hafen (2011)/Season 1";
  for (const no of ["s01e01-s01e02", "s01e01.e02", "s01e01_02", "s01e07a", "s01e07b", "s01e07v2"])
    expect([no, once(show, [ep("a", `${dir}/nordlicht.hafen.${no}.720p.web-grp.mkv`, "Nebel")])]).toEqual([no, {}]);
  // The episode's name in another language goes, a part of it does not.
  const fog = (rest: string, title: string) =>
    once(show, [
      { ...ep("a", `${dir}/nordlicht.hafen.s01e01.${rest}.720p.web-grp.mkv`, title), known: [title, "Fog", "L'épais"] },
    ]);
  expect(fog("fog", "Nebel")).toEqual({ a: `${dir}/Nordlicht - Hafen - S01E01 - Nebel [720p WEB]-grp.mkv` });
  expect(fog("fog.part.1", "Nebel")).toEqual({});
  // The catalog knows only its number: the file's own name for it stays.
  expect(fog("fog", "Folge 1")).toEqual({ a: `${dir}/Nordlicht - Hafen - S01E01 - fog [720p WEB]-grp.mkv` });
  // `100 Tage` is a name, `0416` counts on over all seasons; a word for the sound is not the episode's name.
  expect(fog("100.Tage", "Nebel")).toEqual({});
  expect(fog("0416.fog", "Nebel")).toEqual({
    a: `${dir}/Nordlicht - Hafen - S01E01 - 416 - Nebel [720p WEB]-grp.mkv`,
  });
  expect(fog("GerJapDub", "Nebel")).toEqual({});
  // Only words of the episode's own names may go: a language before a word the parser does not know is none.
  for (const words of ["fog.German.NOW", "German.XYZHD", "fog.VOSTFR", "UNCENSORED", "fog.German.Fassung.XY"])
    expect([words, fog(words, "Nebel")]).toEqual([words, {}]);
  expect(fog("L.Epais.German.DTSHD.DL", "Nebel")).toEqual({
    a: `${dir}/Nordlicht - Hafen - S01E01 - Nebel [German DL 720p WEB]-grp.mkv`,
  });
  const woman = (rest: string) =>
    once(show, [ep("a", `${dir}/nordlicht.hafen.s01e01.the.german.woman${rest}.720p-grp.mkv`, "The German Woman")]);
  expect(Object.keys(woman(""))).toEqual(["a"]);
  expect(woman(".German.XYZHD")).toEqual({});
  // Nor is a language before the name, though the series or the episode in another language has the word.
  const german = { ...ep("a", `${dir}/nordlicht.hafen.s01e01.german.die.frau.720p-grp.mkv`, "Die Frau") };
  expect(once(show, [{ ...german, known: ["Die Frau", "The German Woman"] }])).toEqual({});
  const princess: Named = { name: "The Spanish Princess", year: 2019, known: [] };
  const world = "The Spanish Princess (2019)/Season 1/the.spanish.princess.s01e01.spanish.the.wide.moor.720p-grp.mkv";
  expect(once(princess, [ep("a", world, "The Wide Moor")])).toEqual({});
  // One that keeps its name still goes to its season, but not out of a release folder that says more.
  expect(once(show, [ep("a", "Nordlicht.Hafen.S01E07a.German.720p-GRP.mkv", "Nebel")])).toEqual({
    a: "Nordlicht - Hafen (2011)/Season 01/Nordlicht.Hafen.S01E07a.German.720p-GRP.mkv",
  });
  const subbed = "Nordlicht.Hafen.S01.German.Subbed.720p-GRP";
  expect(once(show, [ep("a", `${subbed}/Nordlicht Hafen - S01E01.mkv`, "Nebel")])).toEqual({});
  // A readable name in a release folder gets that folder's words.
  expect(
    once(show, [ep("a", "Nordlicht.Hafen.S01.German.720p.WEB-GRP/Nordlicht Hafen - S01E01.mkv", "Nebel")]),
  ).toEqual({ a: "Nordlicht - Hafen (2011)/Season 01/Nordlicht - Hafen - S01E01 - Nebel [German 720p WEB]-GRP.mkv" });
});

test("two halves, and a year that is another film's, keep their names", () => {
  const dir = "Die Hütte am See (2010)";
  for (const file of [
    "the.lake.hut.a.avi",
    "The.Lake.Hut.2010-b.avi",
    "the.lake.hut.a.german.avi",
    "The.Lake.Hut.A.2010.German.DVDRip.avi",
    "the.lake.hut.1998.dvdrip.avi",
  ])
    expect([file, once(huette, [movie("a", `${dir}/${file}`)])]).toEqual([file, {}]);
  // One year off is the same film's in another country.
  expect(once(huette, [movie("a", `${dir}/the.lake.hut.2011.dvdrip.avi`)])).toEqual({
    a: `${dir}/${dir} [DVDRip].avi`,
  });
  expect(once(show, [ep("a", "Nordlicht - Hafen (2011)/Season 1/nordlicht.hafen.s01e01.a.avi", "A Day")])).toEqual({});
  // A folder that says another film's year stays, with all in it, unless the year is the title's own word.
  expect(once(huette, [movie("a", "The Lake Hut (1982)/the.lake.hut.german.1080p.mkv")])).toEqual({});
  expect(once(show, [ep("a", "Nordlicht Hafen (1985)/nordlicht.hafen.s01e01.720p.mkv", "Nebel")])).toEqual({});
  const deep = "Nordlicht Hafen/Nordlicht Hafen (1985)/nordlicht.hafen.s01e01.720p.mkv";
  expect(Object.values(once(show, [ep("a", deep, "Nebel")])).join()).not.toContain("Nebel");
  const ww: Named = { name: "Nordlicht 1984", year: 2020, known: [] };
  expect(once(ww, [movie("a", "nordlicht.1984.german.1080p.mkv")])).toEqual({
    a: "Nordlicht 1984 (2020)/Nordlicht 1984 (2020) [German 1080p].mkv",
  });
});

test("a disc's folders are never touched", () => {
  for (const inner of ["VIDEO_TS/VTS_01_1.VOB", "BDMV/STREAM/00001.m2ts", "Disc 1/BDMV/STREAM/00001.m2ts"])
    for (const dir of ["The.Lake.Hut.2010.German.BluRay-GRP", "The Lake Hut (2010)", "Kids"])
      expect(once(huette, [movie("a", `${dir}/${inner}`)], shared("Kids"))).toEqual({});
});

test("a film in a folder below its title's keeps name and place there", () => {
  expect(once(huette, [movie("a", "the.lake.hut/CD1/x.avi"), movie("b", "the.lake.hut/CD2/x.avi")])).toEqual({
    a: "Die Hütte am See (2010)/CD1/x.avi",
    b: "Die Hütte am See (2010)/CD2/x.avi",
  });
  for (const dir of ["Extended", "3D", "Kinofassung"])
    expect(once(huette, [movie("a", `The Lake Hut (2010)/${dir}/the.lake.hut.mkv`)])).toEqual({});
  expect(once(huette, [movie("a", "Kids/CD1/x.avi"), movie("b", "Kids/CD2/x.avi")], shared("Kids"))).toEqual({});
});

test("a folder that is the title's already is used, also when something else lies in it", () => {
  const dir = "Nordlicht - Hafen (2011)";
  const own = shared(dir, "Nordlicht Hafen");
  const files = [
    ep("a", `${dir}/Season 1/nordlicht.hafen.s01e01.720p-grp.mkv`, "Nebel"),
    ep("b", `${dir}/Nordlicht.Hafen.S02.720p.WEB-GRP/nordlicht.hafen.s02e01.mkv`, "Eis"),
    ep("c", `${dir}/Season 1/Nordlicht Hafen - S01E02.mkv`, "Tau"),
  ];
  expect(once(show, files, own)).toEqual({
    a: `${dir}/Season 1/Nordlicht - Hafen - S01E01 - Nebel [720p]-grp.mkv`,
    b: `${dir}/Season 2/Nordlicht - Hafen - S02E01 - Eis [720p WEB]-GRP.mkv`,
  });
  // Without its year: it holds others, so it keeps its name, and no second one goes into it.
  expect(once(show, [ep("a", "Nordlicht Hafen/Season 1/Nordlicht Hafen - S01E01.mkv", "Nebel")], own)).toEqual({});
  const lamp = "Die Papierlaterne (2019)";
  expect(once(film, [movie("a", `${lamp}/paper.beacon.mkv`)], shared(lamp))).toEqual({ a: `${lamp}/${lamp}.mkv` });
});

test("two copies in release folders that would get one name: the second stays in its own", () => {
  const dir = (codec: string) => `The.Lake.Hut.2010.German.1080p.WEB.${codec}-GRP`;
  expect(once(huette, [movie("a", `${dir("x264")}/lakehut.mkv`), movie("b", `${dir("x265")}/lakehut.mkv`)])).toEqual({
    a: "Die Hütte am See (2010)/Die Hütte am See (2010) [German 1080p WEB]-GRP.mkv",
    b: `${dir("x265")}/Die Hütte am See (2010) [German 1080p WEB]-GRP.mkv`,
  });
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
