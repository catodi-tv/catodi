import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { strings } from "@catodi/i18n";
import {
  arrivalsText,
  boxLines,
  chunk,
  dayGroups,
  genreHref,
  gridCard,
  heroKicker,
  heroPlay,
  homeEmpty,
  KICKER,
  type NextUp,
  nextUpMeta,
  progressOf,
} from "./home.ts";

const t = (key: keyof typeof strings.en, vars: Record<string, string | number> = {}) =>
  strings.en[key].replace(/{{(\w+)}}/g, (_, k) => String(vars[k]));

test("the hero has no timer: Home never schedules anything (D20)", () => {
  for (const file of ["../app/index.tsx", "home-ui.tsx"]) {
    const src = readFileSync(join(import.meta.dir, file), "utf8");
    for (const timer of ["setInterval", "setTimeout", "requestAnimationFrame", "Animated.loop", "autoplay"])
      expect(src.includes(timer), `${file}: ${timer}`).toBe(false);
  }
});

const item = (over: Partial<NextUp["item"]> = {}): NextUp["item"] => ({
  id: "it_1",
  kind: "movie",
  titleId: "ti_1",
  season: null,
  number: null,
  name: "Il treno di notte",
  overview: null,
  airDate: null,
  runtimeMs: null,
  still: null,
  langs: [],
  joinedTo: null,
  available: true,
  ...over,
});
const up = (over: Partial<NextUp> = {}): NextUp => ({
  item: item(),
  titleName: "Il treno di notte",
  poster: null,
  reason: "resume",
  positionMs: 74 * 60_000,
  durationMs: 112 * 60_000,
  at: "2026-11-25T10:00:00Z",
  ...over,
});

test("continue watching: time left, hours, just started, episodes and next episodes", () => {
  expect(nextUpMeta(up(), t)).toBe("38 min left");
  expect(nextUpMeta(up({ positionMs: 10 * 60_000, durationMs: 72 * 60_000 + 10 * 60_000 }), t)).toBe("1 h 12 min left");
  expect(nextUpMeta(up({ positionMs: 60_000 }), t)).toBe("just started");
  expect(nextUpMeta(up({ positionMs: 52 * 60_000 }), t)).toBe("60 min left"); // never "1 h 0 min"
  expect(nextUpMeta(up({ positionMs: 112 * 60_000 - 1000 }), t)).toBe("1 min left");
  const ep = item({ kind: "episode", season: 2, number: 4, name: "The Lighthouse" });
  expect(nextUpMeta(up({ item: ep, positionMs: 20 * 60_000, durationMs: 50 * 60_000 }), t)).toBe(
    "S2 · E4 · The Lighthouse · 30 min left",
  );
  expect(nextUpMeta(up({ item: ep, reason: "next", positionMs: null }), t)).toBe("S2 · E4 · The Lighthouse");
  expect(nextUpMeta(up({ durationMs: null }), t)).toBe("");
});

test("progress only for started items, capped at 1", () => {
  expect(progressOf(up())).toBeCloseTo(74 / 112);
  expect(progressOf(up({ reason: "next" }))).toBeNull();
  expect(progressOf(up({ durationMs: null }))).toBeNull();
  expect(progressOf(up({ positionMs: 200 * 60_000 }))).toBe(1);
});

test("browse grid: 3 columns on a phone, 7 at 1440, never fewer than 3, flush edges", () => {
  expect(gridCard(390 - 32, 100, 12)).toEqual({ cols: 3, card: 111.3 });
  expect(gridCard(1440 - 96, 160, 20).cols).toBe(7);
  expect(gridCard(200, 160, 20).cols).toBe(3);
  const { cols, card } = gridCard(1000, 160, 20);
  expect(cols * card + (cols - 1) * 20).toBeLessThanOrEqual(1000);
});

test("browse grid rows (native Browse's virtualised list): runs of the column count, the last one shorter", () => {
  expect(chunk([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
  expect(chunk([1, 2, 3], 3)).toEqual([[1, 2, 3]]);
  expect(chunk([], 3)).toEqual([]);
});

const added = (id: string, addedAt: string) => ({
  id,
  kind: "movie" as const,
  name: id,
  year: 2021,
  poster: null,
  langs: [],
  moreLangs: 0,
  availability: "available" as const,
  imdbRating: null,
  addedAt,
});

test("recently added splits into today, this week and earlier, in the device's time zone", () => {
  const now = new Date(2026, 10, 25, 15, 0).getTime();
  const at = (d: number, h: number) => new Date(2026, 10, d, h).toISOString();
  const groups = dayGroups(
    [
      added("a", at(25, 9)),
      added("b", at(25, 0)),
      added("c", at(24, 23)),
      added("d", at(19, 1)),
      added("e", at(18, 23)),
    ],
    now,
  );
  expect(groups.map((g) => [g.key, g.cards.map((c) => c.id)])).toEqual([
    ["homeToday", ["a", "b"]],
    ["homeThisWeek", ["c", "d"]],
    ["homeEarlier", ["e"]],
  ]);
  expect(dayGroups([], now)).toEqual([]);
  expect(dayGroups([added("x", at(1, 1))], now).map((g) => g.key)).toEqual(["homeEarlier"]);
});

test("a genre tile opens Browse of its kind, filtered by the genre", () => {
  expect(genreHref("18")).toBe("/browse/movie?genre=18");
  expect(genreHref("10765")).toBe("/browse/series?genre=10765");
});

test("arrivals name up to three titles, then how many more", () => {
  expect(arrivalsText(["Die Glut"], t)).toBe("Die Glut is in the library now.");
  expect(arrivalsText(["A", "B"], t)).toBe("A and B are in the library now.");
  expect(arrivalsText(["A", "B", "C"], t)).toBe("A, B and C are in the library now.");
  expect(arrivalsText(["A", "B", "C", "D", "E"], t)).toBe("A, B and 3 more are in the library now.");
});

test("a box set says its count, years and how much was watched", () => {
  const b = { id: "co_1", name: "N", titles: 3, watched: 1, yearFrom: 2017, yearTo: 2021, posters: [] };
  expect(boxLines(b, t)).toEqual({ meta: "3 titles · 2017–2021", watched: "1 of 3 watched" });
  expect(boxLines({ ...b, watched: 0, yearTo: 2017 }, t)).toEqual({
    meta: "3 titles · 2017",
    watched: "not started yet",
  });
  expect(boxLines({ ...b, watched: 3, yearFrom: null, yearTo: null }, t)).toEqual({
    meta: "3 titles",
    watched: "all watched",
  });
});

test("the kicker says why the hero is picked, never a row's name", () => {
  expect(t(KICKER.rated)).toBe("Well rated · not seen yet");
  expect(t(KICKER.new)).toBe("New");
  expect(t(KICKER.unwatched)).toBe("Not seen yet");
  expect(t(KICKER.continue)).toBe("Continue watching");
  expect(Object.values(KICKER)).not.toContain("rowRecent");
});

test("the hero's main button: play a film, S1 · E1 of a series, resume or the next episode of a continue pick", () => {
  expect(heroPlay({ kind: "movie", resume: null }, t)).toEqual({ label: "Play", item: null, startMs: 0 });
  expect(heroPlay({ kind: "series", resume: null }, t)).toEqual({ label: "Play S1 · E1", item: null, startMs: 0 });
  expect(heroPlay({ kind: "movie", resume: up() }, t)).toEqual({
    label: "Resume from 1:14:00",
    item: "it_1",
    startMs: 74 * 60_000,
  });
  const ep = item({ id: "it_9", kind: "episode", season: 2, number: 5 });
  expect(heroPlay({ kind: "series", resume: up({ item: ep, reason: "next", positionMs: null }) }, t)).toEqual({
    label: "Play S2 · E5",
    item: "it_9",
    startMs: 0,
  });
  // a resume entry at 0 (opened, never played) starts over rather than saying "Resume from 0:00"
  expect(heroPlay({ kind: "movie", resume: up({ positionMs: 0 }) }, t).label).toBe("Play");
});

test("Home is empty only with nothing at all: a small library can leave recently added empty", () => {
  const none = {
    hero: [],
    continue: [],
    arrivals: [],
    recent: [],
    tonight: null,
    top: [],
    genrePanels: [],
    collections: [],
  } as unknown as Parameters<typeof homeEmpty>[0];
  expect(homeEmpty(none)).toBe(true);
  expect(homeEmpty({ ...none, continue: [up() as never] })).toBe(false);
  expect(homeEmpty({ ...none, top: [added("a", "2026-11-25T00:00:00Z")] })).toBe(false);
});

test("panelHref opens the kind the panel's cards are", async () => {
  const { panelHref } = await import("./home.ts");
  expect(panelHref({ id: "18", cards: [{ kind: "series" }, { kind: "series" }] })).toBe("/browse/series?genre=18");
  expect(panelHref({ id: "18", cards: [{ kind: "movie" }, { kind: "series" }] })).toBe("/browse/movie?genre=18");
});

test("the hero's kicker says why, and for a title to resume how much is left", () => {
  expect(heroKicker({ reason: "new", resume: null }, t)).toBe(t("homePickNew"));
  const film = { kind: "movie", season: null, number: null } as unknown as NextUp["item"];
  const resume = { reason: "resume", positionMs: 20 * 60_000, durationMs: 90 * 60_000, item: film } as NextUp;
  expect(heroKicker({ reason: "continue", resume }, t)).toBe("Continue watching · 1 h 10 min left");
  // An episode to resume names itself (its button says only "Resume from …").
  const episode = { kind: "episode", season: 2, number: 5 } as unknown as NextUp["item"];
  expect(heroKicker({ reason: "continue", resume: { ...resume, item: episode } }, t)).toBe(
    `Continue watching · ${t("episodeCode", { s: 2, e: 5 })} · 1 h 10 min left`,
  );
  expect(heroKicker({ reason: "continue", resume: { ...resume, positionMs: 30_000 } }, t)).toBe(
    `Continue watching · ${t("justStarted")}`,
  );
  // A next episode has no time left to say.
  expect(heroKicker({ reason: "continue", resume: { ...resume, reason: "next" } as NextUp }, t)).toBe(
    "Continue watching",
  );
  // A next episode's button names it ("S2 · E5 …"): the kicker does not repeat it.
  expect(
    heroKicker({ reason: "continue", resume: { ...resume, item: episode, reason: "next", positionMs: null } }, t),
  ).toBe("Continue watching");
});
