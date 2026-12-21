// Pure helpers of the lists and sharing screens (ListsDesk, GuestDesk): which picture an entry shows, the posters of
// a playlist tile, the caption under a list and the guest page's facts line. No React here; lists.test.ts covers them.
import type { Schemas } from "@catodi/client";

/** The picture parts of a list entry (structural: the generated `ListEntry` types `card` oddly). */
type Entry = {
  card: { poster: Schemas["Image"] } | null;
  item: { poster: Schemas["Image"] } | null;
  wanted: { posterUrl: string | null } | null;
};
type List = Schemas["List"];

/** The entry's poster as the server gave it: the title's, the episode's show, or a wanted subject's TMDB one. */
export const entryPoster = (e: Entry): string | null =>
  e.card?.poster?.url ?? e.item?.poster?.url ?? e.wanted?.posterUrl ?? null;

/** Up to `n` posters for a playlist tile (the board's three strips); entries without one are skipped. */
export function stripPosters(entries: readonly Entry[], n = 3): string[] {
  const out: string[] = [];
  for (const e of entries) {
    const p = entryPoster(e);
    if (p && !out.includes(p)) out.push(p);
    if (out.length === n) break;
  }
  return out;
}

/** "Playlist · 6 titles" or "Smart list · 38 titles"; the labels come in so this stays free of i18n. */
export const listCaption = (l: Pick<List, "kind" | "entries">, kindLabel: string, count: string) =>
  l.entries > 0 || l.kind === "smart" ? `${kindLabel} · ${count}` : kindLabel;

/** Watchlist first is the server's order; the tiles show the others (playlists and smart lists). */
export const tileLists = (lists: readonly List[]) => lists.filter((l) => l.kind !== "watchlist");

/** "2019 · Deutsch · 1:52:00": only the facts the share knows. */
export function guestFacts(
  g: Pick<Schemas["GuestView"], "year" | "lang" | "durationMs">,
  langName: (code: string) => string,
  clock: (ms: number) => string,
): string {
  return [g.year, g.lang ? langName(g.lang) : null, g.durationMs ? clock(g.durationMs) : null]
    .filter(Boolean)
    .join(" · ");
}
