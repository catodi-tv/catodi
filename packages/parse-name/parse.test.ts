import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { type Parsed, parse, parseSidecar, release } from "./index.ts";
import { full, libraryRelative, testMediaPaths } from "./report.ts";

const corpus = (await Bun.file(new URL("./parse.corpus.tsv", import.meta.url)).text())
  .split("\n")
  .filter((l) => l && !l.startsWith("#"));

/** One corpus row as the TSV writes it. */
function row(p: Parsed): string[] {
  const ids = Object.entries(p.ids).map(([k, v]) => `${k}:${v}`);
  return [
    p.kind,
    p.title ?? "",
    String(p.year ?? ""),
    String(p.season ?? ""),
    p.episodes.join(","),
    p.absolute.join(","),
    p.episodeTitle ?? "",
    p.edition ?? "",
    p.threeD ? "3d" : "",
    p.languages.join(","),
    ids.join(","),
    String(p.part ?? ""),
  ];
}

describe("corpus", () => {
  test("has at least 600 rows", () => expect(corpus.length).toBeGreaterThanOrEqual(600));
  test.each(corpus.map((l) => l.split("\t")))("%s", (path, ...want) => {
    expect(row(parse(libraryRelative(path)))).toEqual(want.concat(Array(12 - want.length).fill("")));
  });
});

describe("parse", () => {
  test("never throws and stays linear on hostile input", () => {
    const hostile = [
      "",
      "/",
      "....",
      "[[[[",
      "((((",
      "-".repeat(5000),
      `${"a.".repeat(3000)}S01E01.mkv`,
      "S99E9999-E1",
    ];
    const t0 = performance.now();
    for (const h of hostile) expect(() => parse(h)).not.toThrow();
    expect(performance.now() - t0).toBeLessThan(500);
    expect(parse("").kind).toBe("movie");
    expect(parse("").title).toBeNull();
  });

  test("a range wider than 50 episodes keeps the first", () => {
    expect(parse("Show (2001) [tvdbid-1]/Season 1/Show.S01E01-E99.mkv").episodes).toEqual([1]);
  });

  test("full: title plus year or an episode position", () => {
    expect(full(parse("Up (2009)/Up.mkv"))).toBe(true);
    expect(full(parse("Up.mkv"))).toBe(false);
    expect(full(parse("Show (2001) [tvdbid-1]/Specials/Show Special.mkv"))).toBe(false);
  });
});

describe("parseSidecar", () => {
  test.each([
    [".ita.forced", { language: "it", forced: true, hearingImpaired: false, default: false }],
    [".eng.0", { language: "en", forced: false, hearingImpaired: false, default: false }],
    [".en.sdh", { language: "en", forced: false, hearingImpaired: true, default: false }],
    [".German", { language: "de", forced: false, hearingImpaired: false, default: false }],
    [".default", { language: null, forced: false, hearingImpaired: false, default: true }],
    [".pt-BR.cc", { language: "pt-BR", forced: false, hearingImpaired: true, default: false }],
    [".nob", { language: "nb", forced: false, hearingImpaired: false, default: false }],
    [".chi.forced", { language: "zh", forced: true, hearingImpaired: false, default: false }],
    [".hrv-sdh", { language: "hr", forced: false, hearingImpaired: true, default: false }],
    ["_fre_foreign", { language: "fr", forced: true, hearingImpaired: false, default: false }],
    [".ja.hi.default", { language: "ja", forced: false, hearingImpaired: true, default: true }],
    [".und", { language: null, forced: false, hearingImpaired: false, default: false }],
    [".x.whatever.2", { language: null, forced: false, hearingImpaired: false, default: false }],
  ])("%s", (rest, want) => expect(parseSidecar(rest)).toEqual(want));
});

describe("release", () => {
  test.each([
    ["Film.2019.German.DL.1080p.BluRay.x264-BREEZE.mkv", "German DL 1080p BluRay", "BREEZE"],
    ["Film.2019.2160p.UHD.BluRay.REMUX.DV.HDR10.HEVC-GRP.mkv", "2160p DV HDR10 BluRay Remux", "GRP"],
    ["Film (2019) [German DL 1080p BluRay Proper]-BREEZE.mkv", "German DL 1080p BluRay Proper", "BREEZE"],
    ["Show.S01E02.Title.1080p.NF.WEB-DL.DDP5.1.ITA.ENG.SUBS.H264-Two.mkv", "Italian English 1080p WEB-DL", "Two"],
    ["Show.S01E02.1080p.WEB-DL.mkv", "1080p WEB-DL", null],
    ["Film.2010.3D.HSBS.1080p.BluRay.x264-GRP.mkv", "3D HSBS 1080p BluRay", "GRP"],
    ["Show - S01E02 - German Lessons.mkv", "", null],
    ["Film (2019).mkv", "", null],
  ])("%s", (file, words, group) => {
    const r = release(file);
    expect([r.words.join(" "), r.group]).toEqual([words, group]);
  });
});

// The real 16,394 paths live in `.local/test-media` (gitignored); skip when they are not here.
const paths = testMediaPaths;
test.skipIf(!existsSync(paths))("the real library parses fully for at least 99.5 % of paths", async () => {
  const lines = (await Bun.file(paths).text()).split("\n").filter(Boolean);
  const ok = lines.filter((l) => full(parse(libraryRelative(l)))).length;
  expect(ok / lines.length).toBeGreaterThan(0.995);
});
