// Home rules shared by the app and the TV web app (tv-web bundles this for Chromium 79: ES2019 only, no `?.`, no
// `??`): the sections' order from the profile's rows, where a genre opens, a card's meta line and quality badges.
import type { components } from "./catodi.gen.ts";

type S = components["schemas"];

/** A Home section: Continue watching, one of the profile's rows (Für heute Abend and the top 10 among them), or Entdecken (the genre panels). */
export type HomeSection = "continue" | S["HomeRowKey"] | "discover";

/**
 * Home's sections in order: Continue watching, then the rows the profile switched on in its order (`home.rows`,
 * SettingsHome), then Entdecken. Unknown keys from a newer server are left out.
 */
export function homeSections(rows: readonly string[]): HomeSection[] {
  const known = ["arrivals", "recent", "because", "genres", "collections", "trending", "tonight", "top"];
  const out: HomeSection[] = ["continue"];
  for (const r of rows) if (known.indexOf(r) >= 0 && out.indexOf(r as HomeSection) < 0) out.push(r as HomeSection);
  return out.concat(["discover"]);
}

/** Home is empty only when it has nothing at all to show (each title once can leave recently added empty). */
export const homeEmpty = (h: S["HomeScreen"]) =>
  !h.hero.length &&
  !h.continue.length &&
  !h.arrivals.length &&
  !h.recent.length &&
  !h.tonight &&
  !h.top.length &&
  !h.genrePanels.length &&
  !h.collections.length;

/** TMDB's genres that only series have (Action & Adventure, Kids, News, Reality, Sci-Fi & Fantasy, Soap, Talk, War). */
const SERIES_GENRES = ["10759", "10762", "10763", "10764", "10765", "10766", "10767", "10768"];

/**
 * Where a genre tile goes: Browse is per kind, so a series-only genre opens Series, every other one Films.
 * ponytail: a genre with both kinds opens Films; let the home route say the bigger kind per tile if people miss it.
 */
export const genreKind = (id: string): S["TitleKind"] => (SERIES_GENRES.indexOf(id) >= 0 ? "series" : "movie");

/** A genre panel opens the kind its cards are (a panel of series opens Series), else the genre's usual kind. */
export const panelKind = (g: { id: string; cards: readonly { kind: string }[] }): S["TitleKind"] =>
  g.cards.length && g.cards.every((c) => c.kind === "series") ? "series" : genreKind(g.id);

/** "7.8" in the person's locale (one decimal, as IMDb shows it); empty for no rating. */
export const ratingValue = (v: number | null | undefined, locale?: string) =>
  v === null || v === undefined ? "" : v.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** A card's meta line: "2021 · ★ 7.8" (one line, the star bound to its number; no type label, no languages). */
export const yearRating = (c: { year: number | null; imdbRating: number | null }, locale?: string) =>
  [c.year === null ? "" : String(c.year), c.imdbRating === null ? "" : `★ ${ratingValue(c.imdbRating, locale)}`]
    .filter(Boolean)
    .join(" · ");

/** "4K", "HDR", "Dolby Vision" (shortened to "DV" beside a second badge, so two never wrap on a small card). */
export const badgeLabels = (b: S["Card"]["badges"]): string[] | undefined =>
  b ? b.map((x) => (x === "4k" ? "4K" : x === "hdr" ? "HDR" : b.length > 1 ? "DV" : "Dolby Vision")) : undefined;
