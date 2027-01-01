import { expect, test } from "bun:test";
import { rowsNear } from "./rows.ts";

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
