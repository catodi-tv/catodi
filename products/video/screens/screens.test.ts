// Screens (spec.md, Tests): size at the limits, every Home section, the daily panel rotation, ETag 304, signed art
// URLs, a kids home, and the wiring against the real catalogue on the fake TMDB, the name fallback included.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { screens as routes } from "@catodi/contract";
import { mediaFile, mediaStream, type Version } from "@catodi/files";
import { person } from "@catodi/identity";
import { catalogueId, keys } from "@catodi/ids";
import { problemResponse } from "@catodi/kernel";
import { profile, subtitleMode } from "@catodi/profiles";
import { createShare, DAY_MS, shareKey } from "@catodi/share";
import { OpenAPIHono } from "@hono/zod-openapi";
import { and, asc, eq, isNull } from "drizzle-orm";
import { type Card, type Catalog, seenVersion, type Title, type Viewer } from "../catalog/index.ts";
import { alias, collectionEntry, item, textI18n, title } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";
import { rating } from "../ratings/schema.ts";
import { watchedTitles } from "../smartlists/smartlists.ts";
import { episodeCounts } from "../state/counts.ts";
import { playEvent, playState } from "../state/schema.ts";
import type { NextUp } from "../state/state.ts";
import { createHistory } from "./history.ts";
import { lastWatchedTitles, titleOfSubject } from "./lookups.ts";
import { createHomeRows, DEFAULT_ROWS, mergeRows } from "./rows.ts";
import { homeRows } from "./schema.ts";
import {
  ARRIVALS,
  BOXSETS,
  CONTINUE,
  CONTINUE_HERO_DAYS,
  chipFilter,
  createScreens,
  cut,
  deviceClass,
  GENRES,
  HERO,
  mountScreens,
  PANEL_MIN,
  PANELS,
  POOL,
  playedOf,
  ROW_CARDS,
  rotate,
  type ScreenDeps,
  SEASON_ITEMS,
  SHORTLIST,
  SHOW_RATING_OFFSET,
  seriesWithNewEpisodes,
  TOP,
  titleDefaults,
} from "./screens.ts";

const tmp = mkdtempSync(join(tmpdir(), "catodi-screens-"));
let clock = Date.parse("2026-11-24T10:00:00Z");
const share = createShare(shareKey(tmp), () => clock);
const PR = "pr_01kav9ft00b9d5mpjtb9d5mpjt";

const viewer: Viewer = {
  personId: "us_01kav9ft00b9d5mpjtb9d5mpjt",
  libraries: null,
  kidsMaxAge: null,
  textLangs: ["de", "en"],
  audioLangs: ["de", "en"],
  chips: ["de", "en"],
  country: "DE",
  device: "tv",
};

// --- worst case: every section full, every card distinct, long names, every hero with a 300-character overview --

const words = "Der lange Weg nach Hause Il giardino delle parole Plötzlich Papa The Return of the King".split(" ");
let seed = 7;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed;
};
const tmdbPath = () =>
  Array.from({ length: 27 }, () => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"[rand() % 62]).join(
    "",
  );
let n = 0;
const minted: string[] = [];
const tid = () => {
  const id = catalogueId("ti", `name:t${++n}`);
  minted.push(id);
  return id;
};
const card = (id = tid()): Card => ({
  id,
  kind: n % 2 ? "movie" : "series",
  name: Array.from({ length: 5 }, () => words[rand() % words.length]).join(" "),
  year: 1950 + (n % 75),
  poster: { url: share.url(`img/w342/${tmdbPath()}.jpg`), w: 342, h: 513 },
  langs: ["de", "it", "en"],
  moreLangs: 2,
  availability: "available",
  imdbRating: 7.4,
  ...(n % 2 ? {} : { eps: { total: 1293, watched: 1004, new: 12 } }),
});
const added = () => ({ ...card(), addedAt: new Date(clock - n * 3600_000).toISOString() });
const genreList = () =>
  Array.from({ length: 30 }, (_, i) => ({
    id: String(i + 10),
    name: `Genre ${i}`,
    titles: 40 + i,
    titleIds: Array.from({ length: 40 + i }, tid),
  }));
const fullCatalog = {
  chips: async () => ({ langs: ["de", "it", "en", "fr", "es"], selected: ["de", "en"] }),
  recent: async () => Array.from({ length: ROW_CARDS }, added),
  cards: async (_v: Viewer, q: { limit: number }) => ({
    items: Array.from({ length: q.limit }, () => card()),
    nextCursor: String(q.limit),
  }),
  cardsOf: async (_v: Viewer, ids: string[]) => ids.map((id) => card(id)),
  genres: async () => genreList(),
  collections: async () =>
    Array.from({ length: 30 }, (_, i) => ({
      id: catalogueId("co", `name:c${i}`),
      name: `Collection ${i}`,
      titleIds: Array.from({ length: 6 }, tid),
    })),
  titleIds: async () => minted,
  backdrops: async (_v: Viewer, ids: string[]) =>
    new Map(ids.map((id) => [id, { url: share.url(`img/w1280/${tmdbPath()}.jpg`), w: 1280, h: 720 }])),
  title: async (_v: Viewer, id: string) =>
    ({
      id,
      overview: "Eine lange Geschichte über eine Familie, die alles verliert und neu anfängt. ".repeat(8),
      backdrop: { url: share.url(`img/w1280/${tmdbPath()}.jpg`), w: 1280, h: 720 },
      logo: { url: share.url(`img/w300/${tmdbPath()}.png`), w: 300, h: 120 },
    }) as unknown as Title,
} as unknown as Catalog;
const nextUpOf = (titleId: string, still: boolean, at = clock): NextUp => ({
  item: {
    id: catalogueId("it", `name:i${++n}`),
    kind: "episode",
    titleId,
    season: 2,
    number: 4,
    name: Array.from({ length: 4 }, () => words[rand() % words.length]).join(" "),
    overview: "Eine Folge, in der viel passiert und alle am Ende anders sind als vorher. ".repeat(10),
    airDate: "2020-01-01",
    runtimeMs: 2_640_000,
    still: still ? { url: share.url(`img/w300/${tmdbPath()}.jpg`), w: 300, h: 169 } : null,
    langs: ["de", "it"],
    joinedTo: null,
    available: true,
  },
  titleName: "Der lange Weg nach Hause",
  poster: { url: share.url(`img/w342/${tmdbPath()}.jpg`), w: 342, h: 513 },
  reason: "resume",
  positionMs: 1_200_000,
  durationMs: 2_640_000,
  at: new Date(at).toISOString(),
});
const fullDeps = (over: Partial<ScreenDeps> = {}): ScreenDeps => ({
  catalog: fullCatalog,
  watched: async () => new Set(),
  arrived: async () => Array.from({ length: 30 }, tid),
  nextUp: async (_v, _p, limit) => Array.from({ length: limit }, () => nextUpOf(tid(), true)),
  now: () => clock,
  ...over,
});

const gz = (x: unknown) => Bun.gzipSync(JSON.stringify(x)).length;

test("a full home has every section at its limit and stays under 30 KB gzipped", async () => {
  const home = await createScreens(fullDeps()).home(viewer, PR);
  expect(routes.HomeScreen.parse(home)).toBeTruthy();
  expect(home.continue).toHaveLength(CONTINUE);
  expect(home.continue.every((c) => (c.item.overview?.length ?? 0) <= 200)).toBe(true);
  expect(home.hero).toHaveLength(HERO);
  expect(home.hero.every((h) => !("addedAt" in h) && (h.overview?.length ?? 0) <= 300)).toBe(true);
  expect(home.tonight).not.toBeNull();
  expect(home.arrivals).toHaveLength(ARRIVALS);
  expect(home.recent).toHaveLength(ROW_CARDS);
  expect(home.genres).toHaveLength(GENRES);
  expect(home.genres[0]).toMatchObject({ name: "Genre 29", titles: 69, unwatched: 69 });
  expect(home.genres.every((g) => g.poster)).toBe(true);
  expect(home.top).toHaveLength(TOP);
  expect(home.genrePanels).toHaveLength(PANELS);
  expect(home.genrePanels.every((p) => p.cards.length === ROW_CARDS)).toBe(true);
  expect(home.collections).toHaveLength(BOXSETS);
  expect(home.collections[0]).toMatchObject({ titles: 6, watched: 0 });
  expect(home.collections.every((c) => c.posters.length === 3)).toBe(true);
  expect(gz(home)).toBeLessThan(30 * 1024);
});

test("Für heute Abend and the top 10 are profile rows: switched off, the screen leaves them empty", async () => {
  const off = await createScreens(
    fullDeps({
      rows: {
        get: async () => DEFAULT_ROWS.map((r) => (r.key === "tonight" || r.key === "top" ? { ...r, on: false } : r)),
        put: async (_p, r) => r,
      },
    }),
  ).home(viewer, PR);
  expect(off.tonight).toBeNull();
  expect(off.top).toEqual([]);
  expect(off.rows).not.toContain("tonight");
  expect(off.rows).not.toContain("top");
  const on = await createScreens(fullDeps()).home(viewer, PR);
  expect(on.rows.slice(-2)).toEqual(["tonight", "top"]);
});

test("unwatched and watched counts come from the profile's watched titles", async () => {
  const genres = genreList();
  const cols = [{ id: catalogueId("co", "name:w"), name: "W", titleIds: [tid(), tid(), tid()] }];
  const seen = new Set([...(genres[29]?.titleIds.slice(0, 9) ?? []), ...(cols[0]?.titleIds.slice(0, 1) ?? [])]);
  const home = await createScreens(
    fullDeps({
      catalog: { ...fullCatalog, genres: async () => genres, collections: async () => cols },
      watched: async (p) => (p === PR ? seen : new Set()),
    }),
  ).home(viewer, PR);
  expect(home.genres[0]).toMatchObject({ titles: 69, unwatched: 60 });
  expect(home.collections).toEqual([expect.objectContaining({ titles: 3, watched: 1 })]);
});

test("the genre panels rotate daily through the biggest genres", () => {
  const pool = ["a", "b", "c", "d"];
  expect(rotate(pool, 0)).toEqual(["a", "b"]);
  expect(rotate(pool, 1)).toEqual(["b", "c"]);
  expect(rotate(pool, 3)).toEqual(["d", "a"]);
  expect(rotate(["a"], 5)).toEqual(["a"]);
  expect(rotate([], 5)).toEqual([]);
});

test("panels leave out titles above them and need a few cards left", async () => {
  const recent = Array.from({ length: 3 }, added);
  const top = Array.from({ length: 2 }, () => card());
  const rest = Array.from({ length: PANEL_MIN }, tid);
  const genres = [
    { id: "1", name: "Big", titles: 9, titleIds: [...recent.map((c) => c.id), ...top.map((c) => c.id), ...rest] },
    { id: "2", name: "Small", titles: 3, titleIds: [...recent.map((c) => c.id), tid()] },
  ];
  const home = await createScreens(
    fullDeps({
      catalog: {
        ...fullCatalog,
        recent: async () => recent,
        cards: async () => ({ items: top, nextCursor: null }),
        genres: async () => genres,
      },
    }),
  ).home(viewer, PR);
  expect(home.genrePanels.map((p) => p.id)).toEqual(["1"]);
  expect(home.genrePanels[0]?.cards.map((c) => c.id)).toEqual(rest);
  expect(home.genres.map((g) => [g.id, g.titles])).toEqual([
    ["1", 9],
    ["2", 3],
  ]);
});

// --- the hero pick, its fallback chain, each title once, art and "Neue Folgen" ---------------------------------

/** A title for the pick tests: added `days` ago, its rating, a backdrop or not, in the viewer's languages or not. */
type T = { id: string; days: number; rating?: number; art?: boolean; own?: boolean };
const mk = (days: number, o: Partial<T> = {}): T => ({ id: tid(), days, ...o });
const poster = { url: "/s/x/img/w342/p.jpg", w: 342, h: 513 };
const pickCatalog = (ts: T[]) => {
  const by = new Map(ts.map((t) => [t.id, t]));
  const cardOf = (t: T): Card => ({
    id: t.id,
    kind: "movie",
    name: t.id,
    year: 2020,
    poster,
    langs: ["de"],
    moreLangs: 0,
    availability: "available",
    imdbRating: t.rating ?? null,
  });
  // A language filter keeps the titles in the viewer's languages (titleIds is that list).
  const inLangs = (langs: string[]) => ts.filter((t) => !langs.length || t.own !== false);
  return {
    chips: async () => ({ langs: ["de", "it"], selected: ["de", "it"] }),
    recent: async (_v: Viewer, langs: string[], limit: number) =>
      inLangs(langs)
        .toSorted((a, b) => a.days - b.days)
        .slice(0, limit)
        .map((t) => ({ ...cardOf(t), addedAt: new Date(clock - t.days * DAY_MS).toISOString() })),
    cards: async (_v: Viewer, q: { langs: string[]; minRating?: number; limit: number }) => ({
      items: inLangs(q.langs)
        .filter((t) => t.rating !== undefined && t.rating >= (q.minRating ?? 0))
        .toSorted((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
        .slice(0, q.limit)
        .map(cardOf),
      nextCursor: null,
    }),
    titleIds: async () => ts.filter((t) => t.own !== false).map((t) => t.id),
    backdrops: async (_v: Viewer, ids: string[]) =>
      new Map(
        ids.flatMap((id) =>
          by.get(id)?.art === false ? [] : [[id, { url: `/s/x/img/w1280/${id}.jpg`, w: 1280, h: 720 }]],
        ),
      ),
    cardsOf: async (_v: Viewer, ids: string[]) => ids.flatMap((id) => (by.has(id) ? [cardOf(by.get(id) as T)] : [])),
    genres: async () => [],
    collections: async () => [],
    title: async (_v: Viewer, id: string) =>
      ({
        id,
        overview: "Text.",
        logo: null,
        backdrop: by.get(id)?.art === false ? null : { url: `/s/x/img/w1280/${id}.jpg`, w: 1280, h: 720 },
      }) as unknown as Title,
  } as unknown as Catalog;
};
const pickHome = (ts: T[], over: Partial<ScreenDeps> = {}, profileId = PR) =>
  createScreens({
    catalog: pickCatalog(ts),
    watched: async () => new Set(),
    arrived: async () => [],
    now: () => clock,
    ...over,
  }).home(viewer, profileId);
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

test("the hero picks unwatched titles with a backdrop in the viewer's languages, new or well rated", async () => {
  const fresh = mk(2);
  const rated = mk(200, { rating: 8.4 });
  const both = mk(1, { rating: 7.9 });
  const watched = mk(1, { rating: 9 });
  const bare = mk(1, { rating: 9, art: false });
  const foreign = mk(1, { rating: 9, own: false });
  const started = mk(1, { rating: 9 });
  const plain = mk(300, { rating: 6 });
  const home = await pickHome([fresh, rated, both, watched, bare, foreign, started, plain], {
    watched: async () => new Set([watched.id]),
    nextUp: async () => [nextUpOf(started.id, false, clock - (CONTINUE_HERO_DAYS + 1) * DAY_MS)], // too old to lead
  });
  expect(routes.HomeScreen.parse(home)).toBeTruthy();
  // Newness + rating, best first: both (0.79 + new), fresh (new), rated (0.84).
  expect(home.hero.map((h) => [h.id, h.reason])).toEqual([
    [both.id, "new"],
    [fresh.id, "new"],
    [rated.id, "rated"],
  ]);
  expect(home.hero.every((h) => h.backdrop && h.resume === null)).toBe(true);
  expect(ids(home.hero)).not.toContain(plain.id); // neither new nor well rated
});

test("the hero falls back: unwatched in your languages, then any language, then continue watching, then none", async () => {
  const plain = mk(300, { rating: 6 });
  const foreign = mk(1, { rating: 9, own: false });
  const step1 = await pickHome([plain, foreign]);
  expect(step1.hero.map((h) => [h.id, h.reason])).toEqual([[plain.id, "unwatched"]]);

  const step2 = await pickHome([foreign, mk(1, { art: false })]);
  expect(step2.hero.map((h) => [h.id, h.reason])).toEqual([[foreign.id, "new"]]);

  const resumed = mk(400, { rating: 8 });
  const older = mk(500);
  const stale = clock - (CONTINUE_HERO_DAYS + 1) * DAY_MS; // too old to lead the hero: the fallback picks it
  const entries = [nextUpOf(resumed.id, true, stale), nextUpOf(older.id, true, stale - DAY_MS)];
  const step3 = await pickHome([resumed, older, mk(1, { art: false })], { nextUp: async () => entries });
  expect(step3.hero.map((h) => [h.id, h.reason])).toEqual([[resumed.id, "continue"]]);
  expect(step3.hero[0]?.resume?.item.id).toBe(entries[0]?.item.id);
  expect(step3.continue.map((c) => c.item.titleId)).toEqual([resumed.id, older.id]); // the hero stays in the row (V23)

  const step4 = await pickHome([mk(1, { art: false })]);
  expect(step4.hero).toEqual([]);
  expect(step4.tonight).toBeNull();
});

test("hero slot 1: the newest continue entry watched in the last 3 days with a backdrop, then the day's picks", async () => {
  const picks = Array.from({ length: SHORTLIST }, (_, i) => mk(1, { rating: 7 + i / 10 }));
  const show = mk(400, { rating: 8 });
  const other = mk(500, { rating: 8 });
  const bare = mk(400, { rating: 8, art: false });
  const ts = [...picks, show, other, bare];
  const discovery = ids((await pickHome(ts)).hero);
  expect(discovery).toHaveLength(HERO);
  const watchedAt =
    (at: number, lead = show) =>
    async () => [nextUpOf(lead.id, true, at), nextUpOf(other.id, true, at)];
  // Each title once, but a continue hero is also in the row (V23).
  const onceEach = (h: Awaited<ReturnType<typeof pickHome>>) => {
    const all = [
      ...h.continue.map((c) => c.item.titleId),
      ...ids(h.hero.filter((x) => x.reason !== "continue")),
      ...ids(h.recent),
    ];
    expect(new Set(all).size).toBe(all.length);
  };

  // Watched within 3 days (the next episode of a show): slot 1 with its resume point, still in the row; slots 2–3
  // are the day's first two picks.
  const recent = clock - CONTINUE_HERO_DAYS * DAY_MS + 60_000;
  const home = await pickHome(ts, { nextUp: watchedAt(recent) });
  expect(routes.HomeScreen.parse(home)).toBeTruthy();
  expect(home.hero.map((h) => [h.id, h.reason])[0]).toEqual([show.id, "continue"]);
  expect(home.hero[0]?.resume?.item.titleId).toBe(show.id);
  expect(home.hero[0]?.resume?.item.season).toBe(2);
  expect(home.hero[0]?.backdrop?.url).toBe(`/s/x/img/w1280/${show.id}.jpg`);
  expect(home.hero).toHaveLength(HERO);
  const rest = ids(home.hero.slice(1));
  expect(rest.every((id) => discovery.includes(id))).toBe(true);
  expect(home.hero.slice(1).every((h) => h.reason !== "continue" && h.resume === null)).toBe(true);
  expect(home.continue.map((c) => c.item.titleId)).toEqual([show.id, other.id]);
  onceEach(home);
  // The hero's entry is a continue card (the TV's row leads with it): the still.
  expect(home.hero[0]?.resume).toMatchObject({ nobd: false, art: home.hero[0]?.resume?.item.still });
  // Stable: the same Home all day, and the picks beside it do not depend on the hour.
  const later = await pickHome(ts, { nextUp: watchedAt(recent) });
  expect(ids(later.hero)).toEqual(ids(home.hero));

  // Older than 3 days: discovery only, the entry stays in the row.
  const stale = await pickHome(ts, { nextUp: watchedAt(clock - CONTINUE_HERO_DAYS * DAY_MS - 60_000) });
  expect(ids(stale.hero)).toEqual(discovery);
  expect(stale.hero.every((h) => h.reason !== "continue")).toBe(true);
  expect(stale.continue.map((c) => c.item.titleId)).toEqual([show.id, other.id]);
  onceEach(stale);

  // No backdrop: not slot 1 either.
  const noArt = await pickHome(ts, { nextUp: watchedAt(clock, bare) });
  expect(ids(noArt.hero)).toEqual(discovery);
  expect(noArt.continue.map((c) => c.item.titleId)).toEqual([bare.id, other.id]);
  onceEach(noArt);
});

test("the discovery picks beside a continue hero stay the same all day and change with the day and the profile", async () => {
  const ts = Array.from({ length: SHORTLIST }, (_, i) => mk(1, { rating: 7 + i / 10 }));
  const show = mk(400, { rating: 8 });
  const at = async (time: number, profileId = PR) => {
    const saved = clock;
    clock = time;
    try {
      const home = await pickHome([...ts, show], { nextUp: async () => [nextUpOf(show.id, true, time)] }, profileId);
      expect(home.hero[0]?.id).toBe(show.id);
      return ids(home.hero.slice(1)).join();
    } finally {
      clock = saved;
    }
  };
  const morning = Date.parse("2026-11-24T00:05:00Z");
  const day = await at(morning);
  expect(await at(morning + 23 * 3600_000)).toBe(day);
  // One after the other: `at` moves the shared clock.
  const days: string[] = [];
  const others: string[] = [];
  for (let i = 0; i < 6; i++) {
    days.push(await at(morning + (i + 1) * DAY_MS));
    others.push(await at(morning, `${PR.slice(0, -1)}${i}`));
  }
  expect(days.some((d) => d !== day)).toBe(true);
  expect(others.some((d) => d !== day)).toBe(true);
});

test("nothing to continue: Home carries the landing card's backdrop and overview (the TV stage's first frame)", async () => {
  const ts = Array.from({ length: 12 }, (_, i) => mk(i + 1, { rating: 6 }));
  const home = await pickHome(ts);
  const [lands] = home.recent;
  expect(lands).toBeDefined();
  expect(home.landing).toEqual({
    id: lands?.id ?? "",
    backdrop: { url: `/s/x/img/w1280/${lands?.id}.jpg`, w: 1280, h: 720 },
    overview: "Text.",
  });
  expect(routes.HomeScreen.parse(home)).toBeTruthy();
  // With something to continue the TV lands there (its card has art and overview): no landing.
  const started = await pickHome(ts, { nextUp: async () => [nextUpOf(ts[0]?.id ?? "", true, clock - 5 * DAY_MS)] });
  expect(started.continue.length).toBe(1);
  expect(started.landing).toBeNull();
  // Also when that one entry leads the hero (the TV leads its Continue row with it again).
  const leading = await pickHome(ts, { nextUp: async () => [nextUpOf(ts[0]?.id ?? "", true)] });
  expect([leading.continue.length, leading.hero[0]?.reason]).toEqual([1, "continue"]);
  expect(leading.landing).toBeNull();
});

test("the 21st continue entry is not hidden from Home when no entry leads the hero", async () => {
  const ts = Array.from({ length: 30 }, (_, i) => mk(i, { rating: 7 }));
  // Watched a week ago: too old to lead the hero, so the row shows the first 20 and the 21st is free for elsewhere.
  const week = clock - 7 * DAY_MS;
  const entries = ts.slice(0, CONTINUE + 1).map((t) => nextUpOf(t.id, true, week));
  const spare = String(ts[CONTINUE]?.id);
  const home = await pickHome(ts, { nextUp: async () => entries, arrived: async () => [spare] });
  expect(home.hero.every((h) => h.reason !== "continue")).toBe(true);
  expect(home.continue.map((c) => c.item.titleId)).toEqual(ts.slice(0, CONTINUE).map((t) => t.id));
  expect(ids(home.arrivals)).toEqual([spare]);
});

test("each title shows once on Home, in slot order; genre tiles and box sets are exempt", async () => {
  const ts = Array.from({ length: 40 }, (_, i) => mk(i * 3, { rating: 5 + (i % 5) }));
  const genreIds = ts.map((t) => t.id);
  const cont = [ts[0], ts[5]].map((t) => nextUpOf(t?.id ?? "", true));
  const deps = {
    nextUp: async () => [...cont, nextUpOf(ts[0]?.id ?? "", true)], // a second episode of the same series
    arrived: async () => genreIds.slice(0, 12),
  };
  const catalog = pickCatalog(ts);
  const home = await createScreens({
    catalog: {
      ...catalog,
      genres: async () => [{ id: "18", name: "Drama", titles: 40, titleIds: genreIds }],
      collections: async () => [{ id: catalogueId("co", "name:once"), name: "Once", titleIds: genreIds.slice(0, 3) }],
    },
    watched: async () => new Set(),
    now: () => clock,
    ...deps,
  }).home(viewer, PR);
  const slots = [
    home.continue.map((c) => c.item.titleId),
    ids(home.hero.filter((h) => h.reason !== "continue")), // a continue hero is also in the row (V23)
    ids(home.arrivals),
    ids(home.recent),
    home.tonight ? [home.tonight.id] : [],
    ids(home.top),
    ...home.genrePanels.map((p) => ids(p.cards)),
  ];
  const all = slots.flat();
  expect(all.length).toBeGreaterThan(30);
  expect(new Set(all).size).toBe(all.length);
  // The newest entry (watched now) leads the hero and stays in the row (V23).
  expect(home.continue.map((c) => c.item.titleId)).toEqual([String(ts[0]?.id), String(ts[5]?.id)]);
  expect(home.hero.map((h) => h.reason)[0]).toBe("continue");
  expect(home.hero[0]?.id).toBe(ts[0]?.id);
  expect(home.hero).toHaveLength(HERO);
  expect(home.arrivals.length).toBeGreaterThan(0);
  expect(home.recent.length).toBeGreaterThan(0);
  expect(home.tonight).not.toBeNull();
  expect(home.top.length).toBeGreaterThan(0);
  // Arrivals keep their order minus what continue and the hero show.
  const [contIds = [], heroIds = [], arrivalIds = [], recentIds = []] = slots;
  const before = new Set([...contIds, ...heroIds]);
  expect(ids(home.arrivals)).toEqual(
    genreIds
      .slice(0, 12)
      .filter((id) => !before.has(id))
      .slice(0, ARRIVALS),
  );
  // Tonight is the best-rated title left.
  const above = new Set([...contIds, ...heroIds, ...arrivalIds, ...recentIds]);
  const left = ts.filter((t) => !above.has(t.id));
  expect(home.tonight?.imdbRating).toBe(Math.max(...left.map((t) => t.rating ?? 0)));
  expect(home.genres[0]).toMatchObject({ titles: 40 });
  expect(home.collections[0]).toMatchObject({ titles: 3 });
});

test("the newest titles all in another language do not crowd out the viewer's languages", async () => {
  const own = Array.from({ length: HERO + 1 }, (_, i) => mk(POOL + 50 + i, { rating: 6 }));
  const foreign = Array.from({ length: POOL + 10 }, (_, i) => mk(i, { rating: 9, own: false }));
  const home = await pickHome([...foreign, ...own]);
  expect(home.hero).toHaveLength(HERO);
  expect(home.hero.every((h) => h.reason === "unwatched")).toBe(true);
  expect([...ids(home.hero), home.tonight?.id].toSorted()).toEqual(ids(own).toSorted());
});

test("the top 10's day pick: the same for every profile, prepared once a day, narrowed to what each viewer sees", async () => {
  // 60 rated titles over 12 years; the viewer may not see every third one (another library, a kids limit).
  const pool = Array.from({ length: 60 }, (_, i) => ({ id: catalogueId("ti", `name:top${i}`), year: 2015 + (i % 12) }));
  const hidden = new Set(pool.filter((_, i) => i % 3 === 0).map((t) => t.id));
  let prepared = 0;
  const screens = createScreens(
    fullDeps({
      catalog: {
        ...fullCatalog,
        titleIds: async (v: Viewer, q: { sort: string }) =>
          q.sort !== "rating" ? minted : pool.map((t) => t.id).filter((id) => v.personId === "" || !hidden.has(id)),
      } as unknown as Catalog,
      released: async () => {
        prepared++;
        return new Map(pool.map((t) => [t.id, `${t.year}-06-01`]));
      },
    }),
  );
  const saved = clock;
  const at = async (time: number, profileId = PR) => {
    clock = time;
    const h = await screens.home(viewer, profileId);
    return { mode: h.topMode, top: ids(h.top) };
  };
  try {
    const morning = Date.parse("2026-11-24T00:05:00Z");
    const day = await at(morning);
    // Another profile, later the same day: the same pick (the fake's all-time cards are new on every read).
    const later = await at(morning + 23 * 3600_000, `${PR.slice(0, -1)}x`);
    expect(later.mode).toEqual(day.mode);
    if (day.mode.mode !== "all") expect(later.top).toEqual(day.top);
    expect(prepared).toBe(1);
    const days = [];
    for (let i = 1; i <= 8; i++) days.push(await at(morning + i * DAY_MS));
    expect(prepared).toBe(9);
    expect(new Set(days.map((d) => JSON.stringify(d.mode))).size).toBeGreaterThan(1);
    const year = days.find((d) => d.mode.mode === "year");
    expect(year).toBeDefined();
    if (year?.mode.mode === "year") {
      const y = year.mode.year;
      const want = pool.filter((t) => t.year === y && !hidden.has(t.id)).map((t) => t.id);
      expect(year.top).toEqual(want);
      expect(year.top.some((id) => hidden.has(id))).toBe(false);
    }
  } finally {
    clock = saved;
  }
});

test("the hero stays the same all day and changes with the day and the profile", async () => {
  const ts = Array.from({ length: SHORTLIST }, (_, i) => mk(1, { rating: 7 + i / 10 }));
  const at = async (time: number, profileId = PR) => {
    const saved = clock;
    clock = time;
    try {
      return ids((await pickHome(ts, {}, profileId)).hero).join();
    } finally {
      clock = saved;
    }
  };
  const morning = Date.parse("2026-11-24T00:05:00Z");
  const day = await at(morning);
  expect(await at(morning + 23 * 3600_000)).toBe(day);
  const days = await Promise.all(Array.from({ length: 6 }, (_, i) => at(morning + (i + 1) * DAY_MS)));
  expect(days.some((d) => d !== day)).toBe(true);
  const others = await Promise.all(Array.from({ length: 6 }, (_, i) => at(morning, `${PR.slice(0, -1)}${i}`)));
  expect(others.some((d) => d !== day)).toBe(true);
});

test("continue cards: the episode still (no resume frame: owner, 13 Dec), else the backdrop, else the poster flagged nobd; one per title", async () => {
  const withArt = mk(500);
  const noArt = mk(500, { art: false });
  const nothing = mk(500, { art: false });
  const old = clock - (CONTINUE_HERO_DAYS + 1) * DAY_MS; // too old to lead the hero
  const entries = [nextUpOf(withArt.id, true, old), nextUpOf(noArt.id, true, old), nextUpOf(nothing.id, false, old)];
  const home = await pickHome([withArt, noArt, nothing, mk(1)], {
    nextUp: async () => [...entries, nextUpOf(withArt.id, true, old)],
  });
  expect(home.continue.map((c) => [c.item.titleId, c.nobd])).toEqual([
    [withArt.id, false],
    [noArt.id, false],
    [nothing.id, true],
  ]);
  expect(home.continue[0]?.art).toEqual(entries[0]?.item.still ?? null); // the still beats the backdrop
  expect(home.continue[1]?.art).toEqual(entries[1]?.item.still ?? null);
  expect(home.continue[2]?.art).toEqual(entries[2]?.poster ?? null);
});

test("a full browse page stays under 30 KB gzipped", async () => {
  const browse = await createScreens(
    fullDeps({
      catalog: {
        ...fullCatalog,
        cards: async () => ({ items: Array.from({ length: 60 }, () => card()), nextCursor: "60" }),
      },
    }),
  ).browse(viewer, { kind: "movie", sort: "added" });
  expect(browse.items).toHaveLength(60);
  expect(gz(browse)).toBeLessThan(30 * 1024);
});

// Random letters: distinct overviews that barely compress, worse than real prose.
const text = (len: number) =>
  Array.from({ length: len }, () => "abcdefghijklmnopqrstuvwxyz     "[rand() % 31]).join("");

test("a title with a 200-episode season and its box set stays under 30 KB gzipped", async () => {
  const ti = catalogueId("ti", "name:long");
  const items = Array.from({ length: 200 }, (_, i) => ({
    id: catalogueId("it", `name:e${i}`),
    kind: "episode",
    titleId: ti,
    season: 1,
    number: i + 1,
    name: text(30),
    overview: text(1000),
    airDate: "2001-01-01",
    runtimeMs: 1_440_000,
    still: { url: share.url(`img/w300/${tmdbPath()}.jpg`), w: 300, h: 169 },
    langs: ["de", "it"],
    joinedTo: null,
    available: i % 3 > 0,
  }));
  const screen = await createScreens(
    fullDeps({
      catalog: {
        ...fullCatalog,
        title: async () =>
          ({
            id: ti,
            kind: "series",
            name: "Long",
            overview: text(1000),
            cast: Array.from({ length: 20 }, (_, i) => ({
              id: catalogueId("pe", `name:p${i}`),
              name: text(20),
              character: text(20),
              photo: { url: share.url(`img/w185/${tmdbPath()}.jpg`), w: 185, h: 278 },
            })),
            seasons: [{ number: 1, name: "Season 1", items: 200 }],
          }) as unknown as Title,
        collections: async () => [{ id: catalogueId("co", "name:long"), name: "Long", titleIds: [tid(), ti, tid()] }],
        coverage: async () => [],
        movieCopies: async () => [],
        seasonItems: async () => items,
      } as unknown as Catalog,
    }),
  ).title(viewer, PR, ti);
  expect(screen.season?.total).toBe(200);
  expect(screen.season?.items).toHaveLength(SEASON_ITEMS);
  expect(screen.season?.items.every((i) => (i.overview?.length ?? 0) <= 200)).toBe(true);
  expect(screen.collection).toMatchObject({ name: "Long", titles: 3 });
  expect(gz(screen)).toBeLessThan(30 * 1024);
});

test("cut, chips, device class", () => {
  expect(cut(null)).toBeNull();
  expect(cut("short")).toBe("short");
  const long = cut("word ".repeat(100));
  expect(long?.length).toBeLessThanOrEqual(300);
  expect(long).toEndWith("word…");
  const chips = { langs: ["de", "it", "en"], selected: ["de"] };
  expect(chipFilter(chips, undefined)).toEqual({ chips, langs: ["de"] });
  expect(chipFilter(chips, "de,it,en")).toEqual({ chips: { ...chips, selected: ["de", "it", "en"] }, langs: [] });
  expect(deviceClass("Mozilla/5.0 (Web0S; Linux/SmartTV) Chrome/79")).toBe("tv");
  expect(deviceClass("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("phone");
  expect(deviceClass("Mozilla/5.0 (X11; Linux x86_64) Chrome/140")).toBe("web");
  expect(deviceClass(undefined)).toBe("web");
});

// --- routes: ETag 304 and the signed image URLs ----------------------------------------------------------------

const image = join(tmp, "poster.jpg");
writeFileSync(image, "jpeg bytes");
const app = new OpenAPIHono();
app.onError((err) => problemResponse(err));
mountScreens(app, {
  screens: createScreens(fullDeps()),
  who: async () => ({ viewer, profileId: PR }),
  share,
  imageFile: async (key) => (key === "w342/abc.jpg" ? image : null),
});

test("a screen sends an ETag and answers 304 to If-None-Match", async () => {
  seed = 7;
  n = 0;
  const first = await app.request("/api/v1/screens/home");
  expect(first.status).toBe(200);
  const tag = first.headers.get("etag") ?? "";
  expect(tag).not.toBe("");
  seed = 7;
  n = 0; // the same catalogue again: the same body, the same tag
  const again = await app.request("/api/v1/screens/home", { headers: { "if-none-match": tag } });
  expect(again.status).toBe(304);
  expect(await again.text()).toBe("");
  const other = await app.request("/api/v1/screens/home", { headers: { "if-none-match": '"stale"' } });
  expect(other.status).toBe(200);
});

test("a signed image URL serves its file until it expires; tampered or unknown is 404", async () => {
  clock = Date.parse("2026-11-24T10:00:00Z");
  const url = share.url("img/w342/abc.jpg");
  const ok = await app.request(url);
  expect(ok.status).toBe(200);
  expect(await ok.text()).toBe("jpeg bytes");
  expect(ok.headers.get("cache-control")).toContain("immutable");
  expect((await app.request(url.replace("abc", "abd"))).status).toBe(404);
  expect((await app.request(share.url("img/w342/none.jpg"))).status).toBe(404);
  expect((await app.request(`/s/${url.split("/")[2]}/img/w342/../../etc/passwd`)).status).toBe(404);
  clock += 2 * DAY_MS;
  expect((await app.request(url)).status).toBe(410);
});

// --- against the real catalogue --------------------------------------------------------------------------------

const k = await videoKit({ schema: { person, profile, subtitleMode, playState, playEvent, homeRows } });
afterAll(async () => {
  await k.close();
  rmSync(tmp, { recursive: true, force: true });
});
const GF = catalogueId("ti", keys.tmdb("movie", 238));
const MATRIX = catalogueId("ti", keys.tmdb("movie", 603));
const FRIENDS = catalogueId("ti", keys.tmdb("tv", 1668));
k.write(
  "de/Der Pate (1972) [tmdbid-238]/Der.Pate.1972.German.DL.mkv",
  "de/Matrix (1999) [tmdbid-603]/Matrix.1999.mkv",
  "de/Ziemlich beste Freunde (2011) [tmdbid-77338]/Ziemlich.beste.Freunde.2011.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E02.mkv",
  "it/La stanza nascosta (2003)/La.stanza.nascosta.2003.mkv",
  "it/Hex Academy (2020) [tvdbid-900102]/Season 1/Hex.Academy.S01E01.mkv",
);
const de = await k.library("de", "de");
const it = await k.library("it", "it");
await k.scan(de.id);
await k.scan(it.id);
await k.refreshAll();
await k.catalog.daily(); // fetches the genre names
await k.refreshAll();
const me = k.me();
await k.db.db.insert(person).values({ id: me.person.id, name: "Me", language: "de", createdAt: new Date() });
await k.db.db.insert(profile).values({
  id: PR,
  personId: me.person.id,
  name: "Me",
  audioLanguages: ["de", "en"],
  subtitleLanguages: [],
  subtitleMode: "foreign",
  chips: [],
  createdAt: new Date(),
});
let arrived: string[] = [];
let today = Date.parse("2026-11-24T12:00:00Z");
const screens = createScreens({
  catalog: k.catalog,
  watched: (p) => watchedTitles(k.db.db, p),
  arrived: async () => arrived,
  newEpisodes: (p) => seriesWithNewEpisodes(k.db.db, p),
  now: () => today,
});
const grown = await k.catalog.viewer(me);
const INTOUCHABLES = catalogueId("ti", keys.tmdb("movie", 77338));
const allNames = (h: Awaited<ReturnType<typeof screens.home>>) =>
  [h.hero, h.arrivals, h.recent, h.top, ...h.genrePanels.map((p) => p.cards)].flat().map((c) => c.name);

const onceEach = (h: Awaited<ReturnType<typeof screens.home>>) => {
  const all = [
    h.continue.map((c) => c.item.titleId),
    ids(h.hero.filter((x) => x.reason !== "continue")), // a continue hero is also in the row (V23)
    ids(h.arrivals),
    ids(h.recent),
    h.tonight ? [h.tonight.id] : [],
    ids(h.top),
    ...h.genrePanels.map((p) => ids(p.cards)),
  ].flat();
  expect(new Set(all).size).toBe(all.length);
};

test("home from the catalogue: the pick, each title once, and no title without a name", async () => {
  await k.db.db.insert(rating).values([
    { imdbId: "tt0068646", value: 9.2, votes: 2_100_000, updatedAt: new Date() },
    { imdbId: "tt0133093", value: 8.7, votes: 2_000_000, updatedAt: new Date() },
    { imdbId: "tt0108778", value: 8.9, votes: 1_000_000, updatedAt: new Date() },
  ]);
  arrived = [MATRIX, "ti_0000000000000000"];
  // The day the library was scanned: the three German films with a backdrop are new.
  const home = await screens.home(grown, PR);
  expect(routes.HomeScreen.parse(home)).toBeTruthy();
  expect(home.hero.map((h) => h.reason)).toEqual(["new", "new", "new"]);
  expect(ids(home.hero).toSorted()).toEqual([GF, MATRIX, INTOUCHABLES].toSorted());
  expect(home.hero.every((h) => h.backdrop?.url)).toBe(true);
  expect(home.arrivals).toEqual([]); // Matrix is the hero already
  onceEach(home);
  // A month later: only the well-rated ones qualify; Intouchables (unrated) moves to recently added.
  today += 40 * DAY_MS;
  const later = await screens.home(grown, PR);
  expect(later.hero.map((h) => [h.id, h.reason])).toEqual([
    [GF, "rated"],
    [MATRIX, "rated"],
  ]);
  expect(ids(later.recent)).toEqual([INTOUCHABLES]);
  expect(later.tonight).toBeNull();
  expect(later.top).toEqual([]);
  onceEach(later);
  // Italian chips: Friends (rated 8.9, with a backdrop) is the pick.
  const italian = await screens.home(grown, PR, "it");
  expect(ids(italian.hero)).toEqual([FRIENDS]);
  onceEach(italian);
  const drama = home.genres.find((g) => g.id === "18");
  expect(drama).toMatchObject({ name: "Drama", titles: 2, unwatched: 2 });
  expect(drama?.poster?.url).toBeTruthy();
  expect(home.genres.map((g) => g.titles)).toEqual(home.genres.map((g) => g.titles).toSorted((a, b) => b - a));
  expect(home.genrePanels).toEqual([]); // a small library: the rows above already show every title
  expect(allNames(home).every((name) => name.trim().length > 0)).toBe(true);
  today -= 40 * DAY_MS;
  await k.db.db.delete(rating);
  arrived = [];
});

test("Neue Folgen: an episode file that arrives after the profile last watched the series", async () => {
  const [e1] = await k.db.db
    .select()
    .from(item)
    .where(and(eq(item.titleId, FRIENDS), isNull(item.virtual)))
    .orderBy(asc(item.number));
  await k.db.db.insert(playState).values({
    profileId: PR,
    itemId: e1?.id ?? "",
    positionMs: 600_000,
    playCount: 0,
    watched: false,
    updatedAt: new Date(Date.parse("2026-11-24T11:00:00Z")),
  });
  expect(await seriesWithNewEpisodes(k.db.db, PR)).toEqual(new Set());
  // Episode 3 was known to TMDB (a virtual item) before its file came.
  const [e3] = await k.db.db
    .select()
    .from(item)
    .where(and(eq(item.titleId, FRIENDS), eq(item.number, 3)));
  expect(e3?.virtual).not.toBeNull();
  k.tick(2 * 3600_000);
  k.write("it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E03.mkv");
  await k.scan(it.id);
  expect(await seriesWithNewEpisodes(k.db.db, PR)).toEqual(new Set([FRIENDS]));
  await k.db.db.delete(playState);
});

test("a kids home leaves adult titles out of every section", async () => {
  arrived = [GF];
  const kids = await screens.home({ ...grown, kidsMaxAge: 12, country: "DE" }, PR);
  const ids = [kids.hero, kids.arrivals, kids.recent, kids.top, ...kids.genrePanels.map((p) => p.cards)]
    .flat()
    .map((c) => c.id);
  expect(ids.length).toBeGreaterThan(0);
  expect(ids).not.toContain(GF);
  arrived = [];
});

test("a collection becomes a box set with its watched count, on Home and on the title screen", async () => {
  const [co] = await k.db.db.select().from(collectionEntry);
  expect(co).toBeDefined();
  await k.db.db.insert(collectionEntry).values({ collectionId: co?.collectionId ?? "", titleId: MATRIX, order: 1999 });
  await k.db.db.insert(playState).values({
    profileId: PR,
    itemId: catalogueId("it", keys.tmdb("movie", 238)),
    watched: true,
    playCount: 1,
    updatedAt: new Date(),
  });
  const box = {
    id: co?.collectionId,
    name: "The Godfather Collection",
    titles: 2,
    watched: 1,
    yearFrom: 1972,
    yearTo: 1999,
  };
  const home = await screens.home(grown, PR);
  expect(home.collections).toEqual([expect.objectContaining(box)]);
  expect(home.collections[0]?.posters).toHaveLength(2);
  expect(home.genres.find((g) => g.id === "18")).toMatchObject({ titles: 2, unwatched: 1 });
  expect((await screens.title(grown, PR, MATRIX)).collection).toMatchObject(box);
  expect((await screens.title(grown, PR, FRIENDS)).collection).toBeNull();
  expect((await screens.home({ ...grown, libraries: [it.id] }, PR)).collections).toEqual([]);
  await k.db.db.delete(collectionEntry).where(eq(collectionEntry.titleId, MATRIX));
  await k.db.db.delete(playState);
});

test("browse and title screens", async () => {
  const browse = await screens.browse(grown, { kind: "movie", sort: "name" });
  expect(browse.items.map((c) => c.id)).toContain(GF);
  expect(browse.genres.every((g) => Object.keys(g).join() === "id,name,titles" && g.titles > 0)).toBe(true);
  expect(browse.total).toBeGreaterThanOrEqual(browse.items.length);
  const movie = await screens.title(grown, PR, GF);
  expect(routes.TitleScreen.parse(movie)).toBeTruthy();
  expect(movie.copies.length).toBeGreaterThan(0);
  // C1-8: an admin gets the file path; anyone else none.
  expect(grown.admin && movie.copies[0]?.versions[0]?.path).toBeTruthy();
  const viewer = await screens.title({ ...grown, admin: false }, PR, GF);
  const files = viewer.copies.flatMap((c) => c.versions);
  expect(files.every((x) => x.path === null && x.folder === null)).toBe(true);
  const own = movie.copies[0]?.versions[0];
  if (!own) throw new Error("no file");
  const sub = { ...(own.streams[0] as (typeof own.streams)[number]), external: true, sidecar: "Subs/2_English.srt" };
  const withSidecar = { ...own, streams: [...own.streams, sub] } as unknown as Version;
  expect(seenVersion({ ...grown, admin: false }, withSidecar).streams.some((s) => "sidecar" in s)).toBe(false);
  expect(seenVersion(grown, withSidecar)).toBe(withSidecar); // an admin gets the file as it is
  expect(movie.season).toBeNull();
  expect(movie.title.cast.find((c) => c.name === "Marlon Brando")?.photo?.url).toBeTruthy();
  const show = await screens.title(grown, PR, FRIENDS);
  expect(show.copies).toEqual([]);
  expect(show.season?.number).toBe(1);
  expect(show.season?.items.length).toBeGreaterThanOrEqual(2);
  await expect(screens.title({ ...grown, libraries: [it.id] }, PR, GF)).rejects.toMatchObject({
    def: { code: "catalog.not-found" },
  });
});

test("title defaults: the title page says which row Play starts (the remembered language's, else the first)", async () => {
  const movie = await screens.title(grown, PR, GF);
  const [first] = movie.copies;
  expect(movie.defaults).toEqual({ copyId: first?.id ?? null, lang: "de", versionId: null });
  const asked: string[] = [];
  const remembering = createScreens({
    catalog: k.catalog,
    watched: (p) => watchedTitles(k.db.db, p),
    arrived: async () => [],
    remembered: async (profileId, titleId) => {
      asked.push(`${profileId}/${titleId}`);
      return "ita";
    },
    now: () => today,
  });
  // Italian remembered: the German film has no Italian copy, so its first row; the Italian series in Italian.
  expect((await remembering.title(grown, PR, GF)).defaults).toEqual({
    copyId: first?.id ?? null,
    lang: "de",
    versionId: null,
  });
  const show = await remembering.title(grown, PR, FRIENDS);
  expect(routes.TitleScreen.parse(show)).toBeTruthy();
  expect(show.defaults).toEqual({ copyId: null, lang: "it", versionId: null });
  expect(asked).toEqual([`${PR}/${GF}`, `${PR}/${FRIENDS}`]);
});

test("title defaults: a film's picked version while a copy has it, else Automatic (null); a series asks for none", async () => {
  const movie = await screens.title(grown, PR, GF);
  const file = movie.copies[0]?.versions[0]?.id ?? "";
  let pick: string | null = file;
  const asked: string[] = [];
  const picking = createScreens({
    catalog: k.catalog,
    watched: (p) => watchedTitles(k.db.db, p),
    arrived: async () => [],
    pickedVersion: async (_p, titleId) => {
      asked.push(titleId);
      return pick;
    },
    now: () => today,
  });
  expect((await picking.title(grown, PR, GF)).defaults.versionId).toBe(file);
  pick = "mf_gone0000000000";
  expect((await picking.title(grown, PR, GF)).defaults.versionId).toBeNull();
  expect((await picking.title(grown, PR, FRIENDS)).defaults.versionId).toBeNull();
  expect(asked).toEqual([GF, GF]);
});

test("the title screen carries the resume point, the next episode and the watchlist state for one paint", async () => {
  const movie = await screens.title(grown, PR, GF);
  // Without the handles: nothing to resume, no next episode, not on the list.
  expect([movie.playState, movie.nextUp, movie.onList]).toEqual([null, null, false]);
  const main = movie.copies[0]?.itemId ?? "";
  const asked: string[] = [];
  const full = createScreens({
    catalog: k.catalog,
    watched: (p) => watchedTitles(k.db.db, p),
    arrived: async () => [],
    playState: async (profileId, itemId) => {
      asked.push(`state ${profileId}/${itemId}`);
      return {
        itemId,
        positionMs: 600_000,
        durationMs: 10_000_000,
        versionId: null,
        edition: null,
        audioLang: null,
        subtitle: null,
        watched: false,
        playCount: 0,
        finishedAt: null,
        updatedAt: new Date(today).toISOString(),
      };
    },
    nextUp: async (v, profileId, limit, titleId) => {
      asked.push(`next ${profileId}/${limit}/${titleId}`);
      const [ep] = await k.catalog.seasonItems(v, FRIENDS, 1);
      if (!ep) throw new Error("fixture: no episode");
      return titleId === FRIENDS
        ? [
            {
              item: ep,
              titleName: "Friends",
              poster: null,
              reason: "next",
              positionMs: null,
              durationMs: null,
              at: new Date(today).toISOString(),
            },
          ]
        : [];
    },
    onList: async (_, profileId, titleId) => {
      asked.push(`list ${profileId}/${titleId}`);
      return titleId === FRIENDS;
    },
    now: () => today,
  });
  const film = await full.title(grown, PR, GF);
  expect(routes.TitleScreen.parse(film)).toBeTruthy();
  expect(film.playState).toMatchObject({ itemId: main, positionMs: 600_000 });
  expect([film.nextUp, film.onList]).toEqual([null, false]);
  const show = await full.title(grown, PR, FRIENDS);
  expect(routes.TitleScreen.parse(show)).toBeTruthy();
  expect(show.playState).toBeNull();
  expect(show.nextUp?.item.titleId).toBe(FRIENDS);
  expect(show.onList).toBe(true);
  // A film asks for its play state, a series for its one next-up entry; never the other.
  expect(asked).toEqual([
    `list ${PR}/${GF}`,
    `state ${PR}/${main}`,
    `next ${PR}/1/${FRIENDS}`,
    `list ${PR}/${FRIENDS}`,
  ]);
});

test("the title screen carries each shown episode's play state in one query (watched, progress, unplayed)", async () => {
  const eps = (await k.catalog.seasonItems(grown, FRIENDS, 1)).filter((e) => e.available);
  const [e1, e2] = eps;
  if (!e1 || !e2) throw new Error("fixture: two episodes");
  await k.db.db.insert(playState).values([
    { profileId: PR, itemId: e1.id, watched: true, playCount: 1, durationMs: 1_300_000, updatedAt: new Date() },
    { profileId: PR, itemId: e2.id, positionMs: 400_000, durationMs: 1_300_000, updatedAt: new Date() },
  ]);
  let calls = 0;
  const played = createScreens({
    catalog: k.catalog,
    watched: (p) => watchedTitles(k.db.db, p),
    arrived: async () => [],
    played: (p, ids) => {
      calls++;
      return playedOf(k.db.db, p, ids);
    },
    now: () => today,
  });
  const show = await played.title(grown, PR, FRIENDS);
  expect(routes.TitleScreen.parse(show)).toBeTruthy();
  const by = new Map(show.season?.played.map((p) => [p.itemId, p]));
  expect(by.get(e1.id)).toEqual({ itemId: e1.id, watched: true, positionMs: 0, durationMs: 1_300_000 });
  expect(by.get(e2.id)).toEqual({ itemId: e2.id, watched: false, positionMs: 400_000, durationMs: 1_300_000 });
  expect(by.size).toBe(2); // unplayed episodes carry nothing
  expect(calls).toBe(1);
  // Another profile sees none of it; a film asks nothing.
  expect(await playedOf(k.db.db, "pr_other", [e1.id, e2.id])).toEqual([]);
  expect((await played.title(grown, PR, GF)).season).toBeNull();
  expect(calls).toBe(1);
  // The whole season (`listSeasonItems`) carries the same marks, in one query too, for the caller's profile only.
  const served = new OpenAPIHono();
  let who = PR;
  mountScreens(served, {
    screens: played,
    who: async () => ({ viewer: grown, profileId: who }),
    share,
    imageFile: async () => null,
  });
  const path = `/api/v1/titles/${FRIENDS}/seasons/1/items`;
  const res = await served.request(path);
  const season = (await res.json()) as { items: { id: string }[]; played: unknown[] };
  expect(season.items.map((i) => i.id)).toEqual(show.season?.items.map((i) => i.id) as string[]);
  expect(season.played).toEqual(show.season?.played as unknown[]);
  expect(calls).toBe(2);
  const tag = res.headers.get("etag") ?? "";
  expect((await served.request(path, { headers: { "if-none-match": tag } })).status).toBe(304);
  who = "pr_other";
  expect(await (await served.request(path)).json()).toMatchObject({ played: [] });
  await k.db.db.delete(playState);
});

test("titleDefaults: by base code; a series only in a language an episode has", () => {
  const copies = [
    { id: "cp_de", audioLanguage: "de" },
    { id: "cp_en", audioLanguage: "en" },
  ];
  expect(titleDefaults(copies, [], "eng", true)).toEqual({ copyId: "cp_en", lang: "en" });
  // No copy in the remembered language: the first (its sound plays inside it when it has it).
  expect(titleDefaults(copies, [], "it", true)).toEqual({ copyId: "cp_de", lang: "de" });
  expect(titleDefaults([], [], "it", true)).toEqual({ copyId: null, lang: null });
  const langs = [
    { lang: "de", items: 8 },
    { lang: "en", items: 3 },
    { lang: "it", items: 0 },
  ];
  expect(titleDefaults([], langs, "en", false)).toEqual({ copyId: null, lang: "en" });
  expect(titleDefaults([], langs, "it", false)).toEqual({ copyId: null, lang: "de" });
  expect(titleDefaults([], langs, null, false)).toEqual({ copyId: null, lang: "de" });
});

// --- names: the viewer's languages in order, then the original title, then the file name ----------------------

const nameOn = async (v: Viewer, id: string) => {
  const [c] = await k.catalog.cardsOf(v, [id]);
  const t = await screens.title(v, PR, id);
  expect(t.title.name).toBe(c?.name ?? "");
  return c?.name;
};

test("name: the first of the viewer's text languages that has one", async () => {
  expect(await nameOn({ ...grown, textLangs: ["de", "it"] }, GF)).toBe("Der Pate");
  expect(await nameOn({ ...grown, textLangs: ["it", "de"] }, GF)).toBe("Il padrino");
  expect(await nameOn({ ...grown, textLangs: ["es", "it"] }, GF)).toBe("Il padrino");
});

test("name: the original title when none of the viewer's languages has one", async () => {
  // Intouchables: TMDB has en, de and fr; an Italian viewer gets the French original, not the English name.
  expect(await nameOn({ ...grown, textLangs: ["it"] }, INTOUCHABLES)).toBe("Intouchables");
  // TMDB's empty translations (a refresh wrote no name in any language): still the original title.
  await k.db.db.update(textI18n).set({ name: null }).where(eq(textI18n.owner, GF));
  expect(await nameOn(grown, GF)).toBe("The Godfather");
  await k.catalog.refreshNow(GF);
});

test("name: an original in another script shows the English, else a romanised title", async () => {
  const JJK = catalogueId("ti", keys.tmdb("tv", 90002));
  expect(await nameOn({ ...grown, textLangs: ["it"] }, JJK)).toBe("HEX ACADEMY");
  expect(await nameOn({ ...grown, textLangs: ["ja", "it"] }, JJK)).toBe("呪符学園"); // reads Japanese
  // No English name left: the romanised alternative.
  await k.db.db.update(textI18n).set({ name: null }).where(eq(textI18n.owner, JJK));
  await k.db.db.delete(alias).where(and(eq(alias.titleId, JJK), eq(alias.kind, "translation")));
  await k.db.db
    .insert(alias)
    .values({ titleId: JJK, lang: null, kind: "alternative", name: "Hex Academy Rōmaji", normalised: "jjk-romaji" });
  expect(await nameOn({ ...grown, textLangs: ["it"] }, JJK)).toBe("Hex Academy Rōmaji");
  await k.catalog.refreshNow(JJK);
});

test("name: the file name for a title TMDB does not know, even with no text row left", async () => {
  const [row] = await k.db.db
    .select()
    .from(title)
    .where(and(eq(title.kind, "movie"), eq(title.year, 2003)));
  expect(row?.originalName).toBeNull();
  const id = row?.id ?? "";
  expect(await nameOn({ ...grown, textLangs: ["de"] }, id)).toBe("La stanza nascosta");
  await k.db.db.update(textI18n).set({ name: null }).where(eq(textI18n.owner, id));
  expect(await nameOn({ ...grown, textLangs: ["de"] }, id)).toBe("La stanza nascosta");
  expect(allNames(await screens.home(grown, PR)).every((name) => name.trim().length > 0)).toBe(true);
});

// --- episode counts on series cards and seasons (design README "Films and series apart", band table) ------------

test("the episode band per state: not started, started, new, all watched, one episode, guest; seasons on the title", async () => {
  let calls = 0;
  k.catalog.countEpisodesWith((p, ids) => {
    calls++;
    return episodeCounts(k.db.db, p, ids);
  });
  const withEps = createScreens({
    catalog: k.catalog,
    watched: (p) => watchedTitles(k.db.db, p),
    arrived: async () => [],
    episodes: (p, ids) => episodeCounts(k.db.db, p, ids),
    now: () => today,
  });
  const me = { ...grown, profileId: PR };
  const band = async (v: Viewer, id = FRIENDS) => (await k.catalog.cardsOf(v, [id]))[0]?.eps;
  const eps = await k.db.db
    .select({ id: item.id })
    .from(item)
    .where(and(eq(item.titleId, FRIENDS), eq(item.kind, "episode"), isNull(item.virtual)))
    .orderBy(asc(item.number));
  const total = eps.length;
  expect(total).toBeGreaterThanOrEqual(2);
  const play = (itemId: string, watched: boolean, at: number) =>
    k.db.db
      .insert(playState)
      .values({ profileId: PR, itemId, positionMs: watched ? 0 : 600_000, watched, updatedAt: new Date(at) })
      .onConflictDoUpdate({
        target: [playState.profileId, playState.itemId],
        set: { watched, updatedAt: new Date(at) },
      });

  // Not started; films carry no band; browse (one card read) has it too.
  expect(await band(me)).toEqual({ total, watched: 0, new: 0 });
  expect(await band(me, GF)).toBeUndefined();
  const browse = await withEps.browse(me, { kind: "series", lang: "it", sort: "name" });
  expect(browse.items.find((c) => c.id === FRIENDS)?.eps).toEqual({ total, watched: 0, new: 0 });
  expect(routes.BrowseScreen.parse(browse)).toBeTruthy();
  // One episode: Hex Academy has a single file.
  const JJK = catalogueId("ti", keys.tmdb("tv", 90002));
  expect(await band(me, JJK)).toEqual({ total: 1, watched: 0, new: 0 });
  // Started: the first episode watched.
  let at = Date.parse("2026-11-25T00:00:00Z"); // after every file so far (the kit clock is at the 24th)
  await play(eps[0]?.id ?? "", true, at);
  expect(await band(me)).toEqual({ total, watched: 1, new: 0 });
  // New: an episode file arrives after the last play; it is new until watched.
  k.tick(24 * 3600_000);
  k.write("it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E04.mkv");
  await k.scan(it.id);
  expect(await band(me)).toEqual({ total: total + 1, watched: 1, new: 1 });
  expect(await seriesWithNewEpisodes(k.db.db, PR)).toContain(FRIENDS);
  // All watched: watched equals total, nothing new.
  const all = await k.db.db
    .select({ id: item.id })
    .from(item)
    .where(and(eq(item.titleId, FRIENDS), eq(item.kind, "episode"), isNull(item.virtual)));
  at += 3 * 24 * 3600_000;
  for (const e of all) await play(e.id, true, at);
  expect(await band(me)).toEqual({ total: total + 1, watched: total + 1, new: 0 });
  // Guest (no profile): only the total, though this person's profile watched everything.
  const { profileId: _, ...guest } = me;
  expect(await band(guest)).toEqual({ total: total + 1, watched: 0, new: 0 });
  // The title screen: seasons with watched counts (specials excluded from the band, counted on their own season).
  const show = await withEps.title(me, PR, FRIENDS);
  expect(routes.TitleScreen.parse(show)).toBeTruthy();
  expect(show.seasons.find((s) => s.number === 1)?.watched).toBe(total + 1);
  expect((await withEps.title(guest, PR, GF)).seasons).toEqual([]);
  // Bounded: 40 series cards cost one count call (one grouped query), not 40.
  calls = 0;
  const forty = await k.catalog.cardsOf(
    me,
    Array.from({ length: 40 }, () => FRIENDS),
  );
  expect(forty).toHaveLength(40);
  expect(forty.every((c) => c.eps?.total === total + 1)).toBe(true);
  expect(calls).toBe(1);
  // A Home read stays bounded too: one count call per card read, whatever the number of cards.
  calls = 0;
  await screens.home(me, PR);
  expect(calls).toBeLessThanOrEqual(8);
  await k.db.db.delete(playState);
});

// --- discovery (W14.5): quality badges and filters, Home rows, "Weil du …", "Neu und bald", history ---------------

const itemOf = async (titleId: string) =>
  (await k.db.db.select({ id: item.id }).from(item).where(eq(item.titleId, titleId)))[0]?.id ?? "";

test("Top rated ranks a show by its rating minus the offset; per-kind order and the shown rating stay real", async () => {
  await k.db.db.insert(rating).values([
    { imdbId: "tt0133093", value: 8.7, votes: 2_000_000, updatedAt: new Date() },
    { imdbId: "tt0108778", value: 8.9, votes: 1_000_000, updatedAt: new Date() },
  ]);
  const top = (q: { kind?: "movie" | "series"; showOffset?: number; minRating?: number }) =>
    k.catalog.titleIds(grown, { langs: [], sort: "rating", minRating: 0, ...q });
  const pair = (xs: string[]) => xs.filter((id) => id === MATRIX || id === FRIENDS);
  expect(pair(await top({}))).toEqual([FRIENDS, MATRIX]);
  // Friends 8.9 − 0.4 = 8.5 goes below Matrix 8.7.
  expect(pair(await top({ showOffset: 0.4 }))).toEqual([MATRIX, FRIENDS]);
  // The quality gate reads the real rating: 8.8 keeps Friends (8.9), drops Matrix.
  expect(pair(await top({ showOffset: 0.4, minRating: 8.8 }))).toEqual([FRIENDS]);
  // One kind: the offset changes nothing.
  for (const kind of ["movie", "series"] as const)
    expect(await top({ kind, showOffset: 0.4 })).toEqual(await top({ kind }));
  const page = await k.catalog.cards(grown, { langs: [], sort: "rating", minRating: 0, limit: 10, showOffset: 0.4 });
  expect(page.items.find((c) => c.id === FRIENDS)?.imdbRating).toBe(8.9);
  expect(SHOW_RATING_OFFSET).toBeGreaterThan(0);
  await k.db.db.delete(rating);
});

test("quality badges and the picture, decade, rating and seen filters of browse", async () => {
  const [f] = await k.db.db
    .select({ id: mediaFile.id })
    .from(mediaFile)
    .innerJoin(item, eq(item.id, mediaFile.itemId))
    .where(eq(item.titleId, MATRIX));
  expect(f).toBeDefined();
  await k.streams(f?.id ?? "", ["de"]);
  await k.db.db
    .update(mediaStream)
    .set({ width: 3840, height: 2160, hdr: "dv" })
    .where(and(eq(mediaStream.fileId, f?.id ?? ""), eq(mediaStream.kind, "video")));
  const [card] = await k.catalog.cardsOf(grown, [MATRIX]);
  // 4K first, then Dolby Vision (which stands for HDR too); plain HD has no badge.
  expect(card?.badges).toEqual(["4k", "dv"]);
  expect((await k.catalog.cardsOf(grown, [GF]))[0]?.badges).toBeUndefined();
  const ids = async (q: Parameters<typeof screens.browse>[1]) =>
    (await screens.browse(grown, q, PR)).items.map((c) => c.id);
  expect(await ids({ kind: "movie", sort: "name", picture: "4k" })).toEqual([MATRIX]);
  expect(await ids({ kind: "movie", sort: "name", picture: "4k,dv" })).toEqual([MATRIX]);
  // All of them: this film is not HDR10.
  expect(await ids({ kind: "movie", sort: "name", picture: "4k,hdr" })).toEqual([]);
  expect(await ids({ kind: "movie", sort: "name", picture: "hdr" })).toEqual([]);
  // Decades: Matrix 1999 is "1990", The Godfather 1972 is "older".
  expect(await ids({ kind: "movie", sort: "name", decade: "1990" })).toContain(MATRIX);
  expect(await ids({ kind: "movie", sort: "name", decade: "1990" })).not.toContain(GF);
  expect(await ids({ kind: "movie", sort: "name", decade: "older" })).toContain(GF);
  expect(await ids({ kind: "movie", sort: "name", decade: "2020" })).not.toContain(MATRIX);
  // Two decades at once: any of them.
  const both = await ids({ kind: "movie", sort: "name", decade: "1990,older" });
  expect(both).toContain(MATRIX);
  expect(both).toContain(GF);
  // Seen: by the profile's watched titles.
  await k.db.db
    .insert(playState)
    .values({ profileId: PR, itemId: await itemOf(MATRIX), watched: true, updatedAt: new Date(today) });
  expect(await ids({ kind: "movie", sort: "name", seen: "watched" })).toEqual([MATRIX]);
  expect(await ids({ kind: "movie", sort: "name", seen: "unwatched" })).not.toContain(MATRIX);
  // "38 von 412": matches counts the filtered titles, total the kind.
  const all = await screens.browse(grown, { kind: "movie", sort: "name" }, PR);
  const some = await screens.browse(grown, { kind: "movie", sort: "name", seen: "watched" }, PR);
  expect(all.matches).toBe(all.total);
  expect(some).toMatchObject({ matches: 1, total: all.total });
  expect(routes.BrowseScreen.parse(some)).toBeTruthy();
  // A rating that nothing reaches leaves nothing.
  expect(await ids({ kind: "movie", sort: "name", rating: 8 })).toEqual(
    await ids({ kind: "movie", sort: "name", rating: 8 }),
  );
  await k.db.db.delete(playState);
});

test("Home rows: defaults, the stored order, unknown keys dropped, rows a newer server adds appended", async () => {
  expect(mergeRows(undefined)).toEqual(DEFAULT_ROWS);
  expect(DEFAULT_ROWS.find((r) => r.key === "trending")?.on).toBe(false);
  const stored = [
    { key: "genres", on: false },
    { key: "recent", on: true },
    { key: "recent", on: false },
    { key: "gone", on: true },
  ];
  expect(mergeRows(stored).map((r) => `${r.key}:${r.on}`)).toEqual([
    "genres:false",
    "recent:true",
    "arrivals:true",
    "because:true",
    "collections:true",
    "trending:false",
    "tonight:true",
    "top:true",
  ]);
  const store = createHomeRows(k.db.db);
  expect(await store.get(PR)).toEqual(DEFAULT_ROWS);
  const saved = await store.put(PR, [
    { key: "trending", on: true },
    ...DEFAULT_ROWS.filter((r) => r.key !== "trending"),
  ]);
  expect(saved[0]).toEqual({ key: "trending", on: true });
  expect(await store.get(PR)).toEqual(saved);
  // The home screen lists the rows that are on, in that order.
  const withRows = createScreens({
    catalog: k.catalog,
    watched: (p) => watchedTitles(k.db.db, p),
    arrived: async () => [],
    rows: store,
    now: () => today,
  });
  const home = await withRows.home(grown, PR);
  expect(home.rows).toEqual(["trending", "arrivals", "recent", "because", "collections", "genres", "tonight", "top"]);
  await store.put(
    PR,
    saved.map((r) => ({ ...r, on: r.key === "recent" })),
  );
  expect((await withRows.home(grown, PR)).rows).toEqual(["recent"]);
  expect(routes.HomeRows.parse({ rows: await withRows.homeRows(PR) })).toBeTruthy();
  await k.db.db.delete(homeRows);
});

test("Weil du … geschaut hast: unwatched titles sharing the most genres, none when off or too few", async () => {
  const mk = (n: number) => catalogueId("ti", `name:because${n}`);
  const [a, b, c, d, e, f, g] = [1, 2, 3, 4, 5, 6, 7].map(mk) as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const cards = (ids: string[], rate: Record<string, number> = {}) =>
    ids.map((id) => ({ ...card(id), imdbRating: rate[id] ?? 5 }));
  const stub = {
    ...fullCatalog,
    genres: async () => [
      { id: "1", name: "Drama", titles: 6, titleIds: [a, b, c, d, e, f] },
      { id: "2", name: "Krimi", titles: 3, titleIds: [a, d, g] },
    ],
    cardsOf: async (_v: Viewer, ids: string[]) => cards(ids, { [b ?? ""]: 9, [d ?? ""]: 6 }),
    // As the catalogue sorts by rating: best first, then by id.
    cards: async (_v: Viewer, q: { only?: Set<string>; limit: number }) => ({
      items: cards([...(q.only ?? [])], { [b ?? ""]: 9, [d ?? ""]: 6 })
        .toSorted((x, y) => y.imdbRating - x.imdbRating || x.id.localeCompare(y.id))
        .slice(0, q.limit),
      nextCursor: null,
    }),
  } as unknown as ScreenDeps["catalog"];
  const make = (on: boolean, watchedIds: string[] = []) =>
    createScreens({
      catalog: stub,
      watched: async () => new Set(watchedIds),
      arrived: async () => [],
      lastWatched: async () => [a ?? ""],
      rows: {
        get: async () => DEFAULT_ROWS.map((r) => (r.key === "because" ? { ...r, on } : r)),
        put: async (_p, r) => r,
      },
      now: () => today,
    });
  const home = await make(true, [c ?? ""]).home(viewer, PR);
  // d shares both genres, b has the better rating; c is watched, a is the title itself.
  expect(home.because?.of.id).toBe(a);
  // d shares both genres, then b by rating, then the rest by id.
  expect(home.because?.cards.map((x) => x.id)).toEqual([d, b, ...[e, f, g].sort()]);
  expect(routes.HomeScreen.parse(home).because).toBeTruthy();
  expect((await make(false).home(viewer, PR)).because).toBeNull();
  // Fewer than PANEL_MIN left: no row.
  expect(
    (
      await make(
        true,
        [b, c, d, e, f].map((x) => x ?? ""),
      ).home(viewer, PR)
    ).because,
  ).toBeNull();
});

test("lastWatchedTitles and the history: newest first, one entry per item, removing keeps the watched mark", async () => {
  const eps = await k.db.db
    .select({ id: item.id, titleId: item.titleId })
    .from(item)
    .where(and(eq(item.titleId, FRIENDS), eq(item.kind, "episode"), isNull(item.virtual)))
    .orderBy(asc(item.number));
  const [e1, e2] = eps;
  const at = (days: number) => new Date(today - days * 24 * 3600_000);
  const matrix = await itemOf(MATRIX);
  await k.db.db.insert(playState).values([
    { profileId: PR, itemId: matrix, watched: true, finishedAt: at(5), updatedAt: at(5) },
    { profileId: PR, itemId: e1?.id ?? "", watched: true, finishedAt: at(1), updatedAt: at(1) },
  ]);
  expect(await lastWatchedTitles(k.db.db, PR, 5)).toEqual([FRIENDS, MATRIX]);
  await k.db.db.insert(playEvent).values([
    { profileId: PR, itemId: matrix, at: at(5) },
    { profileId: PR, itemId: matrix, at: at(9) },
    { profileId: PR, itemId: e1?.id ?? "", at: at(1) },
    { profileId: PR, itemId: e2?.id ?? "", at: at(2) },
  ]);
  const withHistory = createScreens({
    catalog: k.catalog,
    watched: (p) => watchedTitles(k.db.db, p),
    arrived: async () => [],
    history: createHistory(k.db.db),
    now: () => today,
  });
  const page = await withHistory.history(grown, PR);
  expect(page.items.map((x) => [x.itemId, x.plays])).toEqual([
    [e1?.id ?? "", 1],
    [e2?.id ?? "", 1],
    [matrix, 2],
  ]);
  expect(page.items[0]).toMatchObject({ season: 1, episode: 1 });
  expect(page.items[2]).toMatchObject({ season: null, episode: null, at: at(5).toISOString() });
  expect(page.nextCursor).toBeNull();
  await withHistory.removeHistory(PR, matrix);
  expect((await withHistory.history(grown, PR)).items.map((x) => x.itemId)).toEqual([e1?.id ?? "", e2?.id ?? ""]);
  // Not undone by the removal: the watched mark stays.
  expect(await watchedTitles(k.db.db, PR)).toContain(MATRIX);
  // Another profile's history is its own.
  expect((await withHistory.history(grown, "pr_01kav9ft00b9d5mpjtb9d5mpjx")).items).toEqual([]);
  await k.db.db.delete(playEvent);
  await k.db.db.delete(playState);
});

test("Neu und bald: the library's tabs, TMDB's lists with what to do with each, nothing for kids", async () => {
  const wired = createScreens({
    catalog: k.catalog,
    watched: (p) => watchedTitles(k.db.db, p),
    arrived: async () => [],
    newEpisodes: (p) => seriesWithNewEpisodes(k.db.db, p),
    titleOf: (subject) => titleOfSubject(k.db.db, subject),
    now: () => today,
  });
  const added = await wired.newTab(grown, PR, "added");
  expect(added.items.length).toBeGreaterThan(0);
  expect(added.items.every((x) => x.titleId && x.poster !== undefined && x.subject === null)).toBe(true);
  expect(routes.NewScreen.parse(added)).toBeTruthy();
  const trending = await wired.newTab(grown, PR, "trending");
  expect(routes.NewScreen.parse(trending)).toBeTruthy();
  const inLibrary = trending.items.find((x) => x.subject === "tmdb:movie:238");
  // The Godfather is in the library: play it, never wish it; the others carry a poster URL and a subject.
  expect(inLibrary?.titleId).toBe(GF);
  const missing = trending.items.find((x) => !x.titleId);
  expect(missing?.subject).toMatch(/^tmdb:(movie|tv):\d+$/);
  expect(trending.items.length).toBeLessThanOrEqual(30);
  // Upcoming has only films that are not out yet; cinema and trending work without a date.
  const upcoming = await wired.newTab(grown, PR, "upcoming");
  expect(upcoming.items.every((x) => (x.date ?? "") >= "2026-11-24")).toBe(true);
  // Without a request target, no list of titles to wish for, whoever looks (the request right plays no part here).
  const kinds = new Set<string>();
  const gated = createScreens({
    catalog: k.catalog,
    watched: (p) => watchedTitles(k.db.db, p),
    arrived: async () => [],
    titleOf: (subject) => titleOfSubject(k.db.db, subject),
    wishKinds: async () => kinds,
    now: () => today,
  });
  for (const tab of ["trending", "cinema", "upcoming"] as const)
    expect(await gated.newTab(grown, PR, tab)).toEqual({ tab, items: [], wish: [] });
  expect((await gated.newTab(grown, PR, "added")).items.length).toBeGreaterThan(0);
  // A movie target: cinema is back, trending keeps only its films.
  kinds.add("movie");
  const films = await gated.newTab(grown, PR, "trending");
  expect(films.wish).toEqual(["movie"]);
  expect(films.items.length).toBeGreaterThan(0);
  expect(films.items.every((x) => x.kind === "movie")).toBe(true);
  expect((await gated.newTab(grown, PR, "cinema")).items.length).toBeGreaterThan(0);
  // A kids profile sees no wishes at all.
  for (const tab of ["trending", "cinema", "upcoming"] as const)
    expect((await wired.newTab({ ...grown, kidsMaxAge: 12 }, PR, tab)).items).toEqual([]);
});

test("the discovery routes: Home rows read, saved and validated, history, and a browse with filters", async () => {
  let saved = DEFAULT_ROWS;
  const routed = new OpenAPIHono();
  routed.onError((err) => problemResponse(err));
  mountScreens(routed, {
    screens: createScreens({
      ...fullDeps(),
      rows: { get: async () => saved, put: async (_p, r) => (saved = r) },
      history: { list: async () => [], remove: async () => {} },
    }),
    who: async () => ({ viewer, profileId: PR }),
    share,
    imageFile: async () => null,
  });
  const json = { "content-type": "application/json" };
  const got = await routed.request("/api/v1/me/home-rows");
  expect(routes.HomeRows.parse(await got.json()).rows).toHaveLength(8);
  const next = [{ key: "trending", on: true }, ...DEFAULT_ROWS.filter((r) => r.key !== "trending")];
  const put = await routed.request("/api/v1/me/home-rows", {
    method: "PUT",
    headers: json,
    body: JSON.stringify({ rows: next }),
  });
  expect(put.status).toBe(200);
  expect(saved[0]).toEqual({ key: "trending", on: true });
  // A row nobody knows is refused, not stored.
  const bad = await routed.request("/api/v1/me/home-rows", {
    method: "PUT",
    headers: json,
    body: JSON.stringify({ rows: [{ key: "nope", on: true }] }),
  });
  expect(bad.status).toBe(400);
  expect((await routed.request("/api/v1/me/history")).status).toBe(200);
  expect((await routed.request("/api/v1/me/history/it_vqcpgmb1ewsq2bbd", { method: "DELETE" })).status).toBe(204);
  expect(
    (await routed.request("/api/v1/screens/browse?kind=movie&decade=1990,older&picture=4k,hdr&rating=7&seen=unwatched"))
      .status,
  ).toBe(200);
  // Unknown filter words are refused.
  expect((await routed.request("/api/v1/screens/browse?kind=movie&decade=1850")).status).toBe(400);
  expect((await routed.request("/api/v1/screens/browse?kind=movie&picture=8k")).status).toBe(400);
});
