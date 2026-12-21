import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// ScrollView renders a sticky header child with `style: fill` and moves the child's own style to a wrapper View, so
// a <Text> pushed straight into stickyHeaderIndices loses its colour (near-black headings in the Play on sheet).
test("Menu section headings are a View around the Text, not a bare Text", () => {
  const src = readFileSync(join(import.meta.dir, "controls.tsx"), "utf8");
  const head = src.slice(src.indexOf("sticky.push(body.length)"), src.indexOf("for (const it of s.items)"));
  expect(head).toMatch(/body\.push\(\s*(\/\/.*\s*)*<View\b[^>]*styles\.menuHead/);
  expect(head).toMatch(/<Text style=\{\[type\.overline, \{ color: color\.sand \}\]\}>/);
});
