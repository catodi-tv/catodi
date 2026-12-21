import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// A TV card that rings and scales its own art inside a Focusable must say `focusInside`, or Focusable rings and scales
// the whole card as well: two amber rings, the caption scaled with them (seen on the Android TV emulator, 29 Nov).
// A source scan like decorative.test.ts: no react-native mock, which would be process-wide.
test("every component that draws shadow.tvFocus inside a Focusable passes focusInside", () => {
  const root = join(import.meta.dir, "../..");
  const files = ["packages/ui-core", "apps/app/src", "apps/app/app", "apps/music/src", "apps/music/app"].flatMap((d) =>
    [...new Bun.Glob("**/*.tsx").scanSync({ cwd: join(root, d) })].map((f) => join(d, f)),
  );
  const bad: string[] = [];
  let seen = 0;
  for (const f of files) {
    if (f.endsWith("ui-core/parts.tsx")) continue; // Focusable itself
    // One chunk per top-level function or component.
    for (const part of readFileSync(join(root, f), "utf8").split(/\n(?=(?:export )?(?:function|const) )/)) {
      if (!part.includes("shadow.tvFocus") || !part.includes("<Focusable")) continue;
      seen++;
      if (!/\bfocusInside\b/.test(part)) bad.push(`${f}: ${part.slice(0, 60)}`);
    }
  }
  expect(seen).toBeGreaterThanOrEqual(3); // PosterCard, BoxsetCard, CastCard
  expect(bad).toEqual([]);
});
