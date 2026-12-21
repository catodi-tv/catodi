import { expect, test } from "bun:test";
import { coverGround, mix } from "./tint.ts";

test("the tint mixes the cover's colour into the ground", () => {
  expect(mix("#ff0000", "#000000", 0.5)).toBe("#800000");
  expect(mix("#ffffff", "#0b0908", 0)).toBe("#0b0908");
});

test("no tint without a cover colour and never in Contrast", () => {
  expect(coverGround(null, "#0b0908", false)).toBe("#0b0908");
  expect(coverGround("#2E86C1", "#000000", true)).toBe("#000000");
  expect(coverGround("#2E86C1", "#0b0908", false)).toMatch(/^linear-gradient\(180deg, #[0-9a-f]{6} 0%, #0b0908 70%\)$/);
});
