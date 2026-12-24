// video.discover (spec.md): the Discover screen's rows and the filtered list. TMDB's answers are shared and kept in
// memory; whose library has a title, its language and what a viewer may see are worked out per request.
import type { discover } from "@catodi/contract";
import { Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import * as lang from "@catodi/lang";
import type { z } from "zod";
import { type Catalog, tmdbErrors, type Viewer } from "../catalog/index.ts";
import type { TmdbHit } from "../catalog/tmdb.ts";
import { createCards, type DiscoverCard, type Found, homeDate, ownCard, type Ref, subjectOf } from "./cards.ts";
import { createRefs, within } from "./refs.ts";

type Type = z.infer<typeof discover.DiscoverType>;
type Row = z.infer<typeof discover.DiscoverScreen>["rows"][number];
type Named = z.infer<typeof discover.Named>;
export type Filter = Omit<z.infer<typeof discover.DiscoverFilter>, "cursor" | "hideOwned">;
export type Query = z.infer<typeof discover.DiscoverFilter>;

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** A TMDB answer is used this long, then once more while a new one is fetched, and past STALE only if TMDB fails. */
const FRESH_MS = 3 * HOUR;
const STALE_MS = DAY;
/** Answers kept, about 10 KB each. */
const ANSWERS = 500;
/** The longest wait for one TMDB answer, and the pause after one that failed. */
const WAIT_MS = 5000;
const RETRY_MS = 30_000;
/** The longest a page waits for IMDb IDs and dates; with a score filter there is no answer without them. */
const REFS_MS = 3000;
const REFS_SCORE_MS = 6000;

const ROW = 20;
/** TMDB pages (20 titles each) read for one page of ours when a filter of ours leaves titles out. */
const MAX_PAGES = 5;
/** Films out at home or in cinemas this long ago or less are "now". */
const RECENT_DAYS = 90;
/** "Newest" leaves out what hardly anyone has seen: TMDB gets hundreds of obscure films a day. */
const NEWEST_VOTES = 5;
/**
 * Votes a title needs to be ranked by score, [released or on air just now, else]. New shows have few: at 20 the
 * season's anime is about 40 shows, at 10 shows with a handful of fans lead; series get far more votes, and under
 * 100 the top is local soaps (counted on TMDB, December 2026).
 */
const SCORE_VOTES: Record<Type, [recent: number, else_: number]> = {
  anime: [20, 100],
  series: [100, 200],
  movie: [100, 300],
};
const ANIMATION = 16;
/** News and talk shows top every series list and nobody asks for them; picking the genre brings them back. */
const NOT_SERIES = [10763, 10767];
const DECADES: Record<string, [string, string]> = {
  "2020": ["2020-01-01", "2029-12-31"],
  "2010": ["2010-01-01", "2019-12-31"],
  "2000": ["2000-01-01", "2009-12-31"],
  "1990": ["1990-01-01", "1999-12-31"],
  older: ["1870-01-01", "1989-12-31"],
};

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const plus = (day: string, n: number) => iso(Date.parse(day) + n * DAY);
const later = (a: string, b: string) => (a > b ? a : b);

/** The days a release filter means; season: the quarter anime and series run by (January, April, July, October). */
export function windowOf(when: NonNullable<Filter["when"]>, today: string): [from: string, to: string] {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7)) - 1;
  const span = (from: number, months: number): [string, string] => [
    iso(Date.UTC(y, from, 1)),
    iso(Date.UTC(y, from + months, 0)),
  ];
  if (when === "month") return span(m, 1);
  if (when === "season") return span(m - (m % 3), 3);
  if (when === "year") return span(0, 12);
  return DECADES[when] as [string, string];
}

/** One TMDB list a filter reads, and what of it stays. A filter may have two, read one after the other. */
type Source = {
  kind: "movie" | "tv";
  query: Record<string, string | number | undefined>;
  keep?: (h: TmdbHit, ref: Ref | undefined) => boolean;
};

/** Our filter in TMDB's terms (spec.md "Filters"). Empty: nothing can match. */
export function sourcesOf(f: Filter & { recent?: boolean }, country: string, today: string): Source[] {
  const window = f.when && windowOf(f.when, today);
  const running = f.when === "month" || f.when === "season" || f.when === "year";
  const recent = f.recent || f.when === "month" || f.when === "season";
  const original = lang.baseCode(f.original)?.split("-")[0];
  const soon = f.out === "soon";
  const tomorrow = plus(today, 1);
  const votes = f.sort === "newest" && !soon ? NEWEST_VOTES : undefined;
  const common = {
    with_keywords: f.tag,
    with_original_language: original,
    // Saves reading pages of titles far below: of 480 popular ones, two rated 1.5 or more under IMDb's average on TMDB.
    "vote_average.gte": f.score && f.score - 1.5,
    "vote_count.gte": f.sort === "score" ? SCORE_VOTES[f.type][recent ? 0 : 1] : votes,
  };
  const sort = (by: string) =>
    f.sort === "score"
      ? "vote_average.desc"
      : f.sort === "newest"
        ? `${by}.${soon ? "asc" : "desc"}`
        : "popularity.desc";

  if (f.type !== "movie") {
    if (f.out === "cinema") return [];
    const anime = f.type === "anime";
    if (anime && original && original !== "ja") return [];
    const picked = f.genre?.split(",").map(Number) ?? [];
    const onAir = f.when === "season" && !soon;
    return [
      {
        kind: "tv",
        query: {
          ...common,
          with_genres: [...(anime ? [ANIMATION] : []), ...picked].join(","),
          without_genres: NOT_SERIES.filter((g) => !picked.includes(g)).join(","),
          ...(anime && { with_original_language: "ja" }),
          "first_air_date.gte": soon ? later(tomorrow, window?.[0] ?? "") : onAir ? undefined : window?.[0],
          "first_air_date.lte": soon ? window?.[1] : window && !onAir && window[1] < today ? window[1] : today,
          // The whole quarter: on its first days hardly any show has aired an episode yet.
          ...(onAir && window && { "air_date.gte": window[0], "air_date.lte": window[1] }),
          sort_by: sort("first_air_date"),
        },
        // The type anime holds these.
        keep: (h) => anime || !(h.original_language === "ja" && h.genre_ids?.includes(ANIMATION)),
      },
    ];
  }

  const base = { ...common, with_genres: f.genre };
  const primary = window && { "primary_release_date.gte": window[0], "primary_release_date.lte": window[1] };
  if (!f.out)
    return [
      {
        kind: "movie",
        query: {
          ...base,
          "primary_release_date.gte": window?.[0],
          "primary_release_date.lte": window && window[1] < today ? window[1] : today,
          sort_by: sort("primary_release_date"),
        },
      },
    ];

  // Release types, TMDB: 2 and 3 cinema, 4 digital, 5 disc; with a region the dates and `release_date` are that
  // country's first of the types asked for. This month, season or year counts by that date, a decade by the film's own.
  const out = (region: string, types: string, from: string | undefined, to: string | undefined) => ({
    ...base,
    ...(!running && primary),
    region,
    with_release_type: types,
    "release_date.gte": from,
    "release_date.lte": to,
    sort_by: sort("release_date"),
  });
  const start = running ? window?.[0] : undefined;
  if (soon) {
    const query = out(country, "2|3|4|5", later(tomorrow, start ?? ""), running ? window?.[1] : undefined);
    // Not a film that is out already and comes to discs or back to cinemas.
    return [{ kind: "movie", query, keep: (h) => (h.release_date ?? "") > today }];
  }
  const now = plus(today, -RECENT_DAYS);
  if (f.out === "cinema") {
    const from = later(now, start ?? "");
    return [
      {
        kind: "movie",
        query: out(country, "2|3", from, today),
        keep: (h, ref) =>
          (h.release_date ?? "") >= from && !((homeDate(ref?.home ?? {}, country)?.date ?? "9") <= today),
      },
    ];
  }
  const from = f.recent ? now : start;
  const first = (h: TmdbHit) => !from || (h.release_date ?? "") >= from;
  const own: Source = { kind: "movie", query: out(country, "4|5", from, today), keep: first };
  if (country === "US") return [own];
  // TMDB knows few home dates of some countries: then films out at home in the United States that have none here.
  return [
    own,
    { kind: "movie", query: out("US", "4|5", from, today), keep: (h, ref) => first(h) && !ref?.home[country] },
  ];
}

export function createDiscover(deps: {
  db: Db["db"];
  catalog: Pick<Catalog, "cardsOf" | "recent" | "imageBase" | "tmdb">;
  /** The kinds an enabled request target takes (core/requests `wishKinds`). */
  wishKinds: () => Promise<ReadonlySet<string>>;
  /** Series with episodes added since the profile last watched one (video.state `seriesWithNewEpisodes`). */
  newEpisodes: (profileId: string) => Promise<Set<string>>;
  now?: () => number;
  waitMs?: number;
}) {
  const { db, catalog } = deps;
  const { tmdb } = catalog;
  const now = deps.now ?? Date.now;
  const waitMs = deps.waitMs ?? WAIT_MS;
  const refs = tmdb && createRefs({ db, tmdb, now });
  const cardsOf = createCards({ db, catalog, ...(refs && { refs: refs.of }) });

  type Answer = { value?: unknown; at: number; failed: number; pending?: Promise<void> };
  const answers = new Map<string, Answer>();
  /** TMDB's answer from memory, else fetched once for everyone waiting; an old one rather than none. */
  async function shared<T>(key: string, read: () => Promise<T>): Promise<T> {
    const a = answers.get(key) ?? { at: 0, failed: Number.NEGATIVE_INFINITY };
    answers.delete(key);
    answers.set(key, a);
    for (const old of answers.keys()) {
      if (answers.size <= ANSWERS) break;
      answers.delete(old);
    }
    const age = now() - a.at;
    if (a.value !== undefined && age < FRESH_MS) return a.value as T;
    const resting = now() - a.failed < RETRY_MS;
    if (!a.pending && !resting)
      a.pending = read()
        .then(
          (value) => {
            a.value = value;
            a.at = now();
            a.failed = Number.NEGATIVE_INFINITY;
          },
          () => {
            a.failed = now();
          },
        )
        .finally(() => {
          a.pending = undefined;
        });
    if (a.value !== undefined && age < STALE_MS) return a.value as T;
    if (
      a.pending &&
      !resting &&
      (await within(
        a.pending.then(() => true),
        waitMs,
      )) === undefined
    )
      a.failed = now();
    if (a.value === undefined) throw new Problem(tmdbErrors.unavailable);
    return a.value as T;
  }

  /** Only what cards and filters read, so an answer stays small. */
  const slim = (h: TmdbHit): TmdbHit => {
    const { overview: _, ...rest } = h;
    return rest;
  };
  const languageOf = (v: Viewer) => v.textLangs[0] ?? "en";

  async function typesOf(v: Viewer): Promise<Type[]> {
    // Owner: titles nobody can get are not listed, and a kids profile requests nothing.
    if (!tmdb || v.kidsMaxAge !== null) return [];
    const kinds = await deps.wishKinds();
    return [
      ...(kinds.has("movie") ? (["movie"] as const) : []),
      ...(kinds.has("series") ? (["series", "anime"] as const) : []),
    ];
  }

  async function page(
    v: Viewer,
    f: Filter & { recent?: boolean },
    opts: { cursor?: string; hideOwned?: boolean } = {},
  ) {
    if (!tmdb || !refs) return { items: [], nextCursor: null };
    const today = iso(now());
    const sources = sourcesOf(f, v.country, today);
    const m = /^(\d)\.(\d{1,3})$/.exec(opts.cursor ?? "");
    let s = m ? Number(m[1]) : 0;
    let p = m ? Math.max(1, Number(m[2])) : 1;
    const until = Date.now() + (f.score ? REFS_SCORE_MS : REFS_MS);
    const items = new Map<string | null, DiscoverCard>();
    for (let read = 0; read < MAX_PAGES && items.size < ROW; read++) {
      const source = sources[s];
      if (!source || (read > 0 && Date.now() >= until)) break;
      const { kind, query, keep } = source;
      const language = languageOf(v);
      // The key leaves out today's dates: when TMDB is down, yesterday's answer still serves.
      const key = JSON.stringify([f, s, p, language, v.country]);
      const answer = await shared(key, async () => {
        const r = await tmdb.discover(kind, { ...query, language, page: p });
        return { ...r, hits: r.hits.map(slim) };
      }).catch((err) => {
        if (!items.size) throw err;
      });
      if (!answer) break;
      const k = kind === "movie" ? "movie" : "series";
      const subjects = answer.hits.map((h) => subjectOf(k, h.id));
      await refs.fill(subjects, until - Date.now());
      const known = await refs.of(subjects);
      const found = answer.hits
        .filter((h) => !keep || keep(h, known.get(subjectOf(k, h.id))))
        .map((hit): Found => ({ kind: k, hit, date: hit.release_date ?? hit.first_air_date }));
      for (const c of await cardsOf(v, found)) {
        if (opts.hideOwned && c.titleId) continue;
        if (f.score && !(c.score?.source === "imdb" && c.score.value >= f.score)) continue;
        items.set(c.subject, c);
      }
      if (p < answer.pages) p++;
      else {
        s++;
        p = 1;
      }
    }
    return { items: [...items.values()], nextCursor: s < sources.length ? `${s}.${p}` : null };
  }

  async function trending(v: Viewer, types: Type[]): Promise<DiscoverCard[]> {
    if (!tmdb || !refs) return [];
    const language = languageOf(v);
    const lists = (["movie", "series"] as const)
      .filter((k) => types.includes(k))
      .map(async (kind) => {
        const path = kind === "movie" ? "trending/movie/week" : "trending/tv/week";
        const hits = await shared(`${path} ${language}`, async () => (await tmdb.list(path, language)).map(slim));
        return hits.map((hit): Found => ({ kind, hit }));
      });
    const found = (await Promise.all(lists))
      .flat()
      .toSorted((a, b) => (b.hit.popularity ?? 0) - (a.hit.popularity ?? 0))
      .slice(0, ROW);
    await refs.fill(
      found.map((x) => subjectOf(x.kind, x.hit.id)),
      REFS_MS,
    );
    return cardsOf(v, found);
  }

  async function genresOf(v: Viewer, type: Type): Promise<Named[]> {
    if (!tmdb) return [];
    const kind = type === "movie" ? "movie" : "tv";
    const names = (l: string) => shared(`genres ${kind} ${l}`, () => tmdb.genres(kind, l));
    try {
      const own = await names(languageOf(v));
      // TMDB lacks some series genres in some languages.
      const en = own.every((g) => g.name) ? [] : await names("en");
      return own
        .map((g) => ({ id: g.id, name: g.name || en.find((e) => e.id === g.id)?.name || "" }))
        .filter((g) => g.name && !(type === "anime" && g.id === ANIMATION));
    } catch {
      return [];
    }
  }

  /** The library's own rows, titles TMDB does not know included. */
  async function ownRow(v: Viewer, key: "episodes" | "added"): Promise<DiscoverCard[]> {
    const cards =
      key === "added"
        ? await catalog.recent(v, v.chips, ROW)
        : v.profileId
          ? (await catalog.cardsOf(v, [...(await deps.newEpisodes(v.profileId))])).slice(0, ROW)
          : [];
    return cards.map((c) => ({
      ...ownCard(c, null, v),
      date: "addedAt" in c ? (c.addedAt as string).slice(0, 10) : null,
      newEpisodes: key === "episodes" ? (c.eps?.new ?? 0) : 0,
    }));
  }

  return {
    /** Cards for a title's similar ones; what is not remembered of them yet is read behind the answer. */
    async cards(v: Viewer, found: Found[]) {
      refs
        ?.fill(
          found.map((f) => subjectOf(f.kind, f.hit.id)),
          0,
        )
        .catch(() => {});
      return cardsOf(v, found);
    },
    async screen(v: Viewer): Promise<z.infer<typeof discover.DiscoverScreen>> {
      const types = await typesOf(v);
      const row = (f: Filter & { recent?: boolean }) => async () =>
        types.includes(f.type) ? (await page(v, f)).items.slice(0, ROW) : [];
      const rows: [Row["key"], () => Promise<DiscoverCard[]>][] = [
        ["home", row({ type: "movie", out: "home", recent: true, sort: "popular" })],
        ["anime", row({ type: "anime", when: "season", sort: "score" })],
        ["series", row({ type: "series", when: "season", sort: "score" })],
        ["trending", () => trending(v, types)],
        ["cinema", row({ type: "movie", out: "cinema", sort: "popular" })],
        ["soon", row({ type: "movie", out: "soon", sort: "popular" })],
        // Last: Home shows them too.
        ["episodes", () => ownRow(v, "episodes")],
        ["added", () => ownRow(v, "added")],
      ];
      const filled = await Promise.all(
        rows.map(async ([key, read]) => ({
          key,
          items: await read().catch((err) => {
            // TMDB is down and nothing is kept: the screen shows its other rows.
            if (err instanceof Problem && err.def.code === tmdbErrors.unavailable.code) return [];
            throw err;
          }),
        })),
      );
      return { rows: filled.filter((r) => r.items.length), types };
    },

    async list(v: Viewer, q: Query): Promise<z.infer<typeof discover.DiscoverList>> {
      const { cursor, hideOwned, ...f } = q;
      if (!(await typesOf(v)).includes(f.type)) return { items: [], nextCursor: null, genres: [] };
      const [found, genres] = await Promise.all([page(v, f, { cursor, hideOwned: !!hideOwned }), genresOf(v, f.type)]);
      return { ...found, genres };
    },

    async tags(v: Viewer, q: string): Promise<Named[]> {
      if (!tmdb || !(await typesOf(v)).length) return [];
      const words = q.toLowerCase();
      const hits = await shared(`tags ${words}`, () => tmdb.keywords(words));
      return hits.slice(0, 20).map(({ id, name }) => ({ id, name }));
    },
  };
}

export type Discover = ReturnType<typeof createDiscover>;
