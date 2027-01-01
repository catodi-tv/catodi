import { expect, test } from "bun:test";
import {
  allowedForKids,
  baseCode,
  cardLangs,
  chips,
  collation,
  isUntagged,
  itemLanguages,
  languageOfCountry,
  languageOfName,
  orderCopies,
  pickImage,
  pickSubtitle,
  pickText,
  ratingAge,
  ratingCountry,
  textLanguages,
} from "./index.ts";
import {
  channelsName,
  codecName,
  containerName,
  decodeCeiling,
  languageName,
  plainParams,
  qualityBadge,
  qualityChoices,
  qualityName,
  rangeName,
  resolutionBadge,
  subtitleRow,
  versionLabels,
  versionOptions,
} from "./streams.ts";
import { ISO } from "./tables.ts";

const table = <A extends unknown[], R>(f: (...a: A) => R, cases: [...A, R][]) => {
  for (const c of cases) {
    const args = c.slice(0, -1) as A;
    expect([...args, f(...args)]).toEqual(c);
  }
};

test("baseCode: every tag form to the base code; untagged and unknown to null", () => {
  table(baseCode, [
    ["de", "de"],
    ["ger", "de"],
    ["deu", "de"],
    ["de-DE", "de"],
    ["de_CH", "de"],
    ["German", "de"],
    ["Deutsch", "de"],
    ["tedesco", "de"],
    ["ITA", "it"],
    ["Italiano", "it"],
    ["fre", "fr"],
    ["Français", "fr"],
    ["castellano", "es"],
    ["es-ES", "es"],
    ["es-419", "es-419"],
    ["es-MX", "es"],
    ["pt-BR", "pt-BR"],
    ["pt-PT", "pt"],
    ["por", "pt"],
    ["zh-Hant", "zh-TW"],
    ["zh-Hans", "zh"],
    ["zh-TW", "zh-TW"],
    ["chi", "zh"],
    ["中文", "zh"],
    ["日本語", "ja"],
    ["Русский", "ru"],
    ["한국어", "ko"],
    ["हिन्दी", "hi"],
    ["தமிழ்", "ta"],
    ["Türkçe", "tr"],
    ["العربية", "ar"],
    ["עברית", "he"],
    ["iw", "he"],
    ["nob", "nb"],
    ["Norsk", "no"],
    ["Suomi", "fi"],
    ["Kyrgyz", "ky"],
    ["und", null],
    ["mul", null],
    ["zxx", null],
    ["Unknown", null],
    ["", null],
    [null, null],
    [undefined, null],
    ["xx", null],
    ["Klingon", null],
  ]);
});

test("languageOfCountry: what most people there read; null for what is no country", () => {
  const of = ["DE", "AT", "US", "GB", "IT", "FR", "ES", "MX", "BR", "JP", "", "de"].map(languageOfCountry);
  expect(of).toEqual(["de", "de", "en", "en", "it", "fr", "es", "es", "pt", "ja", null, null]);
});

test("baseCode: every ISO 639-1 row resolves by both codes and its name", () => {
  const rows = ISO.split("\n");
  expect(rows.length).toBeGreaterThanOrEqual(183);
  for (const row of rows) {
    const [one, two = "", ...name] = row.split(" ");
    for (const c of [one, ...two.split("/"), name.join(" ").split("|")[0]]) expect([c, baseCode(c)]).toEqual([c, one]);
  }
});

test("isUntagged: absent and the placeholder codes, any case; an unknown real tag is tagged", () => {
  table(isUntagged, [
    [null, true],
    [undefined, true],
    ["", true],
    ["UND", true],
    ["mul", true],
    ["zxx", true],
    ["Undetermined", true],
    ["unknown", true],
    ["de", false],
    ["xx", false],
  ]);
});

test("languageOfName: codes and names in five languages, split on non-letters; mixes and misses are null", () => {
  table(languageOfName, [
    ["de", "de"],
    ["deu", "de"],
    ["ger", "de"],
    ["German", "de"],
    ["Deutsch", "de"],
    ["tedesco", "de"],
    ["Allemand", "de"],
    ["alemán", "de"],
    ["it", "it"],
    ["Italiano", "it"],
    ["italienisch", "it"],
    ["movies-it", "it"],
    ["Filme (DE)", "de"],
    ["English Movies", "en"],
    ["Français", "fr"],
    ["französisch", "fr"],
    ["Películas Español", "es"],
    ["spagnolo", "es"],
    ["Inglese", "en"],
    ["movies", null],
    ["de-it", null],
    ["Deutsch & English", null],
    ["to watch", null],
  ]);
});

test("textLanguages: person first, then audio, normalised and deduplicated", () => {
  table(textLanguages, [
    ["de", ["de", "it"], ["de", "it"]],
    ["de-CH", ["ger", "en"], ["de", "en"]],
    ["it", [], ["it"]],
    ["pt-BR", ["pt"], ["pt-BR", "pt"]],
  ]);
});

test("pickText: falls back per field, a lock wins over a better language, sortName follows name", () => {
  const rows = [
    { lang: "en", name: "The Garden of Words", sortName: "Garden of Words", overview: "EN overview", locked: [] },
    { lang: "de", name: "Der Garten der Worte", overview: "", tagline: null, locked: [] },
    { lang: "ja", name: "言の葉の庭", overview: "JA overview", tagline: "JA tagline", locked: [] },
  ];
  expect(pickText(rows, ["de", "it"], "ja")).toEqual({
    name: "Der Garten der Worte",
    sortName: "Der Garten der Worte",
    overview: "JA overview",
    tagline: "JA tagline",
    lang: "de",
  });
  expect(pickText(rows, ["fr"], null)).toMatchObject({ name: "The Garden of Words", sortName: "Garden of Words" });
  const locked = [
    ...rows,
    { lang: "it", name: "Il giardino delle parole", locked: ["name" as const] },
    { lang: "fr", name: "Le jardin des mots", locked: ["name" as const] },
  ];
  expect(pickText(locked, ["de"], "ja")).toMatchObject({ name: "Le jardin des mots", lang: "fr" });
  expect(pickText([], ["de"], null)).toEqual({ name: null, sortName: null, overview: null, tagline: null, lang: null });
});

test("pickImage: posters by language, textless, original, en; backdrops textless first; best rank", () => {
  const imgs = [
    { id: "en1", lang: "en", rank: 0 },
    { id: "ja1", lang: "ja", rank: 0 },
    { id: "none2", lang: null, rank: 2 },
    { id: "none1", lang: null, rank: 1 },
    { id: "de2", lang: "de", rank: 5 },
    { id: "de1", lang: "de", rank: 3 },
    { id: "ko1", lang: "ko", rank: 0 },
  ];
  const id = (k: "poster" | "backdrop", langs: string[], o: string | null, list = imgs) =>
    pickImage(list, k, langs, o)?.id ?? null;
  expect(id("poster", ["de"], "ja")).toBe("de1");
  expect(id("poster", ["it"], "ja")).toBe("none1");
  expect(id("backdrop", ["de"], "ja")).toBe("none1");
  const noTextless = imgs.filter((i) => i.lang);
  expect(id("poster", ["it"], "ja", noTextless)).toBe("ja1");
  expect(id("poster", ["it"], null, noTextless)).toBe("en1");
  expect(id("poster", ["it"], null, [{ id: "ko1", lang: "ko", rank: 0 }])).toBe("ko1");
  expect(id("poster", ["de"], null, [])).toBeNull();
});

test("itemLanguages: tags, then the library language for untagged or no audio, except in a mixed library", () => {
  table(itemLanguages, [
    [
      ["ger", "eng"],
      "it",
      [
        { lang: "de", via: "tag" },
        { lang: "en", via: "tag" },
      ],
    ],
    [[null], "de", [{ lang: "de", via: "library" }]],
    [
      ["und", "eng"],
      "de",
      [
        { lang: "en", via: "tag" },
        { lang: "de", via: "library" },
      ],
    ],
    [[], "it", [{ lang: "it", via: "library" }]],
    [[null], null, []],
    [[null], "mul", []],
    [["deu", null], "de", [{ lang: "de", via: "tag" }]],
    [["ger", "deu"], "de", [{ lang: "de", via: "tag" }]],
    [["xx"], "de", []],
  ]);
});

test("orderCopies: audio languages, then chips, then original, then by code; no edition first", () => {
  const c = (audioLanguage: string | null, edition: string | null = null) => ({ audioLanguage, edition });
  const copies = [c(null), c("fr"), c("ja"), c("en"), c("it", "Director's Cut"), c("it"), c("de")];
  const out = orderCopies(copies, ["it", "de"], ["en"], "ja");
  expect(out.map((x) => `${x.audioLanguage}${x.edition ? "+" : ""}`)).toEqual([
    "it",
    "it+",
    "de",
    "en",
    "ja",
    "fr",
    "null",
  ]);
});

test("pickSubtitle: off, forced, foreign, always; forced in the audio language beats nothing", () => {
  const s = (language: string | null, forced = false, hearingImpaired = false) => ({
    language,
    forced,
    hearingImpaired,
  });
  const subs = [s("en", false, true), s("en"), s("de", true), s("de"), s("ja", true)];
  const prefs = (mode: "off" | "forced" | "always" | "foreign", subtitleLanguages = ["en", "de"]) => ({
    mode,
    subtitleLanguages,
    audioLanguages: ["de"],
  });
  expect(pickSubtitle(subs, "de", prefs("off"))).toBeNull();
  expect(pickSubtitle(subs, "ger", prefs("forced"))).toBe(subs[2] ?? null);
  expect(pickSubtitle(subs, "it", prefs("forced"))).toBeNull();
  // Audio in the person's language: only the forced track.
  expect(pickSubtitle(subs, "de", prefs("foreign"))).toBe(subs[2] ?? null);
  // Foreign audio: the first subtitle language, plain before SDH.
  expect(pickSubtitle(subs, "jpn", prefs("foreign"))).toBe(subs[1] ?? null);
  expect(pickSubtitle([s("en", false, true)], "ja", prefs("foreign"))).toEqual(s("en", false, true));
  // Foreign audio, no subtitle in the person's languages: the forced track in the audio language.
  expect(pickSubtitle([s("ja", true), s("fr")], "ja", prefs("foreign"))).toEqual(s("ja", true));
  expect(pickSubtitle(subs, "de", prefs("always"))).toBe(subs[1] ?? null);
  expect(pickSubtitle(subs, "de", prefs("always", ["de"]))).toBe(subs[3] ?? null);
  expect(pickSubtitle([s("de", true)], "de", prefs("always", ["fr"]))).toEqual(s("de", true));
  expect(pickSubtitle([], "de", prefs("always"))).toBeNull();
  // No subtitle languages (a new profile): the audio languages stand in, so foreign audio still gets subtitles.
  const fresh = { mode: "foreign" as const, subtitleLanguages: [], audioLanguages: ["en"] };
  expect(pickSubtitle([s("it", true), s("en")], "it", fresh)).toEqual(s("en"));
  expect(pickSubtitle([s("en")], "en", fresh)).toBeNull();
});

test("chips: library languages with titles (never an audio language), by count then code, at most 8", () => {
  expect(chips({ de: 50, it: 30, en: 6, ja: 4, fr: 0 }, 100, ["de", "it", "fr", "en"])).toEqual(["de", "it", "en"]);
  expect(chips({ de: 50, ja: 40 }, 100, ["de"])).toEqual(["de"]);
  expect(chips({ ja: 4 }, 100, ["ja"])).toEqual(["ja"]);
  const many = Object.fromEntries("ab cd ef gh ij kl mn op qr".split(" ").map((l) => [l, 10]));
  expect(chips(many, 90, [])).toEqual("ab cd ef gh ij kl mn op".split(" "));
});

test("cardLangs: the user's languages first, then by code, three and +N", () => {
  table(cardLangs, [
    [["fr", "en", "it", "de", "ja"], ["it", "de"], { langs: ["it", "de", "en"], moreLangs: 2 }],
    [["en"], ["de"], { langs: ["en"], moreLangs: 0 }],
    [[], ["de"], { langs: [], moreLangs: 0 }],
  ]);
});

test("collation: an ICU language, else und", () => {
  table(collation, [
    ["de", "de-x-icu"],
    ["pt-BR", "pt-x-icu"],
    ["ger", "de-x-icu"],
    ["la", "und-x-icu"],
    [null, "und-x-icu"],
  ]);
});

test("ratingCountry: the tag's region, else by language, else US", () => {
  table(ratingCountry, [
    ["de-CH", "CH"],
    ["de_AT", "AT"],
    ["en-GB", "GB"],
    ["de", "DE"],
    ["it", "IT"],
    ["fr", "FR"],
    ["es", "ES"],
    ["en", "US"],
    ["ja", "US"],
    ["zh-Hant-TW", "TW"],
  ]);
});

test("ratingAge: each board's classes; unknown ratings and countries are null", () => {
  table(ratingAge, [
    ["DE", "0", 0],
    ["DE", "FSK 12", 12],
    ["DE", "fsk16", 16],
    ["DE", "ab 18", 18],
    ["AT", "14", 14],
    ["CH", "6", 6],
    ["DE", "14", null],
    ["IT", "T", 0],
    ["IT", "6+", 6],
    ["IT", "VM14", 14],
    ["IT", "18+", 18],
    ["FR", "TP", 0],
    ["FR", "10", 10],
    ["ES", "APTA", 0],
    ["ES", "7", 7],
    ["GB", "PG", 8],
    ["GB", "12A", 12],
    ["GB", "15", 15],
    ["US", "PG-13", 13],
    ["us", "R", 17],
    ["US", "NC-17", 18],
    ["US", "TV-Y7", 7],
    ["US", "TV-MA", 17],
    ["US", "NR", null],
    ["JP", "G", null],
  ]);
});

test("allowedForKids: country rating, then US, then GB; unrated is hidden", () => {
  table(allowedForKids, [
    [{ DE: "12" }, "DE", 12, true],
    [{ DE: "12" }, "DE", 6, false],
    [{ DE: "0" }, "DE", 0, true],
    [{ US: "PG-13", GB: "12A" }, "DE", 12, false],
    [{ US: "PG", DE: "16" }, "DE", 12, false],
    [{ US: "PG" }, "IT", 12, true],
    [{ GB: "U" }, "IT", 0, true],
    [{ DE: "NR", GB: "12" }, "DE", 12, true],
    [{}, "DE", 16, false],
    [{ JP: "G" }, "DE", 16, false],
  ]);
});

test("stream facts in plain words (W8b.1)", () => {
  expect(["de", "da", "es", "ca", "ml", "sw", "pt-BR", "xx"].map(languageName)).toEqual([
    "Deutsch",
    "Dansk",
    "Español",
    "Català",
    "മലയാളം",
    "Swahili",
    "Português (BR)",
    "XX",
  ]);
  expect(["aac", "AC3", "pcm_s24le", "weird"].map(codecName)).toEqual(["AAC", "Dolby Digital", "PCM", "WEIRD"]);
  expect([1, 2, 6, 8].map(channelsName)).toEqual(["Mono", "2 ch", "5.1", "7.1"]);
  expect(["matroska,webm", "mov,mp4,m4a,3gp,3g2,mj2", "mpegts", "avi", "nut"].map(containerName)).toEqual([
    "MKV",
    "MP4",
    "MPEG-TS",
    "AVI",
    "NUT",
  ]);
  expect(plainParams({ container: "matroska,webm", codec: "truehd", channels: 8 })).toEqual({
    container: "MKV",
    codec: "Dolby TrueHD",
    channels: 8,
  });
  // The audio-track reason names the chosen sound in its own language's name, never the raw code.
  expect(plainParams({ language: "en" })).toEqual({ language: "English" });
  expect(plainParams({ language: "" })).toEqual({ language: "–" });
  expect(plainParams(undefined)).toEqual({});
});

test("APP-63: one quality name by class (a scope film too) and HDR formats as people know them", () => {
  expect(
    [
      [3840, 2160],
      [3840, 1604],
      [1920, 800],
      [1280, 534],
      [720, 576],
      [null, 800],
    ].map(([w, h]) => qualityName(w ?? null, h ?? null)),
  ).toEqual(["4K", "4K", "1080p", "720p", "576p", null]);
  expect(["dv", "hdr10", "hdr10plus", "hlg"].map(rangeName)).toEqual(["Dolby Vision", "HDR10", "HDR10+", "HLG"]);
  expect(plainParams({ range: "hdr10", width: 3840, height: 1604 })).toEqual({
    range: "HDR10",
    width: 3840,
    height: 1604,
    quality: "4K",
  });
});

test("the Quality badge by both sides, so letterboxed films land in their class", () => {
  expect(
    [
      [3840, 2160],
      [3840, 1606],
      [2560, 1800],
      [1920, 1080],
      [1920, 800],
      [1440, 1000],
      [1280, 720],
      [1280, 536],
      [960, 700],
      [1024, 576],
      [720, 576],
      [0, 576],
      [null, null],
    ].map(([w, h]) => resolutionBadge(w ?? null, h ?? null)),
  ).toEqual(["4K", "4K", "4K", "FHD", "FHD", "FHD", "HD", "HD", "HD", "SD", "SD", null, null]);
});

test("the Quality steps: Original only when the file plays untouched, the own class a step within the device's ceiling", () => {
  const pick = (w: number | null, h: number | null, plays?: { original?: boolean; ceiling?: number | null }) =>
    qualityChoices(w, h, plays).map((c) => `${c.original ? "=" : ""}${c.badge}@${c.cap}`);
  // Untouched play: the own class is Original.
  expect(pick(3840, 1606, { original: true })).toEqual(["=4K@2160", "FHD@1080", "HD@720", "SD@480"]);
  expect(pick(1920, 800, { original: true })).toEqual(["=FHD@1080", "HD@720", "SD@480"]);
  expect(pick(1280, 536, { original: true })).toEqual(["=HD@720", "SD@480"]);
  // An SD file: one row, its own height as the cap (480 would be SD again).
  expect(pick(720, 576, { original: true })).toEqual(["=SD@576"]);
  // Converted (or not known yet, before the picture): the own class plainly, letterboxed 3840 × 1606 is 4K.
  expect(pick(3840, 1606, { original: false, ceiling: 2160 })).toEqual(["4K@2160", "FHD@1080", "HD@720", "SD@480"]);
  expect(pick(3840, 1606)).toEqual(["4K@2160", "FHD@1080", "HD@720", "SD@480"]);
  // An A10-like device decodes 1080 at most: no 4K step, before the picture or while converting.
  expect(pick(3840, 2160, { original: false, ceiling: 1080 })).toEqual(["FHD@1080", "HD@720", "SD@480"]);
  expect(pick(null, null, { ceiling: 1080 })).toEqual(["FHD@1080", "HD@720", "SD@480"]);
  // Original wins over the ceiling: it plays as it is.
  expect(pick(3840, 1606, { original: true, ceiling: 1080 })[0]).toBe("=4K@2160");
  expect(pick(null, null)).toEqual(["4K@2160", "FHD@1080", "HD@720", "SD@480"]);
});

test("the device's decode ceiling: the tallest H.264/HEVC/AV1 class it names", () => {
  const v = (codec: string, maxWidth: number, maxHeight: number) => ({ codec, maxWidth, maxHeight });
  expect(decodeCeiling([v("h264", 1920, 1080)])).toBe(1080);
  expect(decodeCeiling([v("h264", 1920, 1080), v("hevc", 3840, 2160)])).toBe(2160);
  expect(decodeCeiling([v("vp9", 3840, 2160)])).toBeNull();
});

test("the Quality badge: the picture that plays, else the cap, else Auto (null)", () => {
  // Before the first frame (no picture yet): what was asked, or Auto.
  expect(qualityBadge(null, undefined)).toBeNull();
  expect(qualityBadge(null, 720)).toBe("HD");
  // Playing with a known size: that size, never Auto, whatever was asked.
  expect(qualityBadge({ width: 3840, height: 1606 }, null)).toBe("4K");
  expect(qualityBadge({ width: 1280, height: 720 }, 2160)).toBe("HD");
  // Playing without a size: the cap in force, else Auto.
  expect(qualityBadge({ width: null, height: null }, 1080)).toBe("FHD");
  expect(qualityBadge({ width: null, height: null }, null)).toBeNull();
});

test("version labels: the picture always, then only what differs; twins get their size, then a number", () => {
  const v = (
    w: number,
    h: number,
    hdr: string,
    vc: string,
    audio: [string, string, number][],
    size = 1e10,
    edition: string | null = null,
  ) => ({
    edition,
    size,
    streams: [
      { kind: "video", codec: vc, language: null, channels: null, width: w, height: h, hdr },
      ...audio.map(([lang, codec, channels]) => ({
        kind: "audio",
        codec,
        language: lang,
        channels,
        width: null,
        height: null,
        hdr: null,
      })),
    ],
  });
  // Owner's example: a 4K HDR file with TrueHD and a 1080p one with DTS.
  expect(
    versionLabels(
      [v(3840, 2160, "hdr10", "hevc", [["en", "truehd", 8]]), v(1920, 1080, "sdr", "hevc", [["en", "dts", 6]])],
      "en",
    ),
  ).toEqual(["4K HDR10 · Dolby TrueHD 7.1", "1080p · DTS 5.1"]);
  // Rocky V: two German.DL rips the same in every way but size, and a multi-language WEB-DL; the sound in the copy's language.
  const dl = (size: number) =>
    v(
      1920,
      1040,
      "sdr",
      "h264",
      [
        ["de", "dts", 6],
        ["en", "dts", 6],
      ],
      size,
    );
  expect(
    versionLabels(
      [
        dl(14.2e9),
        v(
          1920,
          1038,
          "sdr",
          "hevc",
          [
            ["en", "aac", 6],
            ["de", "aac", 2],
          ],
          3.1e9,
        ),
        dl(13.9e9),
      ],
      "de",
    ),
  ).toEqual([
    "1080p · H.264 · DTS 5.1 · 14.2 GB",
    "1080p · HEVC · AAC 2 ch · 3.1 GB",
    "1080p · H.264 · DTS 5.1 · 13.9 GB",
  ]);
  // An edition tells them apart; identical files get a number.
  expect(
    versionLabels(
      [v(1920, 1080, "sdr", "h264", [], 1e9, "Director's Cut"), v(1920, 1080, "sdr", "h264", [], 1e9)],
      null,
    ),
  ).toEqual(["1080p · Director's Cut", "1080p"]);
  expect(versionLabels([v(1920, 1080, "dv", "hevc", []), v(1920, 1080, "dv", "hevc", [])], null)).toEqual([
    "1080p Dolby Vision · 10.0 GB",
    "1080p Dolby Vision · 10.0 GB (2)",
  ]);
});

test("version options: Automatic first and on unless the pick is a present file; none for one file", () => {
  const f = (id: string, height: number, missingSince: string | null = null) => ({
    id,
    edition: null,
    size: 1e9,
    missingSince,
    streams: [
      { kind: "video", codec: "h264", language: null, channels: null, width: (height * 16) / 9, height, hdr: null },
    ],
  });
  expect(versionOptions([f("mf_a", 1080), f("mf_b", 720, "2026-12-01")], null, "mf_b")).toEqual([]);
  const two = [f("mf_a", 1080), f("mf_b", 720)];
  expect(versionOptions(two, null, undefined)).toEqual([
    { id: "", label: null, on: true },
    { id: "mf_a", label: "1080p", on: false },
    { id: "mf_b", label: "720p", on: false },
  ]);
  expect(versionOptions(two, null, "mf_b").map((o) => o.on)).toEqual([false, false, true]);
});

test("subtitleRow: the screen's languages first, the rest in their order, max shown and the rest counted", () => {
  expect(subtitleRow(["ar", "de", "en", "es", "fr", "it", "ja", "nl"], ["it", "de"])).toEqual({
    shown: ["it", "de", "ar", "en", "es", "fr"],
    more: 2,
  });
  expect(subtitleRow(["en"], [], 6)).toEqual({ shown: ["en"], more: 0 });
});
