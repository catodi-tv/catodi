// video.screens (spec.md): home, browse and title, composed from the catalogue handle, the profile's watched titles
// and the person's arrived requests, plus the mount that adds ETags and serves the signed image URLs. index.ts wires
// it into the module.
import { catalog as catalogRoutes, playback, screens as routes } from "@catodi/contract";
import { Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import * as lang from "@catodi/lang";
import type { Share } from "@catodi/share";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { etag } from "hono/etag";
import type { z } from "zod";
import { type Card, type Catalog, type Chips, catalogErrors, item, seenCopy, type Viewer } from "../catalog/index.ts";
import type { EpisodeCounts } from "../state/counts.ts";
import { playState } from "../state/schema.ts";
import type { Played } from "./history.ts";
import type { HomeRow, RowKey } from "./rows.ts";
import { DEFAULT_ROWS } from "./rows.ts";
import { pickTop, type TopMode } from "./top.ts";

export type HomeScreen = z.infer<typeof routes.HomeScreen>;
type Hero = z.infer<typeof routes.Hero>;
type NextUp = z.infer<typeof playback.NextUp>;
export type BrowseScreen = z.infer<typeof routes.BrowseScreen>;
export type NewScreen = z.infer<typeof routes.NewScreen>;
export type NewEntry = z.infer<typeof routes.NewEntry>;
export type HistoryEntry = z.infer<typeof routes.HistoryEntry>;
export type TitleScreen = z.infer<typeof routes.TitleScreen>;
type BoxSet = z.infer<typeof routes.BoxSet>;

export const HERO = 3;
export const CONTINUE = 20;
/**
 * The newest titles the hero and the spotlight choose from, once in the viewer's languages and once in any language
 * (the last tier), next to the well-rated ones.
 */
export const POOL = 100;
const RATED_POOL = 50;
/** Added this many days ago or less: "Neu". */
export const NEW_DAYS = 30;
/** An IMDb rating from here on is "Gut bewertet". */
export const GOOD = 7;
/** The day's hero is HERO of this many best-scored titles, shuffled per day and profile. */
export const SHORTLIST = 9;
/** The newest continue entry leads the hero when it was watched this many days ago or less (and has a backdrop). */
export const CONTINUE_HERO_DAYS = 3;
export const ROW_CARDS = 20;
export const PAGE = 60;
/** Episodes on the title screen; the rest of a long season (absolute-numbered shows) comes from `listSeasonItems`. */
export const SEASON_ITEMS = 60;
export const ARRIVALS = 10;
export const ARRIVAL_DAYS = 14;
export const GENRES = 24;
export const TOP = 10;
/**
 * Subtracted from a show's IMDb rating when the Top rated row ranks movies and shows together (cards keep the real
 * rating). IMDb datasets of 30 Nov 2026, numVotes >= 25,000, the 250 best of each: movies mean 8.39 / median 8.3,
 * series + miniseries (series-level) 8.74 / 8.7, so +0.35 / +0.4; at >= 10,000 votes +0.29 / +0.3; top 1000 +0.12 /
 * +0.1. The unrounded Top 250 mean difference (0.347) is used as 0.35; IMDb ratings move in 0.1 steps, so a half step
 * means a show and a movie never tie on the adjusted score (spec.md `top`; the one-off script and numbers are outside
 * the repo).
 */
export const SHOW_RATING_OFFSET = 0.35;
export const PANELS = 2;
/** "Weil du … geschaut hast" picks one of the profile's last titles watched, a different one each day. */
export const BECAUSE_FROM = 5;
export const NEW_ENTRIES = 30;
export const HISTORY_PAGE = 50;
/** The panels rotate daily through this many of the biggest genres. */
export const PANEL_POOL = 8;
/** A panel with fewer cards left (after recently added and top 10) is not shown. */
export const PANEL_MIN = 4;
export const BOXSETS = 20;
const FAN = 3;
const DAY = 24 * 3600_000;
const EPISODE_OVERVIEW = 200;
const OVERVIEW = 300;
/** Cards a row may lose to the slots above it (each title once on Home). */
const ABOVE = CONTINUE + HERO + ARRIVALS + ROW_CARDS + 1;

/** Cut at a word boundary, ellipsis included in the limit. */
export function cut(s: string | null, max = OVERVIEW): string | null {
  if (s === null || s.length <= max) return s;
  const head = s.slice(0, max - 1);
  const space = head.lastIndexOf(" ");
  return `${(space > max / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

/** The chips to show and the filter they mean: `lang` absent is the profile's selection; all on is no filter. */
export function chipFilter(chips: Chips, lang: string | undefined): { chips: Chips; langs: string[] } {
  const selected = lang ? lang.split(",") : chips.selected;
  const all = chips.langs.every((l) => selected.includes(l));
  return { chips: { langs: chips.langs, selected }, langs: all ? [] : selected };
}

/** Today's panels: `count` of the pool, starting at the day's place in it, so each day shows another pair. */
export function rotate<T>(pool: T[], day: number, count = PANELS): T[] {
  if (pool.length <= count) return pool;
  return Array.from({ length: count }, (_, i) => pool[(day + i) % pool.length] as T);
}

/**
 * Device class from the User-Agent, for image widths (catalog: backdrops 780 on phones, else 1280).
 * ponytail: a naive sniff; read the session's device platform once core/identity hands it out.
 */
export function deviceClass(ua: string | undefined): Viewer["device"] {
  const s = ua ?? "";
  if (/Web0S|webOS|Tizen|SMART-TV|SmartTV|Android TV|AFT[A-Z]|BRAVIA|CrKey/i.test(s)) return "tv";
  if (/iPad|Tablet/i.test(s)) return "tablet";
  if (/iPhone|Android.*Mobile|okhttp|CFNetwork/i.test(s)) return "phone";
  return "web";
}

/** The years a decade chip means (DeskFilters "Jahrzehnt"); "older" is everything before 1990. */
const DECADES: Record<string, [from: number, to: number]> = {
  "2020": [2020, 9999],
  "2010": [2010, 2019],
  "2000": [2000, 2009],
  "1990": [1990, 1999],
  older: [0, 1989],
};

const ALL_TIME: TopMode = { mode: "all", year: null };
/** No viewer's limits: only for the day's top 10 set, which each Home narrows to its viewer's titles. */
const EVERYONE: Viewer = {
  personId: "",
  libraries: null,
  kidsMaxAge: null,
  textLangs: ["en"],
  audioLangs: [],
  chips: [],
  country: "US",
  device: "web",
};

/** A number per day, profile and title: the day's order of the hero shortlist. */
const daily = (day: number, profileId: string, id: string) =>
  Number(BigInt(Bun.hash(`${day}:${profileId}:${id}`)) % 1_000_000_007n);

type Reads = Pick<
  Catalog,
  | "cards"
  | "titleIds"
  | "backdrops"
  | "recent"
  | "cardsOf"
  | "title"
  | "seasonItems"
  | "movieCopies"
  | "chips"
  | "genres"
  | "collections"
  | "coverage"
  | "tmdb"
  | "imageBase"
> &
  Partial<Pick<Catalog, "shared">>;

export type ScreenDeps = {
  catalog: Reads;
  /** Titles the profile has watched in full (smartlists `watchedTitles`). */
  watched: (profileId: string) => Promise<Set<string>>;
  /** Titles the person's requests brought since then, newest first (core/requests `arrived`). */
  arrived: (personId: string, since: Date) => Promise<string[]>;
  /** Continue watching, newest first (video.state `nextUp`); absent: none. */
  nextUp?: (v: Viewer, profileId: string, limit: number, titleId?: string) => Promise<NextUp[]>;
  /** Series with episodes added since the profile last watched one (`seriesWithNewEpisodes`); absent: none. */
  newEpisodes?: (profileId: string) => Promise<Set<string>>;
  /** Episode counts per series and season (video.state `episodeCounts`); absent: every season shows 0 watched. */
  episodes?: (profileId: string | null, titleIds: string[]) => Promise<Map<string, EpisodeCounts>>;
  /** The date each title counts by for the top 10, by today (YYYY-MM-DD; lookups `releaseDates`); absent: all time. */
  released?: (today: string) => Promise<Map<string, string>>;
  /** The titles the profile watched last, newest first (`lastWatched`); absent: none. */
  lastWatched?: (profileId: string, limit: number) => Promise<string[]>;
  /** The title a TMDB subject (`tmdb:movie:603`) is in the library as; absent: none is. */
  titleOf?: (subject: string) => Promise<string | null>;
  /** The kinds an enabled request target takes (core/requests `wishKinds`); absent: every kind. */
  wishKinds?: () => Promise<ReadonlySet<string>>;
  /** The profile's Home rows (`createHomeRows`); absent: the defaults, nothing saved. */
  rows?: {
    get: (profileId: string) => Promise<HomeRow[]>;
    put: (profileId: string, rows: HomeRow[]) => Promise<HomeRow[]>;
  };
  /** The finished plays (`createHistory`); absent: none. */
  history?: {
    list: (profileId: string, offset: number, limit: number) => Promise<Played[]>;
    remove: (profileId: string, itemId: string) => Promise<void>;
  };
  /** The title's remembered sound for the profile (video.state `remembered`); absent: none. */
  remembered?: (profileId: string, titleId: string) => Promise<string | null>;
  /** The version the profile picked for a film (video.state `pickedVersion`); absent: always Automatic. */
  pickedVersion?: (profileId: string, titleId: string) => Promise<string | null>;
  /** An item's play state for the profile (video.state `get`); absent: the title screen carries none. */
  playState?: (profileId: string, itemId: string) => Promise<z.infer<typeof playback.PlayState>>;
  /** The profile's play state of these items, only those with one (`playedOf`); absent: every episode unplayed. */
  played?: (profileId: string, itemIds: string[]) => Promise<EpisodePlayed[]>;
  /** Whether a title is on the profile's watchlist (video.lists `onWatchlist`); absent: never. */
  onList?: (v: Viewer, profileId: string, titleId: string) => Promise<boolean>;
  now?: () => number;
};

/**
 * What Play starts on a title page while no language row is tapped (video.state "Track memory" 1.): the remembered
 * language's copy (a film) or language (a series, when an episode has it), else the first; null: nothing to play.
 */
export function titleDefaults(
  copies: { id: string; audioLanguage: string | null }[],
  languages: { lang: string; items: number }[],
  remembered: string | null,
  movie: boolean,
): { copyId: string | null; lang: string | null } {
  const same = (l: string | null) => !!remembered && lang.baseCode(l) === lang.baseCode(remembered);
  if (movie) {
    const c = copies.find((x) => same(x.audioLanguage)) ?? copies[0];
    return { copyId: c?.id ?? null, lang: c?.audioLanguage ?? null };
  }
  const here = languages.filter((l) => l.items > 0);
  return { copyId: null, lang: (here.find((l) => same(l.lang)) ?? here[0])?.lang ?? null };
}

type EpisodePlayed = NonNullable<TitleScreen["season"]>["played"][number];

/** One query for a title screen's episode row or a whole season. */
export async function playedOf(d: Db["db"], profileId: string, itemIds: string[]): Promise<EpisodePlayed[]> {
  if (!itemIds.length) return [];
  return d
    .select({
      itemId: playState.itemId,
      watched: playState.watched,
      positionMs: playState.positionMs,
      durationMs: playState.durationMs,
    })
    .from(playState)
    .where(and(eq(playState.profileId, profileId), inArray(playState.itemId, itemIds)));
}

/**
 * Series whose newest episode file arrived after the profile last played any of its episodes ("Neue Folgen").
 * Episodes TMDB knew before their file came count from the file (the catalogue moves `addedAt` then).
 */
export async function seriesWithNewEpisodes(d: Db["db"], profileId: string): Promise<Set<string>> {
  const rows = await d
    .select({ id: item.titleId })
    .from(item)
    .leftJoin(playState, and(eq(playState.itemId, item.id), eq(playState.profileId, profileId)))
    .where(and(eq(item.kind, "episode"), isNull(item.virtual)))
    .groupBy(item.titleId)
    .having(sql`max(${playState.updatedAt}) is not null and max(${item.addedAt}) > max(${playState.updatedAt})`);
  return new Set(rows.map((r) => r.id));
}

export function createScreens(deps: ScreenDeps) {
  const { catalog, watched } = deps;
  const now = deps.now ?? Date.now;
  const nextUp = deps.nextUp ?? (async () => []);
  const newEpisodes = deps.newEpisodes ?? (async () => new Set<string>());
  const lastWatched = deps.lastWatched ?? (async () => []);
  const rows = deps.rows ?? { get: async () => DEFAULT_ROWS, put: async (_: string, r: HomeRow[]) => r };

  /**
   * The day's top 10 mode and the titles in it, from every rated title (no viewer's limits: each Home narrows the
   * set to what its viewer sees), prepared once per date and kept in memory.
   * ponytail: titles added during the day join the day's set tomorrow.
   */
  let day: { date: string; pick: Promise<{ mode: TopMode; ids: Set<string> }> } | null = null;
  /** A tab's entries; the TMDB tabs list only titles of the kinds in `wish` (owner: no list of titles nobody can get). */
  async function newItems(
    v: Viewer,
    profileId: string,
    tab: z.infer<typeof routes.NewTab>,
    wish: readonly string[],
  ): Promise<Omit<NewScreen, "wish">> {
    const entryOf = (c: Card, extra: Partial<NewEntry> = {}): NewEntry => ({
      kind: c.kind,
      name: c.name,
      year: c.year,
      poster: c.poster,
      posterUrl: null,
      subject: null,
      titleId: c.id,
      date: null,
      missingLang: null,
      newEpisodes: 0,
      ...extra,
    });
    if (tab === "episodes") {
      const ids = [...(await newEpisodes(profileId))];
      const cards = await catalog.cardsOf(v, ids);
      return { tab, items: cards.slice(0, NEW_ENTRIES).map((c) => entryOf(c, { newEpisodes: c.eps?.new ?? 0 })) };
    }
    if (tab === "added") {
      const cards = await catalog.recent(v, v.chips, NEW_ENTRIES);
      return { tab, items: cards.map((c) => entryOf(c, { date: c.addedAt.slice(0, 10) })) };
    }
    // The TMDB tabs offer wishes: a kids profile and a server without TMDB get none.
    const tmdb = catalog.tmdb;
    if (!tmdb || v.kidsMaxAge !== null) return { tab, items: [] };
    // Titles the library lacks show only where a wish can go (owner): cinema and upcoming are films.
    const wants = (k: "movie" | "series") => wish.includes(k);
    if (!wants("movie") && (tab !== "trending" || !wants("series"))) return { tab, items: [] };
    const l = v.textLangs[0] ?? "en";
    const day = new Date(now()).toISOString().slice(0, 10);
    const hits =
      tab === "cinema"
        ? (await tmdb.list("movie/now_playing", l, v.country)).map((h) => ({ h, k: "movie" as const }))
        : tab === "upcoming"
          ? (await tmdb.list("movie/upcoming", l, v.country))
              .filter((h) => (h.release_date ?? "") >= day)
              .map((h) => ({ h, k: "movie" as const }))
          : (
              await Promise.all([
                tmdb.list("trending/movie/week", l).then((r) => r.map((h) => ({ h, k: "movie" as const }))),
                tmdb.list("trending/tv/week", l).then((r) => r.map((h) => ({ h, k: "series" as const }))),
              ])
            )
              .flat()
              .filter((x) => wants(x.k))
              .toSorted((a, b) => (b.h.popularity ?? 0) - (a.h.popularity ?? 0));
    const wanted = hits
      .slice(0, NEW_ENTRIES)
      .map(({ h, k }) => ({ h, k, subject: `tmdb:${k === "movie" ? "movie" : "tv"}:${h.id}` }));
    const ids = await Promise.all(wanted.map((x) => deps.titleOf?.(x.subject) ?? null));
    const cards = new Map(
      (
        await catalog.cardsOf(
          v,
          ids.flatMap((id) => id ?? []),
        )
      ).map((c) => [c.id, c]),
    );
    return {
      tab,
      items: wanted.map(({ h, k, subject }, i): NewEntry => {
        const own = cards.get(ids[i] ?? "");
        // In the library, but with no copy in the viewer's first language: offer that wish, not "Wünschen".
        const first = v.audioLangs[0];
        const missing = own && first && !own.langs.includes(first) && own.moreLangs === 0 ? first : null;
        return {
          kind: k,
          name: own?.name ?? h.title ?? h.name ?? h.original_title ?? h.original_name ?? "",
          year: own?.year ?? (Number((h.release_date ?? h.first_air_date ?? "").slice(0, 4)) || null),
          poster: own?.poster ?? null,
          posterUrl: h.poster_path && catalog.imageBase ? `${catalog.imageBase}/w342${h.poster_path}` : null,
          subject,
          titleId: ids[i] ?? null,
          date: tab === "trending" ? null : (h.release_date ?? null),
          missingLang: missing,
          newEpisodes: 0,
        };
      }),
    };
  }

  function topOfDay(date: string) {
    if (day?.date === date) return day.pick;
    const pick = (async () => {
      if (!deps.released) return { mode: ALL_TIME, ids: new Set<string>() };
      const [ids, dates] = await Promise.all([
        catalog.titleIds(EVERYONE, { langs: [], sort: "rating", minRating: 0, showOffset: SHOW_RATING_OFFSET }),
        deps.released(date),
      ]);
      const p = pickTop(
        ids.map((id) => ({ id, date: dates.get(id) ?? null })),
        date,
        PANEL_MIN,
      );
      return { mode: p.mode, ids: new Set(p.ids) };
    })();
    pick.catch(() => {
      if (day?.pick === pick) day = null;
    });
    day = { date, pick };
    return pick;
  }

  /** Collections as box sets: their counts, years and first posters, from one card read. */
  async function boxSets(v: Viewer, seen: Set<string>, list: { id: string; name: string; titleIds: string[] }[]) {
    const cards = new Map(
      (await catalog.cardsOf(v, [...new Set(list.flatMap((c) => c.titleIds))])).map((c) => [c.id, c]),
    );
    return list.map((c): BoxSet => {
      const own = c.titleIds.flatMap((id) => cards.get(id) ?? []);
      const years = own.flatMap((x) => x.year ?? []);
      return {
        id: c.id,
        name: c.name,
        titles: c.titleIds.length,
        watched: c.titleIds.filter((id) => seen.has(id)).length,
        yearFrom: years.length ? Math.min(...years) : null,
        yearTo: years.length ? Math.max(...years) : null,
        posters: own.flatMap((x) => x.poster ?? []).slice(0, FAN),
      };
    });
  }

  return {
    /**
     * Home in sections (spec.md). Each title shows once: the slots are filled in order (continue, hero, arrivals,
     * recent, tonight, top, genre panels) and every later slot leaves out what an earlier one shows. The one
     * exception: a continue hero is also in the continue row.
     */
    async home(viewer: Viewer, profileId: string, lang?: string): Promise<HomeScreen> {
      // One read of the titles for every row below.
      const v = catalog.shared?.(viewer) ?? viewer;
      const { chips, langs } = chipFilter(await catalog.chips(v), lang);
      const own = langs.length ? langs : v.audioLangs;
      const time = now();
      const today = Math.floor(time / DAY);
      const date = new Date(time).toISOString().slice(0, 10);
      const [
        recentAll,
        ownPool,
        anyPool,
        rated,
        ownIds,
        genres,
        collections,
        seen,
        arrivedIds,
        topAll,
        topIds,
        dayTop,
        next,
        rowList,
        last,
      ] = await Promise.all([
        catalog.recent(v, langs, ROW_CARDS + ABOVE),
        catalog.recent(v, own, POOL),
        catalog.recent(v, [], POOL),
        catalog.cards(v, { langs: [], sort: "rating", minRating: GOOD, limit: RATED_POOL }),
        catalog.titleIds(v, { langs: own, sort: "added" }),
        catalog.genres(v, { langs }),
        catalog.collections(v),
        watched(profileId),
        deps.arrived(v.personId, new Date(now() - ARRIVAL_DAYS * DAY)),
        catalog.cards(v, {
          langs: own,
          sort: "rating",
          minRating: 0,
          limit: TOP + ABOVE,
          showOffset: SHOW_RATING_OFFSET,
        }),
        catalog.titleIds(v, { langs: own, sort: "rating", minRating: 0, showOffset: SHOW_RATING_OFFSET }),
        topOfDay(date),
        nextUp(v, profileId, CONTINUE * 2),
        rows.get(profileId),
        lastWatched(profileId, BECAUSE_FROM),
      ]);

      // Continue watching: one entry per title (the newest). The entry that leads the hero stays in the row too (V23,
      // owner 1 Dec 2026): a title vanishing from the row while it is the hero confused people.
      const once = new Set<string>();
      const cont = next.filter((e) => !once.has(e.item.titleId) && once.add(e.item.titleId)).slice(0, CONTINUE);
      const inCont = new Set(cont.map((e) => e.item.titleId));

      // The hero and the spotlight choose from unwatched titles with a backdrop that continue does not show. The pool
      // reads the viewer's languages on their own, so one language filling the newest titles cannot crowd them out.
      // topAll (the viewer's languages by rating) is the own-language half of the rated pool.
      const pool = [...ownPool, ...anyPool];
      const addedAt = new Map(pool.map((c) => [c.id, Date.parse(c.addedAt)]));
      const candidates = [
        ...new Map(
          [...pool.map(({ addedAt: _, ...c }) => c), ...topAll.items, ...rated.items].map((c) => [c.id, c]),
        ).values(),
      ].filter((c) => !seen.has(c.id) && !inCont.has(c.id));
      const art = await catalog.backdrops(v, [...candidates.map((c) => c.id), ...cont.map((e) => e.item.titleId)]);
      const inOwn = new Set(ownIds);
      const age = (id: string) => (today * DAY - (addedAt.get(id) ?? Number.NEGATIVE_INFINITY)) / DAY;
      const isNew = (c: Card) => age(c.id) <= NEW_DAYS;
      const isGood = (c: Card) => (c.imdbRating ?? 0) >= GOOD;
      const score = (c: Card) => (c.imdbRating ?? 0) / 10 + Math.max(0, 1 - age(c.id) / NEW_DAYS);
      const withArt = candidates.filter((c) => art.has(c.id));
      const tier =
        [
          withArt.filter((c) => inOwn.has(c.id) && (isNew(c) || isGood(c))),
          withArt.filter((c) => inOwn.has(c.id)),
          withArt,
        ].find((t) => t.length) ?? [];
      const byScore = (a: Card, b: Card) => score(b) - score(a) || a.id.localeCompare(b.id);
      // Hero slot 1: the newest continue entry, when it was watched in the last few days and has a backdrop.
      const first = cont[0];
      const lead =
        first && art.has(first.item.titleId) && time - Date.parse(first.at) <= CONTINUE_HERO_DAYS * DAY
          ? (await catalog.cardsOf(v, [first.item.titleId]))[0]
          : undefined;
      // The day's discovery picks fill the slots left.
      const picks = tier
        .toSorted(byScore)
        .slice(0, SHORTLIST)
        .toSorted((a, b) => daily(today, profileId, a.id) - daily(today, profileId, b.id))
        .slice(0, HERO - (lead ? 1 : 0))
        .toSorted(byScore);

      // A continue card. Art order: the episode still, the backdrop, the poster; never the frame at the resume point
      // (owner, 13 Dec: a 480 px frame looked blurry beside the not-started cards' art).
      const asCard = (e: NextUp) => {
        const wide = e.item.still ?? art.get(e.item.titleId);
        return {
          ...e,
          item: { ...e.item, overview: cut(e.item.overview, EPISODE_OVERVIEW) },
          art: wide ?? e.poster,
          nobd: !wide,
        };
      };
      const heroOf = async (c: Card, reason: Hero["reason"], resume: NextUp | null = null): Promise<Hero> => {
        const t = await catalog.title(v, c.id);
        const backdrop = art.get(c.id) ?? null;
        // The resume entry is a continue card: the TV's row shows it with its art and its cut overview.
        const r = resume && asCard(resume);
        return { ...c, backdrop, logo: t?.logo ?? null, overview: cut(t?.overview ?? null), reason, resume: r };
      };
      const discovery = () =>
        Promise.all(picks.map((c) => heroOf(c, isNew(c) ? "new" : isGood(c) ? "rated" : "unwatched")));
      let hero: Hero[];
      if (lead && first) hero = [await heroOf(lead, "continue", first), ...(await discovery())];
      else if (picks.length) hero = await discovery();
      else if (first) {
        // Last fallback: the newest continue entry.
        const [c] = await catalog.cardsOf(v, [first.item.titleId]);
        hero = c ? [await heroOf(c, "continue", first)] : [];
      } else hero = [];
      const shown = new Set([...cont.map((e) => e.item.titleId), ...hero.map((h) => h.id)]);

      const arrivalIds = arrivedIds.filter((id) => !shown.has(id)).slice(0, ARRIVALS);
      const biggest = genres.toSorted((a, b) => b.titles - a.titles || a.name.localeCompare(b.name)).slice(0, GENRES);
      // One card read for the tiles' posters (the first few titles of each genre) and the arrivals.
      const cards = new Map(
        (
          await catalog.cardsOf(v, [...new Set([...biggest.flatMap((g) => g.titleIds.slice(0, FAN)), ...arrivalIds])])
        ).map((c) => [c.id, c]),
      );
      const cardsOf = (ids: string[]) => ids.flatMap((id) => cards.get(id) ?? []);
      const arrivals = cardsOf(arrivalIds);
      for (const c of arrivals) shown.add(c.id);
      const recent = recentAll.filter((c) => !shown.has(c.id)).slice(0, ROW_CARDS);
      for (const c of recent) shown.add(c.id);
      // Nothing to continue: the TV lands on the first recently added card, so its stage comes with the screen.
      const lands = !first && recent[0] ? await catalog.title(v, recent[0].id) : null;
      const landing = lands
        ? { id: lands.id, backdrop: lands.backdrop ?? null, overview: cut(lands.overview ?? null) }
        : null;

      // A row the profile switched off is not filled, so its titles stay free for the rows below.
      const on = (key: RowKey) => rowList.some((r) => r.key === key && r.on);
      // Für heute Abend: the best-rated unwatched title in the viewer's languages left.
      const best = on("tonight")
        ? withArt
            .filter((c) => inOwn.has(c.id) && !shown.has(c.id))
            .toSorted((a, b) => (b.imdbRating ?? 0) - (a.imdbRating ?? 0) || byScore(a, b))[0]
        : undefined;
      const tonight = best ? await heroOf(best, isGood(best) ? "rated" : isNew(best) ? "new" : "unwatched") : null;
      if (tonight) shown.add(tonight.id);
      // Top 10: the day's mode (top.ts), narrowed to what this viewer sees, by rating. Too few left: all time.
      const inDay = topIds.filter((id) => !shown.has(id) && dayTop.ids.has(id));
      const topMode = dayTop.mode.mode !== "all" && inDay.length >= PANEL_MIN ? dayTop.mode : ALL_TIME;
      const top = !on("top")
        ? []
        : topMode.mode === "all"
          ? topAll.items.filter((c) => !shown.has(c.id)).slice(0, TOP)
          : await catalog.cardsOf(v, inDay.slice(0, TOP));
      for (const c of top) shown.add(c.id);

      // Weil du … geschaut hast: unwatched titles sharing the most genres with one of the last titles watched.
      const base = last[today % Math.max(1, last.length)];
      let because: HomeScreen["because"] = null;
      if (base && on("because")) {
        const mine = genres.filter((g) => g.titleIds.includes(base));
        const shared = new Map<string, number>();
        for (const g of mine) for (const id of g.titleIds) shared.set(id, (shared.get(id) ?? 0) + 1);
        const ids = [...shared.keys()].filter((id) => id !== base && !seen.has(id) && !shown.has(id));
        // Most genres in common first, then by rating: cards only for the ROW_CARDS shown, one page per tier.
        const tiers = Map.groupBy(ids, (id) => shared.get(id) ?? 0);
        const [[of], cards] = await Promise.all([
          catalog.cardsOf(v, [base]),
          (async () => {
            const out: Card[] = [];
            for (const n of [...tiers.keys()].sort((a, b) => b - a)) {
              if (out.length >= ROW_CARDS) break;
              const only = new Set(tiers.get(n));
              const page = await catalog.cards(v, { langs: [], sort: "rating", only, limit: ROW_CARDS - out.length });
              out.push(...page.items);
            }
            return out;
          })(),
        ]);
        if (of && of.id === base && cards.length >= PANEL_MIN) {
          because = { of: { id: of.id, name: of.name }, cards };
          for (const c of cards) shown.add(c.id);
        }
      }

      const panels = rotate(biggest.slice(0, PANEL_POOL), today).map((g) => ({
        g,
        ids: g.titleIds.filter((id) => !shown.has(id)).slice(0, ROW_CARDS),
      }));
      const panelCards = new Map(
        (await catalog.cardsOf(v, [...new Set(panels.flatMap((p) => p.ids))])).map((c) => [c.id, c]),
      );
      const unwatched = (ids: string[]) => ids.filter((id) => !seen.has(id)).length;
      const genrePanels = panels
        .map(({ g, ids }) => ({
          id: g.id,
          name: g.name,
          titles: g.titles,
          unwatched: unwatched(g.titleIds),
          cards: ids.flatMap((id) => panelCards.get(id) ?? []),
        }))
        .filter((p) => p.cards.length >= PANEL_MIN);
      for (const p of genrePanels) for (const c of p.cards) shown.add(c.id);

      return {
        chips,
        rows: rowList.filter((r) => r.on).map((r) => r.key),
        because,
        continue: cont.map(asCard),
        hero,
        arrivals,
        recent,
        landing,
        tonight,
        genres: biggest.map((g) => ({
          id: g.id,
          name: g.name,
          titles: g.titles,
          unwatched: unwatched(g.titleIds),
          poster: cardsOf(g.titleIds.slice(0, FAN)).find((c) => c.poster)?.poster ?? null,
        })),
        top,
        topMode,
        genrePanels,
        // ponytail: box sets ignore the chips (a card lists at most 3 languages); filter in the catalogue if people
        // miss it.
        collections: await boxSets(v, seen, collections.slice(0, BOXSETS)),
      };
    },

    async browse(
      v: Viewer,
      q: {
        kind: "movie" | "series";
        lang?: string;
        genre?: string;
        sort: "added" | "name" | "year" | "rating";
        decade?: string;
        rating?: number;
        picture?: string;
        seen?: "unwatched" | "watched";
        cursor?: string;
      },
      profileId?: string,
    ): Promise<BrowseScreen> {
      const { chips, langs } = chipFilter(await catalog.chips(v), q.lang);
      const w = q.seen && profileId ? await watched(profileId) : undefined;
      const filter = {
        kind: q.kind,
        langs,
        genre: q.genre,
        yearRanges: q.decade?.split(",").flatMap((d) => (DECADES[d] ? [DECADES[d]] : [])),
        minRating: q.rating,
        picture: q.picture?.split(",") as ("4k" | "hdr" | "dv")[] | undefined,
        exclude: q.seen === "unwatched" ? w : undefined,
        only: q.seen === "watched" ? (w ?? new Set<string>()) : undefined,
      };
      const filtered = !!(q.genre || q.decade || q.rating || q.picture || q.seen);
      // The TV's genre rail counts titles in the chips' languages (board TvBrowse).
      const [genres, all, matching, page] = await Promise.all([
        catalog.genres(v, { kind: q.kind, langs }),
        catalog.titleIds(v, { kind: q.kind, langs, sort: q.sort }),
        filtered ? catalog.titleIds(v, { ...filter, sort: q.sort }) : null,
        // The default order puts titles without a poster last: a household's first look at Movies shows artwork.
        catalog.cards(v, { ...filter, sort: q.sort, artFirst: q.sort === "added", cursor: q.cursor, limit: PAGE }),
      ]);
      return {
        chips,
        genres: genres.map(({ id, name, titles }) => ({ id, name, titles })),
        total: all.length,
        matches: matching ? matching.length : all.length,
        items: page.items,
        nextCursor: page.nextCursor,
      };
    },

    homeRows: (profileId: string) => rows.get(profileId),
    putHomeRows: (profileId: string, list: HomeRow[]) => rows.put(profileId, list),

    /** "Neu und bald": the library's own tabs and TMDB's lists, each entry saying what to do with it, and the kinds a request target takes. */
    async newTab(v: Viewer, profileId: string, tab: z.infer<typeof routes.NewTab>): Promise<NewScreen> {
      const kinds = await deps.wishKinds?.();
      const wish = (["movie", "series"] as const).filter((k) => !kinds || kinds.has(k));
      return { ...(await newItems(v, profileId, tab, wish)), wish };
    },

    async history(v: Viewer, profileId: string, cursor?: string) {
      const offset = Math.max(0, Number(cursor) || 0);
      const played = (await deps.history?.list(profileId, offset, HISTORY_PAGE + 1)) ?? [];
      const page = played.slice(0, HISTORY_PAGE);
      const cards = new Map((await catalog.cardsOf(v, [...new Set(page.map((p) => p.titleId))])).map((c) => [c.id, c]));
      return {
        items: page.flatMap((p): HistoryEntry[] => {
          const title = cards.get(p.titleId);
          return title
            ? [
                {
                  itemId: p.itemId,
                  title,
                  season: p.season,
                  episode: p.episode,
                  at: p.at.toISOString(),
                  plays: p.plays,
                },
              ]
            : [];
        }),
        nextCursor: played.length > HISTORY_PAGE ? String(offset + HISTORY_PAGE) : null,
      };
    },

    removeHistory: (profileId: string, itemId: string) => deps.history?.remove(profileId, itemId) ?? Promise.resolve(),

    /** A whole season with the profile's play states (`listSeasonItems`; here because the catalogue has no profile). */
    async season(v: Viewer, profileId: string, titleId: string, number: number) {
      const items = await catalog.seasonItems(v, titleId, number);
      return {
        items,
        played:
          items.length && deps.played
            ? await deps.played(
                profileId,
                items.map((i) => i.id),
              )
            : [],
      };
    },

    async title(v: Viewer, profileId: string, id: string, asked?: number): Promise<TitleScreen> {
      const t = await catalog.title(v, id);
      if (!t) throw new Problem(catalogErrors.notFound);
      const { seasons, ...rest } = t;
      const number =
        t.kind === "series" ? (asked ?? (seasons.find((s) => s.number > 0) ?? seasons[0])?.number) : undefined;
      // Everything the first paint needs in one answer: the resume point, the next episode, the watchlist state.
      const [languages, copies, items, collections, counts, remembered, next, onList, version] = await Promise.all([
        catalog.coverage(v, id),
        catalog.movieCopies(v, id),
        number === undefined ? null : catalog.seasonItems(v, id, number),
        catalog.collections(v),
        t.kind === "series" && deps.episodes ? deps.episodes(profileId, [id]) : undefined,
        deps.remembered ? deps.remembered(profileId, id) : null,
        t.kind === "series" ? nextUp(v, profileId, 1, id) : [],
        deps.onList ? deps.onList(v, profileId, id) : false,
        t.kind === "movie" && deps.pickedVersion ? deps.pickedVersion(profileId, id) : null,
      ]);
      const main = t.kind === "movie" ? copies[0]?.itemId : undefined;
      const shown = items?.slice(0, SEASON_ITEMS) ?? [];
      const [state, played] = await Promise.all([
        main && deps.playState ? deps.playState(profileId, main) : null,
        shown.length && deps.played
          ? deps.played(
              profileId,
              shown.map((i) => i.id),
            )
          : [],
      ]);
      const bySeason = counts?.get(id)?.seasons;
      const own = collections.find((c) => c.titleIds.includes(id));
      const [collection] = own ? await boxSets(v, await watched(profileId), [own]) : [];
      return {
        title: rest,
        languages,
        copies: copies.map((c) => seenCopy(v, c)),
        seasons: seasons.map((s) => ({ ...s, watched: bySeason?.get(s.number)?.watched ?? 0 })),
        collection: collection ?? null,
        season:
          number === undefined || !items
            ? null
            : {
                number,
                total: items.length,
                items: shown.map((i) => ({ ...i, overview: cut(i.overview, EPISODE_OVERVIEW) })),
                played,
              },
        defaults: {
          ...titleDefaults(copies, languages, remembered, t.kind === "movie"),
          // A picked file that left the library is Automatic again.
          versionId: copies.some((c) => c.versions.some((x) => x.id === version && !x.missingSince)) ? version : null,
        },
        playState: state,
        nextUp: next[0] ?? null,
        onList,
      };
    },
  };
}

export type Screens = ReturnType<typeof createScreens>;
export type Who = { viewer: Viewer; profileId: string };

/**
 * The screen routes with ETags (hono's etag: a hash of the body, 304 on If-None-Match) and `/s/{token}/img/…`, the
 * signed poster and art URLs the catalogue hands out.
 */
export function mountScreens(
  app: OpenAPIHono,
  deps: {
    screens: Screens;
    /** The caller's viewer and active profile. */
    who: (req: Request) => Promise<Who>;
    share: Share;
    imageFile: (key: string) => Promise<string | null>;
    /** The player screen (video.state); absent in tests of the other screens. */
    player?: (
      who: Who,
      itemId: string,
      q: { copyId?: string; copyPick?: "chosen" | "once" },
    ) => Promise<z.infer<typeof playback.PlayerScreen>>;
  },
) {
  const { screens, share } = deps;
  const who = (c: { req: { raw: Request } }) => deps.who(c.req.raw);
  app.use("/api/v1/screens/*", etag());
  app.use("/api/v1/titles/:ti/seasons/:n/items", etag()); // read again on every visit to a long season
  app.openapi(routes.home, async (c) => {
    const w = await who(c);
    return c.json(await screens.home(w.viewer, w.profileId, c.req.valid("query").lang), 200);
  });
  app.openapi(routes.browse, async (c) => {
    const w = await who(c);
    return c.json(await screens.browse(w.viewer, c.req.valid("query"), w.profileId), 200);
  });
  app.openapi(routes.homeRows, async (c) => c.json({ rows: await screens.homeRows((await who(c)).profileId) }, 200));
  app.openapi(routes.putHomeRows, async (c) => {
    const w = await who(c);
    return c.json({ rows: await screens.putHomeRows(w.profileId, c.req.valid("json").rows) }, 200);
  });
  app.openapi(routes.newScreen, async (c) => {
    const w = await who(c);
    return c.json(await screens.newTab(w.viewer, w.profileId, c.req.valid("query").tab), 200);
  });
  app.openapi(routes.history, async (c) => {
    const w = await who(c);
    return c.json(await screens.history(w.viewer, w.profileId, c.req.valid("query").cursor), 200);
  });
  app.openapi(routes.removeHistory, async (c) => {
    await screens.removeHistory((await who(c)).profileId, c.req.valid("param").it);
    return c.body(null, 204);
  });
  app.openapi(routes.titleScreen, async (c) => {
    const w = await who(c);
    return c.json(
      await screens.title(w.viewer, w.profileId, c.req.valid("param").ti, c.req.valid("query").season),
      200,
    );
  });
  app.openapi(catalogRoutes.listSeasonItems, async (c) => {
    const w = await who(c);
    const { ti, n } = c.req.valid("param");
    return c.json(await screens.season(w.viewer, w.profileId, ti, n), 200);
  });
  const player = deps.player;
  if (player)
    app.openapi(playback.playerScreen, async (c) =>
      c.json(await player(await who(c), c.req.valid("param").it, c.req.valid("query")), 200),
    );
  app.get("/s/:token/img/*", async (c) => {
    const token = c.req.param("token");
    const path = c.req.path.slice(`/s/${token}/`.length);
    const ok = share.verify(token, path);
    if (ok !== "ok") return c.body(null, ok === "expired" ? 410 : 404);
    const file = await deps.imageFile(path.slice("img/".length));
    if (!file) return c.body(null, 404);
    // The URL changes every day, so the picture behind it never does.
    return new Response(Bun.file(file), { headers: { "cache-control": "private, max-age=86400, immutable" } });
  });
}
