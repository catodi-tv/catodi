import { expect, test } from "bun:test";
import { LETTERS, letterAt, rowsNear, target } from "./az.ts";

test("the jump lands on the letter or the next one with entries", () => {
  const starts = { "#": 0, A: 1, B: 3, D: 4, E: 5 };
  expect(target("B", starts)).toBe("B");
  expect(target("C", starts)).toBe("D");
  expect(target("Z", starts)).toBeNull();
});

test("a finger on the rail: one letter per equal part, the ends past the ends", () => {
  expect(letterAt(0, 540)).toBe("#");
  expect(letterAt(25, 540)).toBe("A");
  expect(letterAt(539, 540)).toBe("Z");
  expect([letterAt(-30, 540), letterAt(900, 540)]).toEqual([LETTERS[0], "Z"]);
});

test("a long list draws the rows around the screen only, wherever it is", () => {
  const at = (top: number, rows = 50_000) => rowsNear(top, 900, 56, rows);
  expect(at(200)).toEqual({ from: 0, to: 28 });
  const mid = at(-30_000 * 56);
  expect(mid.from).toBeLessThan(30_000 - 10);
  expect(mid.to).toBeGreaterThan(30_000 + 16);
  expect(mid.to - mid.from).toBeLessThan(60);
  // The end, past it, a list shorter than the screen, and none.
  expect(at(-50_000 * 56 + 900).to).toBe(50_000);
  expect(at(-60_000 * 56).to).toBe(50_000);
  expect(at(200, 3)).toEqual({ from: 0, to: 4 });
  expect(at(200, 0)).toEqual({ from: 0, to: 0 });
});
