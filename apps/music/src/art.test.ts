import { expect, test } from "bun:test";
import { artBucket } from "./browse.ts";

test("a cover asks for layout size times pixel ratio, rounded up to a server size", () => {
  expect(artBucket(48 * 3)).toBe(160); // 144 px
  expect(artBucket(160 * 3)).toBe(640); // 480 px: a 3x phone card was 320 and blurry
  expect(artBucket(160)).toBe(160);
  expect(artBucket(161)).toBe(320);
  expect(artBucket(2000)).toBe(1280);
});
