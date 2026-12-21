import { expect, test } from "bun:test";
import { createIdle, IDLE_MS, STILL_IDLE_MS, spot } from "./screensaver.ts";

test("starts after the idle time, and the next key only wakes it", () => {
  let now = 0;
  const idle = createIdle(() => now);
  now = IDLE_MS - 1;
  expect(idle.tick(false)).toBe(false);
  now = IDLE_MS;
  expect(idle.tick(false)).toBe(true);
  expect(idle.input()).toBe(true); // swallowed: it woke the TV
  expect(idle.on).toBe(false);
  expect(idle.input()).toBe(false); // the next key reaches the screen
});

test("a key before the idle time starts the wait again", () => {
  let now = 0;
  const idle = createIdle(() => now);
  now = IDLE_MS - 1000;
  idle.input();
  now = IDLE_MS + 1000;
  expect(idle.tick(false)).toBe(false);
  now = 2 * IDLE_MS - 1000;
  expect(idle.tick(false)).toBe(true);
});

test("never while a video plays; the wait starts when it stops", () => {
  let now = 0;
  const idle = createIdle(() => now);
  now = 10 * IDLE_MS;
  expect(idle.tick(true)).toBe(false);
  now += IDLE_MS - 1;
  expect(idle.tick(false)).toBe(false);
  now += 1;
  expect(idle.tick(false)).toBe(true);
});

test("the cat keeps moving inside the screen", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 12; i++) {
    const a = spot(i);
    const b = spot(i + 1);
    expect(a.x >= 0 && a.x <= 1 && a.y >= 0 && a.y <= 1).toBe(true);
    expect(a.x !== b.x || a.y !== b.y).toBe(true);
    seen.add(`${a.x},${a.y}`);
  }
  expect(seen.size).toBeGreaterThan(6);
});

test("the screensaver starts in the middle, then walks (T21)", () => {
  expect(spot(0)).toEqual({ x: 0.5, y: 0.5 });
});

test("while Schaust du noch? waits, the screensaver comes after 5 minutes", () => {
  let now = 0;
  const idle = createIdle(() => now);
  now = IDLE_MS;
  expect(idle.tick(false, STILL_IDLE_MS)).toBe(false);
  now = STILL_IDLE_MS;
  expect(idle.tick(false, STILL_IDLE_MS)).toBe(true);
});
