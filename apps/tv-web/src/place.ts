// Back restores the place on the TV (README "Title pages", nice to haves): the page's scroll and Home's rows box,
// kept on the view's stack entry when another view opens and put back before the focus lands on the card it came
// from (library.tsx Landing). Without it focus() would only scroll the card into view, at an edge instead of where
// it was. A row of cards needs nothing kept: focus() centres the card it lands on (ui-tv slideRow). The logic is pure (bun test); `scrollers` reads the DOM. ES2019 only.
import { createContext } from "preact";

/** A scroll offset: top, left. */
export type Offset = [number, number];
/** Offsets by scroller: "page" or "rows" (Home's box). */
export type Place = Record<string, Offset>;
export type Scroller = {
  id: string;
  top: number;
  left: number;
  maxTop: number;
  maxLeft: number;
  set: (top: number, left: number) => void;
};

/** The scrollers that moved (an unmoved one needs nothing back). */
export function capture(scrollers: readonly Scroller[]): Place {
  const place: Place = {};
  for (const s of scrollers) if (s.top || s.left) place[s.id] = [s.top, s.left];
  return place;
}

/** Puts a place back as far as the content allows (past the end stops at the end); scrollers not drawn are skipped. */
export function restore(scrollers: readonly Scroller[], place: Place) {
  for (const s of scrollers) {
    const saved = place[s.id];
    if (!saved) continue;
    const top = Math.min(saved[0], s.maxTop);
    const left = Math.min(saved[1], s.maxLeft);
    if (top !== s.top || left !== s.left) s.set(top, left);
  }
}

const scroller = (id: string, el: Element): Scroller => ({
  id,
  top: el.scrollTop,
  left: el.scrollLeft,
  maxTop: Math.max(0, el.scrollHeight - el.clientHeight),
  maxLeft: Math.max(0, el.scrollWidth - el.clientWidth),
  set: (top, left) => {
    el.scrollTop = top;
    el.scrollLeft = left;
  },
});

/** The view's scrollers in the DOM now. */
export function scrollers(doc: Document): Scroller[] {
  const all: Scroller[] = [];
  if (doc.scrollingElement) all.push(scroller("page", doc.scrollingElement));
  const box = doc.querySelector(".tvhome .rows");
  if (box) all.push(scroller("rows", box));
  return all;
}

/** The saved place of the view being shown, from its stack entry (library.tsx). */
export const SavedPlace = createContext<Place | undefined>(undefined);

/** Puts a view's saved place back; call it right before focusing the card the view lands on. */
export function putBack(place: Place | undefined) {
  if (place) restore(scrollers(document), place);
}
