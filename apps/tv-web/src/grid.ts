// The browse grid's window (W7.6): only the rows around the focused card are in the DOM, so a long browse (it pages
// on by 60 as focus nears the end) keeps the same cost per key on the C1: fewer elements to lay out and paint, and
// fewer rects for the spatial focus to read. The rows above and below are spacers of the same height. Also the
// grids' words (W9.4): the episode band, the genre rail's caption, box sets and a collection's years.
import type { Key } from "@catodi/i18n";
import type { S } from "./api.ts";

/** Rows kept above and below the focused one: more than a 1080p screen shows (two rows of posters fit). */
export const ROWS_AROUND = 3;

/**
 * The cards `[from, to)` to mount for a grid of `count` cards with `perRow` a row, centred on `centre`'s row, and the
 * rows left out above and below (for the spacers).
 */
export function gridWindow(count: number, centre: number, perRow: number, around = ROWS_AROUND) {
  const per = Math.max(1, perRow);
  const rows = Math.ceil(count / per);
  const row = Math.min(Math.max(0, Math.floor(centre / per)), Math.max(0, rows - 1));
  const first = Math.max(0, row - around);
  const last = Math.min(rows, row + around + 1);
  return { from: first * per, to: Math.min(count, last * per), above: first, below: rows - last };
}

/**
 * The new centre after focus moved to `i`: unchanged while `i` stays within one row of it, so most keys re-render
 * nothing and the window moves in steps of two rows.
 */
export const recentre = (centre: number, i: number, perRow: number) =>
  Math.abs(Math.floor(i / Math.max(1, perRow)) - Math.floor(centre / Math.max(1, perRow))) >= 2 ? i : centre;

/**
 * The pages after the first one that the screen cache still holds, followed cursor by cursor: Back onto a browse
 * grid gets every card it had (the one it lands on may be on page 3), and paging goes on from the last one.
 */
export function cachedPages<C>(
  next: string | null,
  peek: (cursor: string) => { items: C[]; nextCursor: string | null } | undefined,
): { items: C[]; next: string | null } {
  let items: C[] = [];
  let cursor = next;
  const seen: string[] = [];
  for (let page = cursor ? peek(cursor) : undefined; page && cursor; page = cursor ? peek(cursor) : undefined) {
    if (seen.indexOf(cursor) >= 0) break; // a cursor seen twice would loop
    seen.push(cursor);
    items = items.concat(page.items);
    cursor = page.nextCursor;
  }
  return { items, next: cursor };
}

type T = (key: Key, vars?: Record<string, string | number>) => string;

/**
 * A series poster's episode band (design README "Films and series apart"): the new episodes on their own line, then
 * the watched / total group and the word, which never split (each is one `.g`). Null for films and empty series.
 */
export function epsBand(t: T, eps: S["Episodes"] | undefined) {
  if (!eps || eps.total === 0) return null;
  const num = groupNumber(t);
  const started = eps.watched > 0;
  return {
    fresh: eps.new > 0 ? t("tvEpsNew", { n: eps.new, count: num(eps.new) }) : "",
    count: num(started ? eps.watched : eps.total),
    of: started ? num(eps.total) : "",
    word: t("tvEpsWord", { n: eps.total }),
    done: started && eps.watched >= eps.total,
  };
}

/**
 * Whole numbers the way the design writes them: the language's group mark (from Intl) from `tvGroupFrom` on. ICU
 * leaves Italian 1504 ungrouped and Chromium 79's ICU differs from today's, so the rule is ours, not ICU's.
 */
export function groupNumber(t: T) {
  const parts = new Intl.NumberFormat(t("tvLocale")).formatToParts(1234567);
  const g = parts.filter((p) => p.type === "group")[0];
  const mark = g ? g.value : ",";
  const from = Number(t("tvGroupFrom")) || 1000;
  return (n: number) => (n < from ? String(n) : String(n).replace(/\B(?=(\d{3})+$)/g, mark));
}

/** The rail's caption: the genre and its count, or every title of the kind ("Drama · 645 Titel"). */
export function railCaption(t: T, page: S["BrowseScreen"], genre: string | undefined): string {
  const g = genre ? page.genres.filter((x) => x.id === genre)[0] : undefined;
  if (genre && !g) return "";
  const n = g ? g.titles : page.total;
  return [g ? g.name : t("tvAllGenres"), typeof n === "number" ? t("collectionTitles", { n }) : ""]
    .filter(Boolean)
    .join(" · ");
}

/** Years of a collection's cards: "2016–2024", one year, or nothing. */
export function yearSpan(cards: S["Card"][]): string {
  const ys = cards.map((c) => c.year).filter((y): y is number => y !== null);
  if (!ys.length) return "";
  const lo = Math.min.apply(null, ys);
  const hi = Math.max.apply(null, ys);
  return lo === hi ? String(lo) : `${lo}–${hi}`;
}
