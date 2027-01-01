// A long list inside a page's `Scroll` that keeps only the rows near the screen on the page (a library of 50,000 songs
// drew 170,000 elements and hung): the list has its full height from the start, every row the same height and a place
// of its own, so it can open anywhere (the letters) and scroll both ways from there.

import { space, type } from "@catodi/ui-core";
import {
  type ComponentRef,
  type ReactNode,
  type Ref,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useWindowDimensions, View } from "react-native";
import { rowsNear } from "./rows.ts";
import { usePageWidth } from "./shell.tsx";
import { usePageScroll } from "./ui.tsx";

/** The items on the page now (`from` to before `to`); `inside`: the list's start is at the top or above it. */
export type Shown = { from: number; to: number; inside: boolean };
export type LongListRef = { jump(index: number): void };

export function LongList({
  ref,
  count,
  cols = 1,
  gap = 0,
  height,
  onShown,
  children,
}: {
  ref?: Ref<LongListRef>;
  count: number;
  cols?: number;
  gap?: number;
  /** A row's height without the gap below it. */
  height: number;
  onShown?: (s: Shown) => void;
  /** Item `index`; a grid's cells have their own width. */
  children: (index: number) => ReactNode;
}) {
  const box = useRef<ComponentRef<typeof View>>(null);
  const page = usePageScroll();
  const screen = useWindowDimensions().height;
  const step = height + gap;
  const rows = Math.ceil(count / cols);
  const [near, setNear] = useState(() => rowsNear(0, screen, step, rows));
  const told = useRef("");
  /** The item at the page's top, by rows of `cols` items, `step` px each. */
  const at = useRef({ item: 0, cols, step });
  const now = useRef({ cols, step });
  now.current = { cols, step };
  const tell = useRef(onShown);
  tell.current = onShown;
  const look = useCallback(
    (scrolled = false) =>
      box.current?.measureInWindow((_x, y, _w, high) => {
        // Under another page (web), or an answer for the rows of another width that came late.
        if (!high || now.current.cols !== cols || now.current.step !== step) return;
        // Another width (the queue column opened, a window resized) makes other rows: the item at the top stays there.
        const was = at.current;
        const moved = was.cols !== cols || was.step !== step;
        if (moved && was.item) page?.toTop(box.current, Math.floor(was.item / cols) * step);
        at.current = { item: scrolled && !moved ? Math.max(0, Math.round(-y / step)) * cols : was.item, cols, step };
        const n = rowsNear(y, screen, step, rows);
        setNear((was) => (was.from === n.from && was.to === n.to ? was : n));
        const s = { from: n.from * cols, to: Math.min(count, n.to * cols), inside: y < INSIDE };
        if (told.current === JSON.stringify(s)) return;
        told.current = JSON.stringify(s);
        tell.current?.(s);
      }),
    [screen, step, rows, cols, count, page],
  );
  // Before the browser tells of a scroll that a new width caused: that one must meet the new rows.
  useLayoutEffect(() => {
    look();
    return page?.onScroll(() => look(true));
  }, [look, page]);
  useImperativeHandle(ref, () => ({
    jump: (index) => page?.toTop(box.current, Math.floor(index / cols) * step),
  }));
  const shown = Array.from({ length: Math.min(near.to, rows) - near.from }, (_, i) => near.from + i);
  return (
    <View ref={box} collapsable={false} onLayout={() => look()} style={{ height: Math.max(0, rows * step - gap) }}>
      {shown.map((r) => (
        <View
          key={r}
          style={{ position: "absolute", left: 0, right: 0, top: r * step, height, flexDirection: "row", gap }}
        >
          {Array.from({ length: Math.min(cols, count - r * cols) }, (_, c) => children(r * cols + c))}
        </View>
      ))}
    </View>
  );
}

/**
 * A page's card grid: the cards fill the content width, 2 columns on phones, then about 176px each. `side`: what
 * stands beside the grid (the letters).
 */
export function useCardGrid(side = 0) {
  const phone = useWindowDimensions().width < 768;
  const content = usePageWidth() - 2 * space[phone ? 4 : 8] - (phone ? 0 : side);
  const gap = phone ? space[4] : space[6];
  const cols = phone ? 2 : Math.max(2, Math.floor((content + gap) / (176 + gap)));
  return { cols, gap, card: Math.floor((content - gap * (cols - 1)) / cols) };
}

// Every row of a long list is as high as the next, as large as the person reads (`scale`, the phone's text size).
const line = (type.label as { lineHeight: number }).lineHeight;
export const songHeight = (scale: number) => Math.max(56, 2 * line * scale);
/** A card with two lines of a name and `under` lines below it (an album's artists and year take two). */
export const cardHeight = (card: number, scale: number, under = 1) => card + (2 + under) * line * scale + 2 * space[1];

/** The list's start counts as at the top from here up (px from the window's top). */
const INSIDE = 120;
