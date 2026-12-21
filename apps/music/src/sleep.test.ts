import { expect, test } from "bun:test";
import { fadeGain, minutesLeft, sleepLeftMs, stopAt, stopsAfter } from "./sleep.ts";

test("time left comes from the clock, or from the track for 'end of track'", () => {
  expect(sleepLeftMs({ kind: "time", endsAt: 100_000 }, 40_000, 5)).toBe(60_000);
  expect(sleepLeftMs({ kind: "track" }, 40_000, 7_000)).toBe(7_000);
});

test("the fade starts at 20 s and ends in silence", () => {
  expect(fadeGain(60_000)).toBe(1);
  expect(fadeGain(20_000)).toBe(1);
  expect(fadeGain(10_000)).toBe(0.5);
  expect(fadeGain(-5)).toBe(0);
});

test("minutes round up and never show 0", () => {
  expect(minutesLeft(23 * 60_000 - 1)).toBe(23);
  expect(minutesLeft(61_000)).toBe(2);
  expect(minutesLeft(500)).toBe(1);
});

test("end of album: stops after the album's last track, plays on while the next track is on the album", () => {
  const s = { kind: "album", albumId: "al_1" } as const;
  expect(stopsAfter(s, { albumId: "al_1" })).toBe(false);
  expect(stopsAfter(s, { albumId: "al_2" })).toBe(true);
  expect(stopsAfter(s, null)).toBe(true);
  expect(stopsAfter({ kind: "track" }, { albumId: "al_1" })).toBe(true);
  expect(stopsAfter({ kind: "time", endsAt: 1 }, null)).toBe(false);
  expect(sleepLeftMs(s, 0, 7_000, false)).toBe(Number.POSITIVE_INFINITY);
  expect(fadeGain(sleepLeftMs(s, 0, 7_000, false))).toBe(1);
  expect(sleepLeftMs(s, 0, 7_000, true)).toBe(7_000);
});

test("on a speaker the timer runs on the cast's timers and can be taken off", () => {
  const waits: { fn: () => void; ms: number }[] = [];
  let cleared: unknown;
  const timers = {
    setTimeout: (fn: () => void, ms: number) => waits.push({ fn, ms }),
    clearTimeout: (id: unknown) => {
      cleared = id;
    },
  };
  let stops = 0;
  const cancel = stopAt(Date.now() + 30 * 60_000, timers, () => stops++);
  expect(waits[0]?.ms).toBeGreaterThan(29 * 60_000);
  waits[0]?.fn();
  expect(stops).toBe(1);
  cancel();
  expect(cleared).toBe(1);
  // Over already (picked a speaker at the last second): at once.
  stopAt(Date.now() - 5000, timers, () => stops++);
  expect(waits[1]?.ms).toBe(0);
});
