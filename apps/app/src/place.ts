// Back restores the place (README "Title pages", nice to haves): the page's scroll position, each row's sideways
// position and the card that had focus. The Stack keeps a screen mounted under the one pushed over it; on the web
// it hides it (`display: none`), which drops the focus and may drop scroll offsets, so the screen keeps its place
// while it is shown and puts it back when it is shown again (place-ui.ts). On native the mounted screen keeps all three
// itself. Pure, so bun test covers it.

/** A scroll offset: top, left. */
export type Offset = [top: number, left: number];
/** Where a screen was: offsets by scroller ("page" or a row's id) and the focused card's `href`. */
export type Place = { scroll: Record<string, Offset>; card?: string };
/** A scroller as the logic sees it; the web hook builds these from the DOM. */
export type Scroller = {
  id: string;
  top: number;
  left: number;
  maxTop: number;
  maxLeft: number;
  set: (top: number, left: number) => void;
};

/** The place of a screen now: the scrollers that moved (an unmoved one needs nothing back) and the focused card. */
export function capture(scrollers: readonly Scroller[], card?: string): Place {
  const scroll: Record<string, Offset> = {};
  for (const s of scrollers) if (s.top || s.left) scroll[s.id] = [s.top, s.left];
  return card ? { scroll, card } : { scroll };
}

/**
 * Puts a place back as far as the content allows (an offset past the end stops at the end). True once every saved
 * scroller exists and is long enough, so the caller tries again on the next frame while content still lands.
 */
export function restore(scrollers: readonly Scroller[], place: Place): boolean {
  let done = true;
  for (const [id, [top, left]] of Object.entries(place.scroll)) {
    const s = scrollers.find((x) => x.id === id);
    if (!s) {
      done = false;
      continue;
    }
    const to: Offset = [Math.min(top, s.maxTop), Math.min(left, s.maxLeft)];
    if (to[0] !== top || to[1] !== left) done = false;
    if (to[0] !== s.top || to[1] !== s.left) s.set(to[0], to[1]);
  }
  return done;
}
