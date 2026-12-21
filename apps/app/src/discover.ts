// Pure rules of the discovery screens (bun test covers them): the browse filters and their chips, the Home rows a
// profile arranges, and what "Neu und bald" offers for an entry.
import type { Schemas } from "@catodi/client";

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

// --- Neu und bald (DeskNew) ------------------------------------------------------------------------------------------

export type NewEntry = Schemas["NewEntry"];

/**
 * What an entry offers: a title in the library plays (a missing language is the one exception: wish that language);
 * one the person asked for shows its state; else "Wünschen"; nothing for a person who may not request.
 */
export function entryAction(
  e: Pick<NewEntry, "titleId" | "subject" | "missingLang">,
  opts: { mayRequest: boolean; requested: boolean },
): "play" | "play-wish-lang" | "requested" | "wish" | "none" {
  if (e.titleId) return e.missingLang && opts.mayRequest && e.subject ? "play-wish-lang" : "play";
  if (!e.subject || !opts.mayRequest) return "none";
  return opts.requested ? "requested" : "wish";
}

/** A release date as "20. Nov." in the locale ("Nov 20" in English); the year only when it is not this year. */
export function shortDate(iso: string, locale: string, now = Date.now()): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const sameYear = d.getUTCFullYear() === new Date(now).getUTCFullYear();
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(d);
}

/** Search found nothing at all: no title here or in other languages and no person (people alone are a result). */
export const searchNothing = (r: Schemas["SearchResult"]) =>
  !r.items.length && !r.otherLanguages.count && !r.people.length;
