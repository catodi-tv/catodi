import { expect, test } from "bun:test";
import { c79Problems, chromium79Css } from "./css79.ts";

test("inset expands to the four sides for 1 to 4 values", () => {
  expect(chromium79Css(".a{position:fixed;inset:580px 0 0}")).toBe(
    ".a{position:fixed;top:580px;right:0;bottom:0;left:0}",
  );
  expect(chromium79Css(".b{inset:0}")).toBe(".b{top:0;right:0;bottom:0;left:0}");
  expect(chromium79Css(".c{inset:1px 2px}")).toBe(".c{top:1px;right:2px;bottom:1px;left:2px}");
  expect(chromium79Css(".d{inset:1px 2px 3px 4px}")).toBe(".d{top:1px;right:2px;bottom:3px;left:4px}");
  expect(chromium79Css(".e{--inset:1px;padding-inset:0}")).toBe(".e{--inset:1px;padding-inset:0}");
});

test("flags flex gap, aspect-ratio, :is(), single-axis transforms; grid gap is fine", () => {
  expect(c79Problems(".g{display:grid;gap:4px}.h{display:flex;align-items:center}")).toEqual([]);
  expect(c79Problems(".f{display:flex;gap:8px}")).toEqual([".f: flex gap"]);
  expect(c79Problems(".r{aspect-ratio:16/9}.s:is(.x){color:red}.t{scale:1.1}")).toEqual([
    ".r: aspect-ratio",
    ".s:is(.x): :is()/:where()",
    ".t: scale property",
  ]);
  expect(c79Problems(".i{inset:0}")).toEqual([".i: inset"]);
  expect(c79Problems(".w{overflow-wrap:anywhere}")).toEqual([".w: overflow-wrap: anywhere"]);
  expect(c79Problems(".w{overflow-wrap:break-word}")).toEqual([]);
});

test("flags :focus-visible, color-mix() and backdrop-filter (no blur on TV)", () => {
  expect(
    c79Problems("a:focus-visible{outline:0}.m{color:color-mix(in srgb,red,blue)}.g{backdrop-filter:blur(20px)}"),
  ).toEqual(["a:focus-visible: :focus-visible", ".m: color-mix()", ".g: backdrop-filter"]);
  expect(c79Problems(".w{-webkit-backdrop-filter:blur(2px)}")).toEqual([".w: backdrop-filter"]);
  expect(c79Problems("a:focus{color:red}")).toEqual([]);
});
