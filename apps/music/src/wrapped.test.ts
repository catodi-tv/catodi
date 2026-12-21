import { expect, test } from "bun:test";
import { hm, hours, listenTime, monthBars } from "./wrapped.ts";

test("hours round; month bars are parts of the biggest month; the top day reads as h and min", () => {
  expect(hours(412 * 3_600_000 + 1_000_000)).toBe(412);
  expect(monthBars([0, 5, 10, 0, 0, 0, 0, 0, 0, 0, 0, 2])).toEqual([0, 0.5, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0.2]);
  expect(monthBars(new Array(12).fill(0))).toEqual(new Array(12).fill(0));
  expect(hm(9 * 3_600_000 + 12 * 60_000 + 5_000)).toEqual({ h: 9, min: 12 });
});

import { barKinds, playlistItems, STORY, storyStep } from "./wrapped.ts";

test("the story has six pages and never leaves them", () => {
  expect(STORY).toHaveLength(6);
  expect(storyStep(0, -1)).toBe(0);
  expect(storyStep(2, 1)).toBe(3);
  expect(storyStep(5, 1)).toBe(5);
});

test("the playlist takes the top 50 with stable item ids", () => {
  const tracks = Array.from({ length: 60 }, (_, i) => ({ card: { id: `tr_${i}` } }));
  const items = playlistItems(2026, tracks);
  expect(items).toHaveLength(50);
  expect(items[0]).toEqual({ id: "wrapped-2026-0", trackId: "tr_0" });
  expect(playlistItems(2026, [])).toEqual([]);
});

test("only the peak month is highlighted", () => {
  expect(barKinds(new Array(12).fill(1), 7).filter((k) => k === "peak")).toHaveLength(1);
  expect(barKinds(new Array(12).fill(0), null).every((k) => k === "plain")).toBe(true);
});

test("listening time: minutes under an hour (6 min is not 0 h), whole hours above", () => {
  expect(listenTime(6 * 60_000 + 59_000)).toEqual({ min: 6 });
  expect(listenTime(59 * 60_000)).toEqual({ min: 59 });
  expect(listenTime(3_600_000)).toEqual({ h: 1 });
  expect(listenTime(33_120_000)).toEqual({ h: 9 });
});
