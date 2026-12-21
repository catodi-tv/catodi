import { expect, test } from "bun:test";
import { unitsCap } from "./main.ts";

test("CATODI_WORKER_UNITS: unset is no cap, a whole number ≥ 1 caps, anything else throws", () => {
  expect(unitsCap("")).toBeUndefined();
  expect(unitsCap("2")).toBe(2);
  for (const bad of ["0", "-1", "1.5", "two", " "]) expect(() => unitsCap(bad)).toThrow("CATODI_WORKER_UNITS");
});
