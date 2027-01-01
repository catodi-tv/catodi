import { expect, test } from "bun:test";
import type { Schemas } from "@catodi/client";
import { translator } from "@catodi/i18n";
import { QueryClient } from "@tanstack/react-query";
import {
  ageLabel,
  boxSetText,
  castAndCrew,
  castFits,
  copyDetail,
  downloadTile,
  endsLine,
  episodeMarks,
  episodeView,
  factsLine,
  languageRows,
  markedHome,
  markedScreen,
  markWatched,
  originalNameOf,
  partialLang,
  progressOf,
  relatedWhy,
  requestKey,
  requestLang,
  seasonEmptyNote,
  seasonLabel,
  seriesPlay,
  setOnList,
  shownRow,
  shownSeasons,
  timeLeft,
} from "./title.ts";

const de = translator("de");
const en = translator("en");
type Screen = Schemas["TitleScreen"];
type Item = Schemas["Item"];

const stream = (o: Partial<Schemas["Stream"]>): Schemas["Stream"] => ({
  index: 0,
  kind: "video",
  codec: "hevc",
  language: null,
  title: null,
  default: true,
  forced: false,
  hearingImpaired: false,
  channels: null,
  width: null,
  height: null,
  hdr: null as never,
  dvProfile: null,
  bitDepth: null,
  profile: null,
  level: null,
  interlaced: false,
  external: false,
  ...o,
});
const version = (streams: Schemas["Stream"][], o: Partial<Schemas["MediaVersion"]> = {}) =>
  ({
    id: "mf_a",
    libraryId: "lb_a",
    itemId: "it_m",
    path: "a.mkv",
    size: 1,
    container: "matroska",
    durationMs: 124 * 60_000,
    bitrateKbps: null,
    edition: null,
    streams,
    missingSince: null,
    addedAt: "2026-11-24T20:15:00Z",
    ...o,
  }) as Schemas["MediaVersion"];
const copy = (id: string, audioLanguage: string | null, o: Partial<Schemas["Copy"]> = {}): Schemas["Copy"] => ({
  id,
  itemId: "it_m",
  edition: null,
  audioLanguage,
  subtitleLanguages: [],
  versions: [
    version([
      stream({ width: 3840, height: 2160, hdr: "hdr10" as never }),
      stream({ kind: "audio", codec: "ac3", language: audioLanguage, channels: 6 }),
    ]),
  ],
  ...o,
});

const screen = (o: Partial<Screen> & { kind?: "movie" | "series" } = {}): Screen =>
  ({
    title: {
      id: "ti_a",
      kind: o.kind ?? "movie",
      name: "Il treno di notte",
      originalName: null,
      textLanguage: "de",
      originalLanguage: "it",
      year: 2019,
      overview: null,
      tagline: null,
      genres: ["Drama", "Thriller"],
      certification: "FSK 12",
      runtimeMs: 112 * 60_000,
      poster: null,
      backdrop: null,
      logo: null,
      langs: ["de", "it"],
      externalIds: {},
      matched: true,
      cast: [],
      imdbRating: { value: 7.4, votes: 18204 },
      addedAt: "2026-11-24T20:15:00Z",
    },
    languages: [],
    copies: [],
    seasons: [],
    season: null,
    ...o,
  }) as unknown as Screen;

const episode = (n: number, o: Partial<Item> = {}): Item => ({
  id: `it_e${n}`,
  kind: "episode",
  titleId: "ti_a",
  season: 2,
  number: n,
  name: `Folge ${n}`,
  overview: null,
  airDate: null,
  runtimeMs: 48 * 60_000,
  still: null,
  langs: ["de", "en"],
  joinedTo: null,
  available: true,
  ...o,
});

test("the facts line follows the board, in the person's locale", () => {
  expect(factsLine(screen(), de, "de").join(" · ")).toBe(
    "2019 · FSK 12 · 112 Min. · Drama, Thriller · IMDb 7,4 (18.204 Stimmen)",
  );
  expect(factsLine(screen(), de, "de", true).at(-1)).toBe("IMDb 7,4");
  // Nothing known: no empty parts, no dangling dots.
  const bare = screen();
  Object.assign(bare.title, { year: null, certification: null, runtimeMs: null, genres: [], imdbRating: null });
  expect(factsLine(bare, de, "de")).toEqual([]);
  // A series counts its regular seasons (specials do not count), one too ("Serie · N Staffeln", W9.6).
  const seasons = [0, 1, 2, 3].map((n) => ({ number: n, episodes: 2, totalEpisodes: null })) as Screen["seasons"];
  expect(factsLine(screen({ kind: "series", seasons }), de, "de")).toContain("3 Staffeln");
  expect(factsLine(screen({ kind: "series", seasons: seasons.slice(0, 2) }), de, "de")).toContain("1 Staffel");
  expect(factsLine(screen({ kind: "series", seasons: seasons.slice(0, 1) }), de, "de").join()).not.toContain("Staffel");
  // A season with no episodes here and none TMDB knows of has no tab, so it is not counted either (VAPP-13).
  const bare5 = [...seasons, { number: 4, episodes: 0, totalEpisodes: 0 }] as Screen["seasons"];
  expect(factsLine(screen({ kind: "series", seasons: bare5 }), de, "de")).toContain("3 Staffeln");
  // The copy that plays sets the runtime (VAPP-17: a Special Edition runs longer).
  expect(factsLine(screen(), de, "de", false, 154 * 60_000)).toContain("154 Min.");
});

test("a copy's detail: original marker, resolution, HDR, audio layout, edition runtime, missing", () => {
  // Subtitles have their own row of chips (owner, 13 Dec 2026), not the copy's detail.
  expect(copyDetail(copy("cp_de", "de", { subtitleLanguages: ["de", "en"] }), "it", de)).toBe(
    "4K · HDR10 · Dolby Digital 5.1",
  );
  expect(copyDetail(copy("cp_it", "it"), "it", de)).toBe("Originalsprache · 4K · HDR10 · Dolby Digital 5.1");
  expect(copyDetail(copy("cp_dc", "de", { edition: "Director’s Cut" }), "it", de)).toContain("124 Min.");
  const gone = copy("cp_x", "de");
  (gone.versions[0] as { missingSince: string | null }).missingSince = "2026-11-20T00:00:00Z";
  expect(copyDetail(gone, null, de)).toContain("Datei fehlt");
  expect(copyDetail(copy("cp_n", "de", { versions: [] }), null, de)).toBe("");
});

test("a film whose file names no language says so, never a code", () => {
  const s = screen({
    copies: [copy("cp_x", null), copy("cp_y", null, { edition: "Director’s Cut" })],
    languages: [],
  });
  expect(languageRows(s, de, () => false).map((r) => r.title)).toEqual([
    "Unbekannte Sprache",
    "Unbekannte Sprache · Director’s Cut",
  ]);
});

test("movie rows: one per copy and edition, then a dashed row only for languages someone can request", () => {
  const s = screen({
    copies: [copy("cp_de", "de"), copy("cp_dc", "de", { edition: "Director’s Cut" }), copy("cp_it", "it")],
    languages: [
      { lang: "de", items: 1, of: 1 },
      { lang: "it", items: 1, of: 1 },
      { lang: "en", items: 0, of: 1 },
      { lang: "fr", items: 0, of: 1 },
    ],
  });
  const rows = languageRows(s, de, (l) => l === "en");
  expect(rows.map((r) => r.title)).toEqual([
    "Deutsch",
    "Deutsch · Director’s Cut",
    "Italiano",
    "Nicht in deiner Sprache: English",
  ]);
  const req = rows.at(-1);
  expect(req?.request).toBe(true);
  expect(requestLang(req?.key ?? "")).toBe("en");
  expect(requestLang("cp_de")).toBeNull();
  expect(requestKey("fr")).toBe("request:fr");
  // A library language picked on this device is offered too when it is missing, once.
  expect(languageRows(s, de, () => true, ["es", "de", "en"]).flatMap((r) => (r.request ? [r.key] : []))).toEqual([
    "request:es",
    "request:en",
    "request:fr",
  ]);
  // Nobody may request (kids, no target): no dashed row at all.
  expect(languageRows(s, de, () => false).some((r) => r.request)).toBe(false);
});

test("shownRow: the tapped row, else the one Play starts (the remembered language), else the first", () => {
  // The memory says English, the first row is German: English shows as picked, as Play starts it.
  const film = screen({ defaults: { copyId: "cp_en", lang: "en", versionId: null } });
  expect(shownRow(film, ["cp_de", "cp_en"], null)).toBe("cp_en");
  expect(shownRow(film, ["cp_de", "cp_en"], "cp_de")).toBe("cp_de");
  // A default no longer offered (greyed out, gone): the first.
  expect(shownRow(film, ["cp_de"], null)).toBe("cp_de");
  expect(shownRow(film, [], null)).toBeNull();
  const show = screen({ kind: "series", defaults: { copyId: null, lang: "en", versionId: null } });
  expect(shownRow(show, ["de", "en"], null)).toBe("en");
  expect(shownRow(show, ["de", "en"], "fr")).toBe("en");
});

test("series rows show coverage; the rest of a language is requestable only when it is partial", () => {
  const s = screen({
    kind: "series",
    languages: [
      { lang: "de", items: 8, of: 10 },
      { lang: "en", items: 10, of: 10 },
      { lang: "it", items: 0, of: 10 },
    ],
  });
  Object.assign(s.title, { originalLanguage: "en" });
  const rows = languageRows(s, de, () => true);
  expect(rows.map((r) => [r.key, r.detail])).toEqual([
    ["de", "8 von 10 Folgen auf Deutsch"],
    ["en", "Originalsprache · Alle 10 Folgen"],
    ["request:it", "Nicht auf Italiano in der Mediathek."],
  ]);
  expect(partialLang(s, "de", () => true)).toBe("de");
  expect(partialLang(s, "en", () => true)).toBeNull();
  expect(partialLang(s, "de", () => false)).toBeNull();
  expect(partialLang(screen(), "de", () => true)).toBeNull();
});

test("progress and time left", () => {
  expect(progressOf(0, 100)).toBeNull();
  expect(progressOf(50, null)).toBeNull();
  expect(progressOf(100, 100)).toBeNull();
  expect(progressOf(25, 100)).toBe(0.25);
  expect(timeLeft(74 * 60_000, 112 * 60_000, de)).toBe("noch 38 Min.");
  expect(timeLeft(99_000, 100_000, en)).toBe("1 min left");
});

const nu = (item: Item, positionMs: number | null, durationMs: number | null): Schemas["NextUp"] => ({
  item,
  titleName: "Northern Fields",
  poster: null,
  reason: positionMs ? "resume" : "next",
  positionMs,
  durationMs,
  at: "2026-11-24T20:15:00Z",
});

test("the series button continues next-up, else plays the first available episode of the season", () => {
  const eps = [episode(1, { available: false }), episode(2)];
  const next = nu(episode(4), 10 * 60_000, 50 * 60_000);
  expect(seriesPlay(next, eps, de)).toMatchObject({ label: "S2 · F4 weiterschauen", positionMs: 600_000 });
  expect(seriesPlay(null, eps, de)).toMatchObject({ label: "S2 · F2 abspielen", positionMs: 0 });
  expect(seriesPlay(null, [episode(1, { available: false })], de)).toBeNull();
  expect(seriesPlay(null, [episode(1, { season: null })], de)?.label).toBe("Abspielen");
});

test("episode rows: the next one, one missing, one only in another language", () => {
  const next = nu(episode(4), 10 * 60_000, 51 * 60_000);
  expect(episodeView(episode(4), next, "de", de)).toEqual({
    next: true,
    missing: false,
    progress: 10 / 51,
    watched: false,
    startMs: 10 * 60_000,
    kicker: "Folge 4 · Als nächstes",
    title: "Folge 4",
    meta: "noch 41 Min. · DE EN",
  });
  expect(episodeView(episode(5), next, "de", de)).toMatchObject({
    next: false,
    progress: null,
    meta: "48 Min. · DE EN",
  });
  expect(episodeView(episode(6, { langs: ["en"] }), null, "de", de).meta).toBe("48 Min. · nur EN");
  expect(episodeView(episode(7, { available: false }), null, "de", de)).toMatchObject({
    missing: true,
    meta: "Nicht in der Mediathek",
  });
  expect(episodeView(episode(8, { number: null, runtimeMs: null, langs: [] }), null, null, de)).toMatchObject({
    kicker: "",
    title: "Folge 8",
    meta: "",
  });
});

test("episode rows carry their own play state: watched, started, unplayed; next-up wins", () => {
  const w = { itemId: "it_e5", watched: true, positionMs: 0, durationMs: 48 * 60_000 };
  expect(episodeView(episode(5), null, "de", de, w)).toMatchObject({
    watched: true,
    progress: null,
    startMs: 0,
    kicker: "Folge 5 · Gesehen",
    meta: "48 Min. · DE EN",
  });
  const half = { itemId: "it_e6", watched: false, positionMs: 24 * 60_000, durationMs: 48 * 60_000 };
  expect(episodeView(episode(6), null, "de", de, half)).toMatchObject({
    watched: false,
    progress: 0.5,
    startMs: 24 * 60_000,
    kicker: "Folge 6",
    meta: "noch 24 Min. · DE EN",
  });
  // The next-up row keeps next-up's words even when an older play state says watched (a rewatch).
  const next = nu(episode(5), 10 * 60_000, 48 * 60_000);
  expect(episodeView(episode(5), next, "de", de, w)).toMatchObject({
    watched: false,
    kicker: "Folge 5 · Als nächstes",
  });
});

test("a box set's lines: titles and years, then how much was watched", () => {
  const b: Schemas["BoxSet"] = {
    id: "co_1",
    name: "Der Pate",
    titles: 3,
    watched: 1,
    yearFrom: 1972,
    yearTo: 1990,
    posters: [],
  };
  expect(boxSetText(b, de)).toEqual({ meta: "3 Titel · 1972–1990", watched: "1 von 3 gesehen" });
  expect(boxSetText({ ...b, watched: 0, yearTo: 1972 }, de)).toEqual({
    meta: "3 Titel · 1972",
    watched: "noch nicht angefangen",
  });
  expect(boxSetText({ ...b, watched: 3, yearFrom: null, yearTo: null }, en)).toEqual({
    meta: "3 titles",
    watched: "all watched",
  });
});

test("cast cards that fit a row, at least one", () => {
  // Desktop at 1440 with a 48px gutter: 1344px for 120px cards 20px apart.
  expect(castFits(1344, 120, 20)).toBe(9);
  expect(castFits(260, 120, 20)).toBe(2);
  expect(castFits(80, 120, 20)).toBe(1);
});

test("an episode's menu: mark it, and the season up to it from the second episode on", () => {
  expect(episodeMarks(episode(4), de)).toEqual([
    { label: "Als gesehen markieren", mark: { item: "it_e4" }, watched: true },
    { label: "Staffel bis hier als gesehen markieren", mark: { season: 2, upTo: 4 }, watched: true },
  ]);
  // A watched episode offers the way back instead.
  expect(episodeMarks(episode(4), de, true)).toEqual([
    { label: "Als ungesehen markieren", mark: { item: "it_e4" }, watched: false },
  ]);
  expect(episodeMarks(episode(1), de).map((m) => m.mark)).toEqual([{ item: "it_e1" }]);
  expect(episodeMarks(episode(5, { available: false }), de)).toEqual([]);
});

test("cast and crew: crew after the cast with its job, one card per person with the lines joined", () => {
  const cast = [
    { id: "pe_1", name: "Alba Ferri", character: "Giulia", photo: null },
    { id: "pe_2", name: "Jonas Keller", character: null, photo: null },
  ];
  const crew = [
    { id: "pe_3", name: "Lucia Moretti", job: "director" as const, photo: null },
    { id: "pe_3", name: "Lucia Moretti", job: "writer" as const, photo: null },
    { id: "pe_1", name: "Alba Ferri", job: "director" as const, photo: null },
    { id: "pe_2", name: "Jonas Keller", job: "creator" as const, photo: null },
    { id: "pe_1", name: "Alba Ferri", job: "director" as const, photo: null },
  ];
  expect(castAndCrew(cast, crew, de).map((p) => [p.name, p.role])).toEqual([
    ["Alba Ferri", "Giulia · Regie"],
    ["Jonas Keller", "Idee"],
    ["Lucia Moretti", "Regie · Drehbuch"],
  ]);
  expect(castAndCrew([], [], de)).toEqual([]);
});

test("Mehr wie das: one why line per reason", () => {
  expect(relatedWhy({ kind: "cast", name: "Alba Ferri" }, de)).toBe("Auch mit Alba Ferri");
  expect(relatedWhy({ kind: "collection", name: "Nachtzüge" }, de)).toBe("Teil von „Nachtzüge“");
  expect(relatedWhy({ kind: "director", name: "Lucia Moretti" }, de)).toBe("Regie: Lucia Moretti");
  expect(relatedWhy({ kind: "creator", name: "Kari Solberg" }, en)).toBe("Created by Kari Solberg");
  expect(relatedWhy({ kind: "genre", name: "Drama" }, en)).toBe("Also Drama");
});

test("Laden: idle, loading with the mean of the files coming, done when every one is saved", () => {
  const none = { progress: {}, remote: {} };
  const me = { server: "https://a", personId: "pe_1" };
  const own = { server: me.server, personId: me.personId };
  expect(downloadTile({ saved: {}, asked: {} }, "ti_1", none, me)).toEqual({ kind: "idle" });
  // Another title's download does not count.
  expect(downloadTile({ saved: {}, asked: { dl_9: { titleId: "ti_2" } } }, "ti_1", none, me)).toEqual({ kind: "idle" });
  const asked = { dl_1: { titleId: "ti_1", ...own }, dl_2: { titleId: "ti_1", ...own } };
  const ids = ["dl_1", "dl_2"];
  // Just asked: preparing, no percentage yet; then the server's.
  expect(downloadTile({ saved: {}, asked }, "ti_1", none, me)).toEqual({ kind: "preparing", pct: null, ids });
  const remote = {
    dl_1: { state: "preparing" as const, progress: 0.5 },
    dl_2: { state: "queued" as const, progress: null },
  };
  expect(downloadTile({ saved: {}, asked }, "ti_1", { progress: {}, remote }, me)).toEqual({
    kind: "preparing",
    pct: 25,
    ids,
  });
  // One file at 85 %, the other not started: 42 %.
  const half = { progress: { dl_1: 0.85 }, remote };
  expect(downloadTile({ saved: {}, asked }, "ti_1", half, me)).toEqual({ kind: "saving", pct: 42, ids });
  // Paused: shown only once nothing else runs; a failure (server or device) wins.
  const paused = { dl_1: { ...asked.dl_1, paused: true }, dl_2: { ...asked.dl_2, paused: true } };
  expect(downloadTile({ saved: {}, asked: paused }, "ti_1", none, me)).toEqual({ kind: "paused", ids });
  expect(downloadTile({ saved: {}, asked: { ...paused, dl_2: asked.dl_2 } }, "ti_1", none, me).kind).toBe("preparing");
  const failed = { progress: {}, remote: { ...remote, dl_2: { state: "failed" as const, progress: null } } };
  expect(downloadTile({ saved: {}, asked }, "ti_1", failed, me)).toEqual({ kind: "failed", ids });
  const broken = { ...asked, dl_1: { ...asked.dl_1, error: "download.size-mismatch" } };
  expect(downloadTile({ saved: {}, asked: broken }, "ti_1", half, me).kind).toBe("failed");
  const saved = {
    dl_1: { titleId: "ti_1", state: "saved" as const, ...own },
    dl_2: { titleId: "ti_1", state: "downloading" as const, ...own },
  };
  expect(downloadTile({ saved, asked }, "ti_1", none, me)).toEqual({ kind: "preparing", pct: null, ids: ["dl_2"] });
  const both = { ...saved, dl_2: { ...saved.dl_2, state: "saved" as const } };
  expect(downloadTile({ saved: both, asked }, "ti_1", none, me)).toEqual({ kind: "done", ids });
  // Asked records from before they named their owner count for everyone.
  expect(downloadTile({ saved: {}, asked: { dl_1: { titleId: "ti_1" } } }, "ti_1", none, me).kind).toBe("preparing");
});

test("Laden: another profile's or server's download on a shared device stays idle", () => {
  const none = { progress: {}, remote: {} };
  const me = { server: "https://a", personId: "pe_1" };
  const theirs = { server: "https://a", personId: "pe_2" };
  // Saved by someone else: not "Geladen" (its sheet would delete their file), and not stuck loading either.
  const saved = { dl_1: { titleId: "ti_1", state: "saved" as const, ...theirs } };
  const asked = { dl_1: { titleId: "ti_1", ...theirs } };
  expect(downloadTile({ saved, asked }, "ti_1", none, me)).toEqual({ kind: "idle" });
  expect(downloadTile({ saved, asked: {} }, "ti_1", none, me)).toEqual({ kind: "idle" });
  expect(downloadTile({ saved: {}, asked }, "ti_1", none, me)).toEqual({ kind: "idle" });
  // Untagged asked record whose file another person saved.
  expect(downloadTile({ saved, asked: { dl_1: { titleId: "ti_1" } } }, "ti_1", none, me)).toEqual({ kind: "idle" });
  // The same person on another server.
  const elsewhere = { dl_1: { titleId: "ti_1", state: "saved" as const, server: "https://b", personId: "pe_1" } };
  expect(downloadTile({ saved: elsewhere, asked: {} }, "ti_1", none, me)).toEqual({ kind: "idle" });
});

test("endet um: now plus what is left, in the language's way of writing the time", () => {
  const now = Date.UTC(2026, 10, 27, 21, 47);
  // 2 h 7 min from 21:47 UTC; the test runs in UTC-less terms, so compare against the same conversion.
  const at = (l: string) => new Date(now + 127 * 60_000).toLocaleTimeString(l, { hour: "numeric", minute: "2-digit" });
  expect(endsLine(127 * 60_000, now, "de", de)).toBe(`endet um ${at("de")}`);
  expect(endsLine(127 * 60_000, now, "en", en)).toBe(`ends at ${at("en")}`);
  expect(endsLine(127 * 60_000, now, "en", en)).toMatch(/[AP]M/);
  // The player's way (V13): no leading zero on the hour, "3:04 PM", never "03:04 PM".
  const morning = new Date(2026, 10, 27, 1, 0).getTime();
  expect(endsLine(124 * 60_000, morning, "en", en)).toMatch(/^ends at 3:04\sAM$/);
  expect(endsLine(null, now, "de", de)).toBeNull();
  expect(endsLine(0, now, "de", de)).toBeNull();
});

test("the original title shows only when it differs from the name", () => {
  expect(originalNameOf({ name: "Der Pate", originalName: "The Godfather" })).toBe("The Godfather");
  expect(originalNameOf({ name: "Matrix", originalName: "Matrix " })).toBeNull();
  expect(originalNameOf({ name: "Matrix", originalName: null })).toBeNull();
});

test("an empty season says why: announced, or known but not here; specials and unknown seasons say nothing", () => {
  const now = Date.parse("2026-11-27T10:00:00Z");
  const s = (o: object) => ({ number: 3, airDate: null, totalEpisodes: 8, ...o });
  expect(seasonEmptyNote(s({ airDate: "2027-08-06" }), now, "de", de)).toEqual({
    title: "Staffel 3 ist angekündigt, aber noch nicht erschienen",
    body: expect.stringContaining("8 Folgen erwartet · ab 6. August 2027"),
  });
  expect(seasonEmptyNote(s({ airDate: "2024-01-01" }), now, "de", de)?.title).toBe(
    "Staffel 3 ist nicht in der Mediathek",
  );
  expect(seasonEmptyNote(s({ totalEpisodes: null }), now, "de", de)).toBeNull();
  expect(seasonEmptyNote(s({ number: 0 }), now, "de", de)).toBeNull();
});

test("season tabs: empty specials and unknown empty seasons go, announced or missing ones and the shown one stay (V16)", () => {
  const now = Date.UTC(2026, 11, 1);
  const s = (number: number, episodes: number, totalEpisodes: number | null, airDate: string | null = null) => ({
    number,
    episodes,
    totalEpisodes,
    airDate,
  });
  const all = [s(0, 0, null), s(1, 8, 8), s(2, 0, 8, "2019-01-13"), s(3, 0, 6, "2027-03-01"), s(5, 0, null)];
  expect(shownSeasons(all, 1, now, "en", en).map((x) => x.number)).toEqual([1, 2, 3]);
  expect(shownSeasons(all, 5, now, "en", en).map((x) => x.number)).toEqual([1, 2, 3, 5]);
});

test("season tabs say generic names in the UI's language, own names as they are (V28)", () => {
  expect(seasonLabel({ number: 5, name: "Season 5" }, de)).toBe("Staffel 5");
  expect(seasonLabel({ number: 2, name: "2" }, de)).toBe("Staffel 2");
  expect(seasonLabel({ number: 1, name: "" }, en)).toBe("Season 1");
  expect(seasonLabel({ number: 0, name: "Specials" }, de)).toBe(de("seasonSpecials"));
  expect(seasonLabel({ number: 3, name: "Night Country" }, de)).toBe("Night Country");
  // A name with another number is the show's own ("Season 1" for season 0 of a reboot stays).
  expect(seasonLabel({ number: 4, name: "Season 1" }, en)).toBe("Season 1");
});

test("a numeric age rating reads as a minimum age; a named rating stays", () => {
  expect(ageLabel("12", de)).toBe("ab 12");
  expect(ageLabel("12", en)).toBe("12+");
  expect(ageLabel("PG-13", de)).toBe("PG-13");
});

test("a watchlist change lands in every cached screen of the title, so its label never flips back", () => {
  const qc = new QueryClient();
  const scope = ["srv", "pe", "pr"];
  const screen = (on: boolean) => ({ title: { id: "ti_a" }, onList: on }) as unknown as Schemas["TitleScreen"];
  qc.setQueryData([...scope, "screen", "title", "ti_a", -1], screen(false));
  qc.setQueryData([...scope, "screen", "title", "ti_a", 2], screen(false));
  qc.setQueryData([...scope, "screen", "title", "ti_b", -1], screen(false));
  setOnList(qc, scope, "ti_a", true);
  const on = (ti: string, n: number) =>
    qc.getQueryData<Schemas["TitleScreen"]>([...scope, "screen", "title", ti, n])?.onList;
  expect([on("ti_a", -1), on("ti_a", 2), on("ti_b", -1)]).toEqual([true, true, false]);
  // A screen not read yet stays unread (the first read brings the state).
  setOnList(qc, scope, "ti_c", true);
  expect(qc.getQueryData([...scope, "screen", "title", "ti_c", -1])).toBeUndefined();
});

test("marking watched lands at once: the film's state, episode rows, season counts and the finished next-up", () => {
  const movie = markedScreen(screen({ copies: [copy("cp_a", "de")], playState: null }), null, true);
  expect(movie.playState).toMatchObject({ itemId: "it_m", watched: true, positionMs: 0 });
  expect(markedScreen(movie, null, false).playState?.watched).toBe(false);

  const eps = [episode(1), episode(2), episode(3)];
  const series = screen({
    kind: "series",
    season: {
      number: 2,
      items: eps,
      total: 3,
      played: [{ itemId: "it_e1", durationMs: 1, positionMs: 0, watched: true }],
    },
    seasons: [{ number: 1, episodes: 5, watched: 0 } as never, { number: 2, episodes: 3, watched: 1 } as never],
    nextUp: { item: eps[1], positionMs: 600_000 } as never,
  });
  const watched = (s: Screen) =>
    s.season?.played
      .filter((p) => p.watched)
      .map((p) => p.itemId)
      .sort();
  const upTo = markedScreen(series, { season: 2, upTo: 2 }, true);
  expect(watched(upTo)).toEqual(["it_e1", "it_e2"]);
  expect(upTo.seasons.map((x) => x.watched)).toEqual([0, 2]);
  expect(upTo.nextUp).toBeNull(); // the next-up episode is now watched: the server names the next one
  const one = markedScreen(series, { item: "it_e3" }, true);
  expect(watched(one)).toEqual(["it_e1", "it_e3"]);
  expect(one.nextUp?.item.id).toBe("it_e2");
  const undone = markedScreen(series, { item: "it_e1" }, false);
  expect(watched(undone)).toEqual([]);
  expect(undone.seasons[1]?.watched).toBe(0);
  // A Continue card's episode of another season leaves the cached season 2 as it is; its next-up goes.
  const other = markedScreen(
    { ...series, nextUp: { item: episode(9, { season: 3 }), positionMs: 1 } as never },
    { item: "it_e9" },
    true,
  );
  expect(watched(other)).toEqual(["it_e1"]);
  expect(other.seasons.map((x) => x.watched)).toEqual([0, 1]);
  expect(other.nextUp).toBeNull();
  const all = markedScreen(series, null, true);
  expect(watched(all)).toEqual(["it_e1", "it_e2", "it_e3"]);
  expect(all.seasons.map((x) => x.watched)).toEqual([5, 3]);

  const home = { continue: [{ item: eps[1] }, { item: { id: "it_x", titleId: "ti_b" } }] } as never;
  expect(markedHome(home, "ti_a", "it_e2").continue.map((c) => c.item.id)).toEqual(["it_x"]);
  expect(markedHome(home, "ti_a").continue.map((c) => c.item.id)).toEqual(["it_x"]);
});

test("markWatched changes the cache before the server answers and puts it back when refused", async () => {
  const qc = new QueryClient();
  const scope = ["srv", "pe", "pr"];
  const key = [...scope, "screen", "title", "ti_a", -1];
  const film = screen({ copies: [copy("cp_a", "de")], playState: null });
  qc.setQueryData(key, film);
  const state = () => qc.getQueryData<Screen>(key)?.playState?.watched;
  let seen: boolean | undefined;
  await markWatched(qc, scope, { ti: "ti_a", to: null, watched: true }, async () => {
    seen = state();
  });
  expect(seen).toBe(true);
  qc.setQueryData(key, film);
  const refused = markWatched(qc, scope, { ti: "ti_a", to: null, watched: true }, async () => {
    seen = state();
    throw new Error("forbidden");
  });
  await expect(refused).rejects.toThrow("forbidden");
  expect(seen).toBe(true);
  expect(qc.getQueryData(key)).toEqual(film);
});
