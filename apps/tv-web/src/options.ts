// A card's options and its play key (README "TV rules": OK opens, ▶︎ plays, long OK opens the options panel). The pure
// parts: what ▶︎ plays for a title, and telling a long OK from a short one. ES2019 only.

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
