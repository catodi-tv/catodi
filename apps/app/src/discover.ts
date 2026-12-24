// Pure rules of the discovery screens (bun test covers them): the browse filters and their chips, the Home rows a
// profile arranges, and Discover's rows, filters and paging.
import type { Schemas } from "@catodi/client";
import { ratingValue } from "@catodi/client/home";

export const DECADES = ["2020", "2010", "2000", "1990", "older"] as const;
export type Decade = (typeof DECADES)[number];
export const PICTURES = ["4k", "hdr", "dv"] as const;
export type Picture = (typeof PICTURES)[number];
export const RATINGS = [6, 7, 8] as const;

export type Filters = {
  seen?: "unwatched" | "watched";
  decades: Decade[];
  rating?: (typeof RATINGS)[number];
  pictures: Picture[];
};
export const NO_FILTERS: Filters = { decades: [], pictures: [] };

/** The filter groups in use: the number on the Filter button (a group counts once, however many decades it holds). */
export const filterCount = (f: Filters): number =>
  [f.seen, f.decades.length || undefined, f.rating, f.pictures.length || undefined].filter(Boolean).length;

/** The browse query's filter parameters; absent when a group is empty. */
export const filterQuery = (f: Filters) => ({
  seen: f.seen,
  decade: f.decades.length ? f.decades.join(",") : undefined,
  rating: f.rating,
  picture: f.pictures.length ? f.pictures.join(",") : undefined,
});

/** The filters back from the URL (`filterQuery`'s words, as Browse keeps them there); anything unknown is dropped. */
export function filtersFrom(p: { seen?: string; decade?: string; rating?: string; picture?: string }): Filters {
  const picked = <T extends string>(v: string | undefined, all: readonly T[]) => {
    const on = v?.split(",") ?? [];
    return all.filter((x) => on.includes(x));
  };
  const rating = RATINGS.find((r) => String(r) === p.rating);
  return {
    ...(p.seen === "unwatched" || p.seen === "watched" ? { seen: p.seen } : {}),
    decades: picked(p.decade, DECADES),
    ...(rating ? { rating } : {}),
    pictures: picked(p.picture, PICTURES),
  };
}

/** `list` with `v` switched: on → off, off → on, in the list's canonical order. */
export function toggle<T>(list: readonly T[], v: T, order: readonly T[]): T[] {
  const next = list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
  return order.filter((x) => next.includes(x));
}

type Words = {
  seen: (s: "unwatched" | "watched") => string;
  decade: (d: Decade) => string;
  rating: (n: number) => string;
  picture: (p: Picture) => string;
};

/** The active filters by group, in the panel's order, each as its words: the decades oldest first ("2000er, 2010er"). */
function groups(f: Filters, w: Words, join: (list: string[]) => string) {
  const decades = [...f.decades].sort((a, b) => DECADES.indexOf(b) - DECADES.indexOf(a));
  return [
    ...(f.seen ? [{ key: "seen", text: w.seen(f.seen), clear: { ...f, seen: undefined } }] : []),
    ...(decades.length ? [{ key: "decade", text: join(decades.map(w.decade)), clear: { ...f, decades: [] } }] : []),
    ...(f.rating ? [{ key: "rating", text: w.rating(f.rating), clear: { ...f, rating: undefined } }] : []),
    ...(f.pictures.length
      ? [{ key: "picture", text: join(f.pictures.map(w.picture)), clear: { ...f, pictures: [] } }]
      : []),
  ];
}

/** What is on, one chip per group under the heading ("2000er, 2010er"); a tap lets go of that group. */
export const activeChips = (f: Filters, w: Words) =>
  groups(f, w, (l) => l.join(", ")).map((g) => ({ key: g.key, label: g.text, clear: g.clear }));

/** The heading's sub-line after the count: "ungesehen · 2000er und 2010er · 4K". */
export function filterLine(f: Filters, w: Words, locale: string): string {
  // Hermes (Android) has no Intl.ListFormat: a genre from Home crashed Browse (round 3, 30 Nov). Commas there.
  const and =
    typeof Intl.ListFormat === "function"
      ? new Intl.ListFormat(locale, { type: "conjunction" })
      : { format: (l: string[]) => l.join(", ") };
  return groups(f, w, (l) => and.format(l))
    .map((g) => (g.key === "seen" ? g.text.toLocaleLowerCase(locale) : g.text))
    .join(" · ");
}

// --- Home rows (SettingsHome) ----------------------------------------------------------------------------------------

export type HomeRow = Schemas["HomeRows"]["rows"][number];

/** The default order and switches; "Gerade beliebt" asks TMDB, so it starts off (the server's `DEFAULT_ROWS`). */
export const DEFAULT_HOME_ROWS: HomeRow[] = [
  { key: "arrivals", on: true },
  { key: "recent", on: true },
  { key: "because", on: true },
  { key: "collections", on: true },
  { key: "genres", on: true },
  { key: "trending", on: false },
  { key: "tonight", on: true },
  { key: "top", on: true },
];

/** Moves a row one place up (-1) or down (+1); at an end nothing moves. */
export function moveRow(rows: readonly HomeRow[], key: HomeRow["key"], by: -1 | 1): HomeRow[] {
  const i = rows.findIndex((r) => r.key === key);
  const j = i + by;
  if (i < 0 || j < 0 || j >= rows.length) return [...rows];
  const next = [...rows];
  [next[i], next[j]] = [next[j] as HomeRow, next[i] as HomeRow];
  return next;
}

export const switchRow = (rows: readonly HomeRow[], key: HomeRow["key"]): HomeRow[] =>
  rows.map((r) => (r.key === key ? { ...r, on: !r.on } : r));

// --- Discover ---------------------------------------------------------------------------------------------------------

export type DiscoverCard = Schemas["DiscoverCard"];
export type DiscoverType = Schemas["DiscoverType"];
type RowKey = Schemas["DiscoverRowKey"];
export type Named = Schemas["DiscoverNamed"];

export const TYPES = ["movie", "series", "anime"] as const satisfies readonly DiscoverType[];
export const WHEN = ["month", "season", "year", ...DECADES] as const;
export const OUT = ["home", "cinema", "soon"] as const;
export const EXPLORE_SORTS = ["popular", "newest", "score"] as const;
/** The languages offered as original language; another one in a link shows beside them. */
export const ORIGINALS = ["en", "de", "it", "fr", "es", "ja", "ko", "zh", "hi", "pt", "sv", "da", "no", "tr"] as const;
/** The most genres or tags the server takes at once. */
const MOST = 10;

/** What the filtered list shows. */
export type Explore = {
  type: DiscoverType;
  when?: (typeof WHEN)[number];
  score?: (typeof RATINGS)[number];
  genre: number[];
  out?: (typeof OUT)[number];
  /** A tag's name travels with its id: the server has no lookup by id. */
  tag: Named[];
  original?: string;
  hideOwned?: boolean;
  sort: (typeof EXPLORE_SORTS)[number];
};
export const exploreAll = (type: DiscoverType): Explore => ({ type, genre: [], tag: [], sort: "popular" });

const PARAMS = ["type", "when", "out", "score", "genre", "tag", "tagName", "original", "hideOwned", "sort"] as const;
export type ExploreParams = Partial<Record<(typeof PARAMS)[number], string>>;

/**
 * The list without what can never match: only films are in cinemas, anime is Japanese, and a title to come has no
 * rating and no past.
 */
export const tidy = (f: Explore): Explore => {
  const out = f.out === "cinema" && f.type !== "movie" ? undefined : f.out;
  const soon = out === "soon";
  return {
    ...f,
    out,
    original: f.type === "anime" ? undefined : f.original,
    when: soon && !SOON_WHEN.some((w) => w === f.when) ? undefined : f.when,
    score: soon ? undefined : f.score,
    sort: soon && f.sort === "score" ? "popular" : f.sort,
  };
};
export const SOON_WHEN = ["month", "season", "year", "2020"] as const satisfies readonly (typeof WHEN)[number][];

/** The list back from the URL; anything unknown is dropped, and null (the rows) without a type. */
export function exploreFrom(p: Partial<Record<(typeof PARAMS)[number], string | string[]>>): Explore | null {
  const one = (k: (typeof PARAMS)[number]) => [p[k]].flat()[0] ?? "";
  const of = <T extends string>(k: (typeof PARAMS)[number], all: readonly T[]) => all.find((x) => x === one(k));
  const ids = (k: "genre" | "tag") =>
    [...new Set(one(k).split(","))]
      .filter((x) => /^\d{1,9}$/.test(x))
      .slice(0, MOST)
      .map(Number);
  const type = of("type", TYPES);
  if (!type) return null;
  const tags = ids("tag");
  // A link from a title's page names one tag, whose name may hold a comma.
  const names = tags.length > 1 ? one("tagName").split(",") : [one("tagName")];
  return tidy({
    type,
    when: of("when", WHEN),
    score: RATINGS.find((r) => String(r) === one("score")),
    genre: ids("genre"),
    out: of("out", OUT),
    tag: tags.map((id, i) => ({ id, name: names[i] || `#${id}` })),
    original: /^[a-z]{2,3}(-[A-Z]{2})?$/.test(one("original")) ? one("original") : undefined,
    hideOwned: one("hideOwned") === "1" || undefined,
    sort: of("sort", EXPLORE_SORTS) ?? "popular",
  });
}

/** The URL's parameters, every one of them (undefined takes it out); null: the rows. */
export function exploreParams(f: Explore | null): Record<(typeof PARAMS)[number], string | undefined> {
  return {
    type: f?.type,
    when: f?.when,
    out: f?.out,
    score: f?.score ? String(f.score) : undefined,
    genre: f?.genre.join(",") || undefined,
    tag: f?.tag.map((x) => x.id).join(",") || undefined,
    tagName:
      (f && f.tag.length > 1 ? f.tag.map((x) => x.name.replaceAll(",", " ")) : f?.tag.map((x) => x.name))?.join(",") ||
      undefined,
    original: f?.original,
    hideOwned: f?.hideOwned ? "1" : undefined,
    sort: f && f.sort !== "popular" ? f.sort : undefined,
  };
}

/** The page of a list, for a push. */
export const exploreHref = (f: Explore) => ({
  pathname: "/discover" as const,
  params: Object.fromEntries(Object.entries(exploreParams(f)).filter(([, v]) => v !== undefined)) as ExploreParams,
});

/** The list's query for the server. */
export const exploreQuery = (f: Explore) => ({
  type: f.type,
  when: f.when,
  out: f.out,
  score: f.score,
  genre: f.genre.join(",") || undefined,
  tag: f.tag.map((x) => x.id).join(",") || undefined,
  original: f.original,
  hideOwned: f.hideOwned ? ("1" as const) : undefined,
  sort: f.sort,
});

/** Another type: films and series have their own genres. */
export const withType = (f: Explore, type: DiscoverType): Explore =>
  tidy({ ...f, type, genre: (f.type === "movie") === (type === "movie") ? f.genre : [] });

/** `v` on or off in a list of at most ten. */
export const flip = <T>(list: readonly T[], v: T, same = (a: T, b: T) => a === b): T[] =>
  list.some((x) => same(x, v)) ? list.filter((x) => !same(x, v)) : [...list, v].slice(0, MOST);

export type ExploreWords = {
  when: (w: (typeof WHEN)[number]) => string;
  out: (o: (typeof OUT)[number]) => string;
  score: (n: number) => string;
  genre: (id: number) => string;
  original: (l: string) => string;
  hideOwned: string;
};

/** What is on beside the type (the page's own chips show it), a chip each; `clear` is the list without it. */
export function exploreChips(f: Explore, w: ExploreWords): { key: string; label: string; clear: Explore }[] {
  return [
    ...(f.when ? [{ key: "when", label: w.when(f.when), clear: { ...f, when: undefined } }] : []),
    ...(f.score ? [{ key: "score", label: w.score(f.score), clear: { ...f, score: undefined } }] : []),
    ...f.genre.map((g) => ({ key: `genre-${g}`, label: w.genre(g), clear: { ...f, genre: flip(f.genre, g) } })),
    ...(f.out ? [{ key: "out", label: w.out(f.out), clear: { ...f, out: undefined } }] : []),
    ...f.tag.map((x) => ({ key: `tag-${x.id}`, label: x.name, clear: { ...f, tag: f.tag.filter((y) => y !== x) } })),
    ...(f.original ? [{ key: "original", label: w.original(f.original), clear: { ...f, original: undefined } }] : []),
    ...(f.hideOwned ? [{ key: "hideOwned", label: w.hideOwned, clear: { ...f, hideOwned: undefined } }] : []),
  ];
}

/** The filter groups in use beside the type: the number on the Filter button. */
export const exploreCount = (f: Explore) =>
  [f.when, f.score, f.genre.length, f.out, f.tag.length, f.original, f.hideOwned].filter(Boolean).length;
/** Whether one of the filters behind "More filters" is on. */
export const exploreMore = (f: Explore) => !!(f.out || f.tag.length || f.original || f.hideOwned);

/** The list behind a row's "See all"; none for the library's own rows and Trending. */
export function rowList(key: RowKey, types: readonly DiscoverType[]): Explore | null {
  const of = (type: DiscoverType | undefined, more: Partial<Explore>) =>
    type && types.includes(type) ? { ...exploreAll(type), ...more } : null;
  switch (key) {
    case "home":
      return of("movie", { out: "home", sort: "newest" });
    case "cinema":
    case "soon":
      return of("movie", { out: key });
    case "anime":
    case "series":
      return of(key, { when: "season", sort: "score" });
    // Trending too: it mixes the types, a list has one.
    default:
      return null;
  }
}

/** The rows about a date; the others say the year. */
export const datedRow = (key: RowKey) => ["added", "home", "cinema", "soon"].includes(key);
export const datedList = (f: Explore) => !!f.out || f.when === "month" || f.when === "season" || f.sort === "newest";

/**
 * "★ 7.8 · 20 Nov" under a card; TMDB's score is named, the star is IMDb's as everywhere. A date half a year away or
 * more is its year: the whole of it does not fit a phone's card.
 */
export function discoverMeta(c: DiscoverCard, dated: boolean, locale: string, now = Date.now()): string {
  const value = c.score && ratingValue(c.score.value, locale);
  const day = dated && c.date ? new Date(`${c.date}T12:00:00Z`) : null;
  const when = !day
    ? c.year
    : Math.abs(day.getTime() - now) > 183 * 86_400_000
      ? day.getUTCFullYear()
      : new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" }).format(day);
  return [value && (c.score?.source === "tmdb" ? `TMDB ${value}` : `★ ${value}`), when].filter(Boolean).join(" · ");
}

/**
 * How far the list loads by itself: until `items` cards are there, over at most `pages` pages. A strict filter answers
 * few or no cards and still a cursor; past the last page of its goal only a scroll or "Show more" goes on.
 */
export type Goal = { items: number; pages: number };
export const GOAL_PAGES = 6;
export const nextGoal = (now: Goal, fill: number): Goal => ({ items: now.items + fill, pages: now.pages + GOAL_PAGES });
export const loadsOn = (goal: Goal, now: Goal) => now.items < goal.items && now.pages < goal.pages;

/** Search found nothing at all: no title here or in other languages and no person (people alone are a result). */
export const searchNothing = (r: Schemas["SearchResult"]) =>
  !r.items.length && !r.otherLanguages.count && !r.people.length;
