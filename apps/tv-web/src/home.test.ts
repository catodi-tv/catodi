import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homeEmpty } from "@catodi/client/home";
import { translator } from "@catodi/i18n";
import type { S } from "./api.ts";
import {
  arrivalsText,
  boxLines,
  boxStage,
  complete,
  continueRow,
  dayGroups,
  genreDetail,
  genreStage,
  homePicks,
  landingStage,
  nextInBox,
  progressPct,
  type Stage,
  timeLeft,
  titleStage,
  tvSections,
  upStage,
  withTitle,
} from "./home.ts";

const t = translator("en");

const img = (n: string): NonNullable<S["Image"]> => ({ url: `/s/x/img/${n}`, w: 1920, h: 1080 });
const card = (id: string, over: Partial<S["Card"]> = {}): S["Card"] => ({
  id,
  kind: "movie",
  name: `Title ${id}`,
  year: 2021,
  poster: null,
  langs: ["de", "it"],
  moreLangs: 1,
  availability: "available",
  imdbRating: null,
  ...over,
});
const heroes: S["Hero"][] = [
  { ...card("ti_1"), backdrop: img("b1"), logo: null, overview: "A night train.", reason: "new", resume: null },
];
const up = (over: Partial<S["NextUp"]> = {}, item: Partial<S["NextUp"]["item"]> = {}): S["NextUp"] => ({
  item: {
    id: "it_1",
    kind: "episode",
    titleId: "ti_1",
    season: 2,
    number: 4,
    name: "The Lighthouse",
    overview: null,
    airDate: null,
    runtimeMs: null,
    still: null,
    langs: [],
    joinedTo: null,
    available: true,
    ...item,
  },
  titleName: "Northern Fields",
  poster: null,
  reason: "resume",
  positionMs: 20 * 60000,
  durationMs: 58 * 60000,
  at: "2026-11-25T10:00:00Z",
  ...over,
});

test("a focused hero title shows its backdrop and overview; any other card its text on plain ink", () => {
  expect(titleStage(t, card("ti_1"), heroes)).toEqual({
    image: img("b1"),
    over: "New",
    name: "Title ti_1",
    facts: "2021",
    overview: "A night train.",
  });
  // The server always names a title (profile language, original title, file name; W7b.1).
  const other = titleStage(t, card("ti_9", { year: null, name: "Il treno" }), heroes);
  expect(other.image).toBeNull(); // never another title's art behind this name
  expect(other.name).toBe("Il treno");
  expect(other.facts).toBe("");
  expect(other.load).toBe("/api/v1/screens/title/ti_9"); // its title screen fills the backdrop once focus rests
});

test("a card's own title screen fills the stage's backdrop and overview (C1 tour #5), never another's", () => {
  const ts = (backdrop: S["Image"] | null, overview: string | null) =>
    ({ title: { backdrop, overview } }) as unknown as S["TitleScreen"];
  const other = titleStage(t, card("ti_9", { name: "Il treno" }), heroes);
  expect(withTitle(other, ts(img("b9"), "Nine."))).toEqual({
    image: img("b9"),
    over: "",
    name: "Il treno",
    facts: "2021",
    overview: "Nine.",
  });
  expect(withTitle(other, ts(null, null))).toMatchObject({ image: null, overview: null });
  // A continue card keeps its own art and the episode's overview.
  const ep = upStage(t, cc(up({}, { overview: "Ep." }), img("still")), []);
  expect(ep.load).toBeUndefined();
  const poster = upStage(t, cc(up({}, { titleId: "ti_p" }), img("poster"), true), []);
  expect(poster.load).toBe("/api/v1/screens/title/ti_p");
  expect(withTitle(poster, ts(img("bp"), "P."))).toMatchObject({ image: img("bp"), overview: "P." });
});

const cc = (n: S["NextUp"], art: S["Image"] | null, nobd = false): S["ContinueCard"] => ({ ...n, art, nobd });

test("a continue card: episode overline, its 16:9 art on stage (never a poster), time left", () => {
  const s = upStage(t, cc(up(), img("b1")), heroes);
  expect(s.over).toBe("S2 · E4 · The Lighthouse");
  expect(upStage(t, cc(up({}, { name: "4" }), null), heroes).over).toBe("S2 · E4"); // the file gave only the number
  expect(s.image).toEqual(img("b1"));
  expect(s.facts).toBe("38 min left");
  expect(s.overview).toBe("A night train."); // the hero's, when the episode has none
  expect(upStage(t, cc(up(), img("poster"), true), heroes).image).toBeNull();
  expect(
    upStage(t, cc(up({}, { kind: "movie", season: null, number: null, titleId: "ti_x" }), null, true), heroes),
  ).toMatchObject({ over: "", image: null });
});

test("Continue watching as the server sends it; a continue hero leads the row (the TV stage has no buttons)", () => {
  const a = cc(up({}, { id: "it_a", titleId: "ti_a" }), img("a"));
  const b = cc(up({}, { id: "it_b", titleId: "ti_b" }), null, true);
  const screen = (hero: S["Hero"][]) => ({ hero, continue: [a, b] }) as unknown as S["HomeScreen"];
  expect(continueRow(screen(heroes))).toEqual([a, b]);
  const resume = up({}, { id: "it_r", titleId: "ti_r" });
  const fallback = { ...heroes[0], id: "ti_r", reason: "continue", resume } as S["Hero"];
  expect(continueRow(screen([fallback])).map((c) => [c.item.id, c.nobd])).toEqual([
    ["it_r", false],
    ["it_a", false],
    ["it_b", true],
  ]);
  expect(continueRow(screen([fallback]))[0]?.art).toEqual(img("b1"));
  // The art a continue card gets from the server: the episode's still before the backdrop, else the poster inside.
  const still = { ...fallback, resume: up({}, { id: "it_r", titleId: "ti_r", still: img("st") }) } as S["Hero"];
  expect(continueRow(screen([still]))[0]).toMatchObject({ art: img("st"), nobd: false });
  const bare = { ...fallback, backdrop: null, resume: up({ poster: img("po") }, { id: "it_r", titleId: "ti_r" }) };
  expect(continueRow(screen([bare as S["Hero"]]))[0]).toMatchObject({ art: img("po"), nobd: true });
  // A server that sends the entry as a continue card wins (its art), even over a still.
  const framed = { ...still, resume: cc(up({}, { id: "it_r", titleId: "ti_r", still: img("st") }), img("frame")) };
  expect(continueRow(screen([framed as S["Hero"]]))[0]).toMatchObject({ art: img("frame"), nobd: false });
  const poster = { ...bare, resume: cc(up({ poster: img("po") }, { id: "it_r", titleId: "ti_r" }), img("po"), true) };
  expect(continueRow(screen([poster as S["Hero"]]))[0]).toMatchObject({ art: img("po"), nobd: true });
  // Slot 1 beside the day's picks (the server's row no longer has it): it leads the row, and Home lands on it.
  const lead = [fallback, ...heroes];
  const only = { hero: lead, continue: [], recent: [] } as unknown as S["HomeScreen"];
  expect(continueRow(only).map((c) => c.item.id)).toEqual(["it_r"]);
  expect(landingStage(t, only)).toEqual(upStage(t, continueRow(only)[0] as S["ContinueCard"], lead));
});

test("the first frame's stage is the card focus lands on, never a hero it replaces a frame later", () => {
  const a = cc(up({}, { id: "it_a", titleId: "ti_a", kind: "movie", season: null, number: null }), img("a"));
  const recent = [{ ...card("ti_r"), addedAt: "2026-11-25T10:00:00Z" }];
  const home = (cont: S["ContinueCard"][], rec = recent) =>
    ({ hero: heroes, continue: cont, recent: rec }) as unknown as S["HomeScreen"];
  expect(landingStage(t, home([a]))).toEqual(upStage(t, a, heroes));
  // Nothing to continue: the first of the day's picks (their own row, ahead of recent), else recently added.
  expect(landingStage(t, home([]))).toEqual(titleStage(t, heroes[0] as S["Card"], heroes));
  const noPicks = { hero: [], continue: [], recent } as unknown as S["HomeScreen"];
  expect(landingStage(t, noPicks)).toEqual(titleStage(t, recent[0] as S["Card"], []));
  expect(landingStage(t, { hero: [], continue: [], recent: [] } as unknown as S["HomeScreen"])).toBeUndefined();
});

test("nothing to continue: the landing card's stage is complete in the first frame (Home's landing), no fetch", () => {
  const recent = [
    { ...card("ti_r"), addedAt: "2026-11-25T10:00:00Z" },
    { ...card("ti_s"), addedAt: "2026-11-25T09:00:00Z" },
  ];
  const landing = { id: "ti_r", backdrop: img("r"), overview: "What happens." };
  const home = { hero: [], continue: [], recent, landing } as unknown as S["HomeScreen"];
  const first = landingStage(t, home);
  expect(first).toMatchObject({ image: img("r"), overview: "What happens.", name: card("ti_r").name });
  expect(first?.load).toBeUndefined();
  // Focus landing a frame later draws the same stage (titleStage on the card with Home's landing).
  expect(titleStage(t, recent[0] as S["Card"], heroes, landing)).toEqual(first as Stage);
  // Another card still asks its title screen once focus rests; a landing without a backdrop asks nothing more.
  expect(titleStage(t, recent[1] as S["Card"], heroes, landing).load).toBe("/api/v1/screens/title/ti_s");
  expect(titleStage(t, recent[0] as S["Card"], heroes, { ...landing, backdrop: null }).load).toBeUndefined();
});

test("time left and progress", () => {
  expect(timeLeft(t, up({ positionMs: 60000 }))).toBe("just started");
  expect(timeLeft(t, up({ positionMs: 10 * 60000, durationMs: 85 * 60000 }))).toBe("1 h 15 min left");
  expect(timeLeft(t, up({ reason: "next", positionMs: null }))).toBe("");
  expect(timeLeft(t, up({ positionMs: 10 * 60000, durationMs: 130 * 60000 }))).toBe("120 min left");
  expect(progressPct(up())).toBe(34);
  expect(progressPct(up({ reason: "next" }))).toBe(0);
  expect(progressPct(up({ positionMs: 99 * 60000 }))).toBe(100);
});

test("TV Home has no carousel timer (D20): the 60 s poll, and the one-shot that mounts the rest of the rows", () => {
  const src = readFileSync(join(import.meta.dir, "home.tsx"), "utf8");
  // W7.6: after the first frame (rAF, then a task) the rows past FIRST_ROWS mount once; it never repeats.
  // W8b.3: one more one-shot, the rest before a focused card's title screen fills the stage (STAGE_REST_MS).
  // The 60 s poll is useScreen's setInterval (library.tsx), Home passes POLL_MS.
  expect(src).toContain("POLL_MS = 60_000");
  expect(src.match(/setInterval|setTimeout|requestAnimationFrame/g) || []).toEqual([
    "requestAnimationFrame",
    "setTimeout",
    "setTimeout",
  ]);
  expect(src).toContain("setFull(true)");
});

test("the sections' words: day marks, arrivals, box sets, genre kinds and a plain stage", () => {
  const now = new Date(2026, 10, 25, 15, 0).getTime();
  const at = (d: number) => ({ ...card(`ti_${d}`), addedAt: new Date(2026, 10, d, 8).toISOString() });
  expect(dayGroups([at(25), at(23), at(19), at(18), at(2)], now).map((g) => [g.key, g.cards.length])).toEqual([
    ["homeToday", 1],
    ["homeThisWeek", 2],
    ["homeEarlier", 2],
  ]);
  expect(arrivalsText(t, ["A"])).toBe("A is in the library now.");
  expect(arrivalsText(t, ["A", "B", "C"])).toBe("A, B and C are in the library now.");
  expect(arrivalsText(t, ["A", "B", "C", "D"])).toBe("A, B and 2 more are in the library now.");
  const b = { id: "co_1", name: "N", titles: 4, watched: 2, yearFrom: 2016, yearTo: 2024, posters: [] };
  expect(boxLines(t, b)).toEqual({ meta: "4 titles · 2016–2024", watched: "2 of 4 watched" });
  expect(boxLines(t, { ...b, watched: 4 }).watched).toBe("all watched");
});

test("TV Home says it is empty only with nothing at all to show", () => {
  const none = {
    hero: [],
    continue: [],
    arrivals: [],
    recent: [],
    tonight: null,
    top: [],
    genrePanels: [],
    collections: [],
  };
  expect(homeEmpty(none as unknown as S["HomeScreen"])).toBe(true);
  expect(homeEmpty({ ...none, hero: heroes } as unknown as S["HomeScreen"])).toBe(false);
});

test("a genre tile's stage: its colour, its name, counts, then its three newest posters and names (TvHomeGenre)", () => {
  const g = { id: "18", name: "Drama", titles: 645, unwatched: 112, poster: img("p1") };
  const st = genreStage(t, g, "de");
  expect(st).toMatchObject({
    kind: "genre",
    image: null, // the wash, never another title's backdrop
    over: "Genre",
    name: "Drama",
    facts: "645 titles, 112 unwatched",
    cover: "cover-plum",
    posters: [], // all three arrive together with the page, never one first
    load: "/api/v1/screens/browse?kind=movie&genre=18&lang=de",
  });
  const page = {
    items: [
      card("ti_a", { name: "A", poster: img("a") }),
      card("ti_b", { name: "B" }),
      card("ti_c", { name: "C", poster: img("c") }),
      card("ti_d", { poster: img("d") }),
    ],
  } as unknown as S["BrowseScreen"];
  const full = complete(t, st, page);
  expect(full.posters).toEqual([img("a"), img("c"), img("d")]);
  expect(full.more).toBe("Recently added: A, B, C");
  expect(full.load).toBeUndefined();
  // The first poster is the podium's middle one (home.css); the stage never shows one poster and then more.
  expect(full.posters?.[0]).toEqual(img("a"));
  expect(genreStage(t, { id: "18", name: "Drama", titles: 1, unwatched: 1, cards: [] }).posters).toEqual([]);
  // An empty page shows no posters and says nothing more.
  expect(complete(t, st, { items: [] })).toMatchObject({ posters: [], more: undefined });
  // A panel has no poster; a series-only genre browses series.
  expect(genreStage(t, { id: "10765", name: "Sci-Fi", titles: 3, unwatched: 0, cards: [] }).load).toBe(
    "/api/v1/screens/browse?kind=series&genre=10765",
  );
});

test("a box set's stage: fanned posters, watched, and the title after the watched ones (TvHomeBox)", () => {
  const b = {
    id: "co_1",
    name: "Nachtzüge",
    titles: 3,
    watched: 1,
    yearFrom: 2017,
    yearTo: 2021,
    posters: [img("1"), img("2")],
  };
  const st = boxStage(t, b);
  expect(st).toMatchObject({
    kind: "box",
    over: "Collection",
    name: "Nachtzüge",
    facts: "3 titles · 2017–2021 · 1 of 3 watched",
    posters: [img("1"), img("2")],
    next: null,
    load: "/api/v1/collections/co_1",
  });
  const cards = [card("ti_1"), card("ti_2"), card("ti_3")];
  expect(complete(t, st, { cards }).next).toEqual(cards[1] as S["Card"]);
  expect(nextInBox(cards, 0)).toEqual(cards[0] as S["Card"]);
  expect(nextInBox(cards, 3)).toBeNull();
  // All watched: nothing to load, no next title.
  expect(boxStage(t, { ...b, watched: 3 })).toMatchObject({
    load: undefined,
    next: null,
    facts: "3 titles · 2017–2021 · all watched",
  });
});

test("a genre says its unwatched count only when some were watched (T18)", () => {
  expect(genreDetail(t, { titles: 791, unwatched: 791 })).toBe("791 titles");
  expect(genreDetail(t, { titles: 645, unwatched: 112 })).toBe("645 titles, 112 unwatched");
});

test("source guard: the fanned stage and cards use the .podium class; no CSS orders a fan outside it", () => {
  const src = (f: string) => readFileSync(join(import.meta.dir, f), "utf8");
  // Stage and card get the same posters in the same order; the order lives only in the shared .podium class.
  const b = {
    id: "co_1",
    name: "B",
    titles: 3,
    watched: 0,
    yearFrom: 1,
    yearTo: 2,
    posters: [img("1"), null, img("3")],
  };
  expect(boxStage(t, b).posters).toEqual([img("1"), img("3")]);
  expect(src("home.tsx")).toContain('class="fanned podium"');
  expect(src("home.tsx")).toContain('class="fan podium"');
  expect(src("browse.tsx")).toContain('class="fan podium"');
  expect(src("titleview.tsx")).toContain('class="fan podium"');
  for (const f of ["home.css", "library.css", "style.css"])
    expect(src(f).replace(/\.podium img:nth-child/g, "")).not.toMatch(/(fan|fanned) img:nth-child/);
});

test("TV Home's sections follow the profile's rows; the picks sit ahead of recently added", () => {
  expect(tvSections({ rows: ["arrivals", "recent", "because", "genres", "collections"] })).toEqual([
    "continue",
    "arrivals",
    "picks",
    "recent",
    "because",
    "genres",
    "collections",
    "discover",
  ]);
  expect(tvSections({ rows: ["collections", "trending", "recent"] })).toEqual([
    "continue",
    "collections",
    "trending",
    "picks",
    "recent",
    "discover",
  ]);
  // Recently added switched off: the picks follow Continue watching.
  expect(tvSections({ rows: ["genres"] })).toEqual(["continue", "picks", "genres", "discover"]);
  const cont = { ...heroes[0], reason: "continue" } as S["Hero"];
  expect(homePicks({ hero: [cont, ...heroes] } as unknown as S["HomeScreen"])).toEqual(heroes);
});

test("a genre panel's stage reads the kind it opens (a panel of series: Series), a tile its genre's kind", () => {
  const panel = { id: "18", name: "Drama", titles: 9, unwatched: 3, cards: [card("ti_s", { kind: "series" })] };
  expect(genreStage(t, panel).load).toBe("/api/v1/screens/browse?kind=series&genre=18");
  expect(genreStage(t, { id: "18", name: "Drama", titles: 9, unwatched: 3, poster: null }).load).toBe(
    "/api/v1/screens/browse?kind=movie&genre=18",
  );
});
