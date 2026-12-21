// The web side of place.ts: the hook that keeps a screen's place in the DOM and puts it back, and the row marker.
import { useIsFocused } from "expo-router";
import { type ComponentRef, useEffect, useLayoutEffect, useRef } from "react";
import type { View } from "react-native";
import { isWeb } from "./api.ts";
import { capture, type Place, restore, type Scroller } from "./place.ts";

/** Marks a row (wrap a ContentRow) so its sideways position comes back with the screen. */
export const placeRow = (id: string) => (isWeb ? ({ dataSet: { row: id } } as object) : {});

/** The nth card link (`data-card`) under `root` on the web, e.g. the first one "Mehr zeigen" brought. */
export function cardAt(root: ComponentRef<typeof View> | null, n: number): HTMLElement | null {
  if (!isWeb || !root) return null;
  return (root as unknown as HTMLElement).querySelectorAll<HTMLElement>("[data-card]")[n] ?? null;
}

/** Frames a restore keeps trying while the content lands (about half a second). */
const TRIES = 30;

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if (y === "auto" || y === "scroll") return p;
  }
  return null;
}

const asScroller = (id: string, el: HTMLElement): Scroller => ({
  id,
  top: el.scrollTop,
  left: el.scrollLeft,
  maxTop: Math.max(0, el.scrollHeight - el.clientHeight),
  maxLeft: Math.max(0, el.scrollWidth - el.clientWidth),
  // Plain properties: react-native-web puts its own `scrollTo` on a ScrollView's node.
  set: (top, left) => {
    el.scrollTop = top;
    el.scrollLeft = left;
  },
});

/** The page and the rows seen scrolling that are still on screen. */
const scrollersOf = (page: HTMLElement, rows: Map<string, HTMLElement>) => [
  asScroller("page", page),
  ...[...rows].flatMap(([id, el]) => (el.isConnected ? [asScroller(id, el)] : [])),
];

/**
 * Keeps the place of the screen holding the returned ref (put it on a View inside the screen's scroller) and puts it
 * back when the screen is shown again. `ready`: the screen's content is in, so offsets can fit.
 */
export function usePlace(ready: boolean) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const focused = useIsFocused();
  const place = useRef<Place>({ scroll: {} });
  const rows = useRef(new Map<string, HTMLElement>());

  // biome-ignore lint/correctness/useExhaustiveDependencies: `ready` re-attaches for a screen that renders its root only once its data (or the session) is in.
  useLayoutEffect(() => {
    const root = ref.current as unknown as HTMLElement | null;
    const page = root && isWeb ? scrollParent(root) : null;
    if (!root || !page || !focused) return;
    // Hidden (a screen pushed over it): offsets read 0 then, which is not where the person was.
    const keep = (card = place.current.card) => {
      if (root.getClientRects().length) place.current = capture(scrollersOf(page, rows.current), card);
    };
    const onScroll = (e: Event) => {
      const el = e.target as HTMLElement;
      const id = el !== page && root.contains(el) ? el.closest("[data-row]")?.getAttribute("data-row") : null;
      if (id) rows.current.set(id, el);
      keep();
    };
    const onFocus = (e: FocusEvent) => {
      const card = (e.target as HTMLElement).closest?.("[data-card]")?.getAttribute("href");
      if (card) keep(card);
    };
    page.addEventListener("scroll", onScroll, { capture: true, passive: true });
    root.addEventListener("focusin", onFocus);
    return () => {
      page.removeEventListener("scroll", onScroll, { capture: true });
      root.removeEventListener("focusin", onFocus);
    };
  }, [focused, ready]);

  useEffect(() => {
    const root = ref.current as unknown as HTMLElement | null;
    const page = root && isWeb ? scrollParent(root) : null;
    const saved = place.current;
    if (!root || !page || !focused || !ready || (!Object.keys(saved.scroll).length && !saved.card)) return;
    let tries = 0;
    let frame = 0;
    const step = () => {
      if (!restore(scrollersOf(page, rows.current), saved) && ++tries < TRIES) {
        frame = requestAnimationFrame(step);
        return;
      }
      if (saved.card && root.contains(document.activeElement) === false)
        root
          .querySelector<HTMLElement>(`[data-card][href="${CSS.escape(saved.card)}"]`)
          ?.focus({ preventScroll: true });
    };
    step();
    return () => cancelAnimationFrame(frame);
  }, [focused, ready]);

  return ref;
}
