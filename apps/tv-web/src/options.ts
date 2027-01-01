// A card's options and its play key (README "TV rules": OK opens, ▶︎ plays, long OK opens the options panel). The pure
// parts: what ▶︎ plays for a title, telling a long OK from a short one, and what can be marked as watched. ES2019 only.
import type { Key } from "@catodi/i18n";

/** How long OK is held before it opens the options instead of the card (webOS starts repeating after about 500 ms). */
export const LONG_OK_MS = 500;

import type { View } from "./library.tsx";

/**
 * The views a play past the title page opens (Home's Continue, ▶︎ on a card, the options panel's Play): the title
 * page under the player, an episode's show on its season, so Back from the player lands there and the next Back
 * where Play was pressed. On that title page itself the player alone (no second copy of it).
 */
export function playViews(top: View, it: string, ti: string, season?: number | null): View[] {
  const player: View = { at: "player", it };
  if (top.at === "title" && top.ti === ti) return [player];
  return [season == null ? { at: "title", ti } : { at: "title", ti, season }, player];
}

/** What OK is held on: a title's card, a continue card, an episode or the title page's own button. */
export type Held = {
  on: "card" | "up" | "episode" | "page";
  ti: string;
  /** The item a continue card, an episode or a film's Play button plays. */
  it: string | null;
  season: number | null;
  /** The language picked on the title page for its episodes. */
  lang?: string;
};

/** Reads it from the element's own attributes (`data-key`, `data-ti`, `data-it`, `data-season`, `data-lang`). */
export function heldOn(attr: (name: string) => string | null): Held {
  const key = attr("data-key") || "";
  const season = attr("data-season");
  return {
    on:
      key.indexOf("up/") === 0
        ? "up"
        : key.indexOf("episode/") === 0
          ? "episode"
          : key.indexOf("/") < 0
            ? "page"
            : "card",
    ti: attr("data-ti") || "",
    it: attr("data-it"),
    season: season ? Number(season) : null,
    lang: attr("data-lang") || undefined,
  };
}

/**
 * What the panel offers to mark, as the app does (its twin: apps/app/src/title.ts `episodeMarks`): an episode watched
 * or not, and the season up to it; a film on its own page. A continue card's is "Mark as watched" alone (that item
 * only, never the rest of the series). An episode that is missing from disk has none. `what`: the episode or the title.
 */
export function marks(
  h: Held,
  watched: boolean,
  what: { kind: string; number?: number | null; available?: boolean } | null,
): { label: Key; path: string; body: { watched: boolean; season?: number; upTo?: number } }[] {
  const title = `/api/v1/me/titles/${h.ti}/watched`;
  const item = `/api/v1/me/play-states/${h.it}/watched`;
  const label: Key = watched ? "markUnwatched" : "markWatched";
  if (h.on === "up") return [{ label: "markWatched", path: item, body: { watched: true } }];
  if (h.on === "page" && h.it && what && what.kind === "movie")
    return [{ label, path: title, body: { watched: !watched } }];
  if (h.on !== "episode" || !what || !what.available) return [];
  const own = { label, path: item, body: { watched: !watched } };
  return watched || h.season === null || !what.number || what.number < 2
    ? [own]
    : [own, { label: "markSeasonUpTo", path: title, body: { watched: true, season: h.season, upTo: what.number } }];
}

/** The item ▶︎ plays for a title (shared with the app). */
export { playTarget } from "@catodi/client/playback";

/**
 * OK on a card, held or tapped. `down` on OK's first keydown (its default prevented, so it does not click yet), `up`
 * on its keyup: a tap clicks, a hold past LONG_OK_MS opens the options once and the keyup does nothing.
 */
export function okPress(onTap: () => void, onHold: () => void, wait: (fn: () => void, ms: number) => () => void) {
  let held = false;
  const cancel = wait(() => {
    held = true;
    onHold();
  }, LONG_OK_MS);
  return {
    up() {
      cancel();
      if (!held) onTap();
    },
  };
}
