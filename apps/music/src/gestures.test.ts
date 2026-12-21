import { expect, test } from "bun:test";
import {
  dropAt,
  followsLyrics,
  landAt,
  type RowTops,
  removeClaims,
  shiftAt,
  swipeClaims,
  swipeRemoves,
  swipeSkip,
} from "./gestures.ts";

test("a swipe is claimed only when clearly sideways", () => {
  expect(swipeClaims(5, 0)).toBe(false); // a tap's jitter
  expect(swipeClaims(30, 20)).toBe(false); // more a scroll than a swipe
  expect(swipeClaims(-30, 5)).toBe(true);
  expect(swipeClaims(30, -5)).toBe(true);
});

test("a released swipe skips past a quarter, or on a flick its own way; else nothing", () => {
  expect(swipeSkip(-120, 0, 400)).toBe("next");
  expect(swipeSkip(120, 0, 400)).toBe("previous");
  expect(swipeSkip(-80, 0, 400)).toBe(null);
  expect(swipeSkip(-40, -0.9, 400)).toBe("next");
  expect(swipeSkip(40, 0.9, 400)).toBe("previous");
  // A flick back the other way after moving: no skip.
  expect(swipeSkip(-40, 0.9, 400)).toBe(null);
  expect(swipeSkip(-20, -2, 400)).toBe(null);
});

test("a queue row goes only leftwards, far enough or flicked", () => {
  expect(removeClaims(30, 2)).toBe(false);
  expect(removeClaims(-30, 2)).toBe(true);
  expect(removeClaims(-30, 20)).toBe(false);
  expect(swipeRemoves(-170, 0, 400)).toBe(true);
  expect(swipeRemoves(-100, 0, 400)).toBe(false);
  expect(swipeRemoves(-100, -0.8, 400)).toBe(true);
  expect(swipeRemoves(-40, -0.8, 400)).toBe(false);
});

test("while a row is dragged the rows between stand aside towards the slot it left", () => {
  const even: RowTops = { tops: [0, 56, 112, 168, 224], from: 1, h: 56 };
  // Row 1 dragged down to 3: rows 2 and 3 move up, 0 and 4 stay.
  expect([0, 1, 2, 3, 4].map((i) => shiftAt(even, i, 3))).toEqual([0, 0, -56, -56, 0]);
  expect([0, 1, 2, 3, 4].map((i) => shiftAt({ ...even, from: 3 }, i, 1))).toEqual([0, 56, 56, 0, 0]);
  expect(dropAt(even, 120, 0, 5)).toBe(3);
  expect(dropAt(even, -200, 0, 5)).toBe(1); // never above the playing row's next
  expect(landAt(even, 3)).toBe(112);
});

test('a section head between rows (the queue\'s "Then from…") is crossed in one step, not as a row', () => {
  // Rows 1-2 "next from you", a 40 px head, rows 3-4 "then from".
  const queue: RowTops = { tops: [0, 56, 112, 208, 264], from: 2, h: 56 };
  expect(dropAt(queue, 96, 0, 5)).toBe(3);
  expect(dropAt(queue, 40, 0, 5)).toBe(2);
  // Dragged down past the head: row 3 takes row 2's place above it.
  expect(shiftAt(queue, 3, 3)).toBe(-96);
  expect(landAt(queue, 3)).toBe(96);
  // Unmeasured rows count by the row height.
  expect(dropAt({ tops: [], from: 1, h: 56 }, 115, 0, 5)).toBe(3);
});

test("lyrics follow the sung line again a few seconds after a hand scroll", () => {
  expect(followsLyrics(0, 10_000)).toBe(true);
  expect(followsLyrics(10_000, 12_000)).toBe(false);
  expect(followsLyrics(10_000, 14_000)).toBe(true);
});
