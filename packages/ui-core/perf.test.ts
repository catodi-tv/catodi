// Home's scroll performance on native (ar-perf): rows mount only the cards near the screen, the scroll handler sets
// state only when an end is reached or left, and cards draw their ramps as view backgrounds, not one SVG each.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listWindow, rowEdges, sameEdges, tabScroll } from "./rules.ts";

const content = readFileSync(join(import.meta.dir, "content.tsx"), "utf8");

test("rowEdges: at the start, in the middle, at the end, and a row that fits", () => {
  expect(rowEdges(0, 400, 1200)).toEqual({ start: true, end: false });
  expect(rowEdges(300, 400, 1200)).toEqual({ start: false, end: false });
  expect(rowEdges(800, 400, 1200)).toEqual({ start: false, end: true });
  expect(rowEdges(0, 400, 300)).toEqual({ start: true, end: true });
});

test("a swipe along a row changes the edges twice (leaving the start, reaching the end), not per event", () => {
  let changes = 0;
  let shown = rowEdges(0, 400, 2000);
  for (let x = 0; x <= 1610; x += 7) {
    const e = rowEdges(x, 400, 2000);
    if (!sameEdges(e, shown)) {
      shown = e;
      changes++;
    }
  }
  // leaves the start, reaches the end
  expect(changes).toBe(2);
});

test("tabScroll centres a tab out of view or under a fade, stays put for one that shows, never past an end", () => {
  const row = { x: 0, view: 400, content: 3000 };
  expect(tabScroll({ x: 100, w: 100 }, row, 40)).toBe(null);
  expect(tabScroll({ x: 280, w: 100 }, row, 40)).toBe(130); // 380 is under the right fade
  expect(tabScroll({ x: 2000, w: 100 }, row, 40)).toBe(1850);
  expect(tabScroll({ x: 2900, w: 100 }, row, 40)).toBe(2600);
  expect(tabScroll({ x: 2900, w: 100 }, { ...row, x: 2600 }, 40)).toBe(null); // at the end nothing fades
  expect(tabScroll({ x: 0, w: 100 }, { ...row, x: 300 }, 40)).toBe(0);
  expect(tabScroll({ x: 200, w: 100 }, { x: 0, view: 400, content: 300 }, 40)).toBe(null); // the row fits
});

test("listWindow mounts far fewer than a full row of 20 and keeps a TV's focus targets attached", () => {
  const phone = listWindow("row", false, true);
  expect(phone.initialNumToRender).toBeLessThan(20);
  expect(phone.removeClippedSubviews).toBe(true);
  const tv = listWindow("row", true, true);
  expect(tv.removeClippedSubviews).toBe(false);
  // One screen of cards each side: fast enough for a held D-pad (tried on a slowed emulator), light on an old TV.
  expect(tv.windowSize).toBe(3);
  expect(listWindow("page", false, false).removeClippedSubviews).toBe(false);
});

test("ContentRow is a FlatList on native and keeps no per-event scroll state", () => {
  const row = content.slice(content.indexOf("export function ContentRow"), content.indexOf("const cardKey"));
  expect(row).toContain("<FlatList<ReactNode>");
  expect(row).toContain('listWindow("row"');
  expect(row).not.toContain("setPos");
  expect(row).toContain("sameEdges(");
});

test("the backdrop's veils, the episode band and the wide frame are view backgrounds, never an SVG bitmap", () => {
  expect(content).not.toMatch(/react-native-svg|<Svg\b/);
  expect(content).toMatch(/epsRamp: \{\s+backgroundImage: "linear-gradient\(to top/);
  expect(content).toMatch(/nobd: \{[^}]*radial-gradient\(ellipse 70% 90% at 20% 50%/);
});
