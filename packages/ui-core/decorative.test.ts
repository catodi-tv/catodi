import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// TV-30: react-native makes an Image with any `alt` accessible, and on Android TV an accessible view takes D-pad focus.
// No react-native mock here: bun's mock.module is process-wide and would change Platform for the other test files.
test("decorative carries alt only on the web", () => {
  const tokens = readFileSync(join(import.meta.dir, "tokens.ts"), "utf8");
  expect(tokens).toContain('export const decorative: { alt?: "" } = isWeb ? { alt: "" } : {};');
});

const root = join(import.meta.dir, "../..");
const tsx = (dir: string, glob: string): string[] =>
  [...new Bun.Glob(glob).scanSync({ cwd: join(root, dir) })].map((f) => join(dir, f));

test("no native <Image> sets alt (spread `decorative` instead)", () => {
  const bad: string[] = [];
  let images = 0;
  for (const f of [
    ...tsx("packages/ui-core", "*.tsx"),
    ...tsx("apps/app", "{app,src}/**/*.tsx"),
    ...tsx("apps/music", "{app,src}/**/*.tsx"),
  ]) {
    const src = readFileSync(join(root, f), "utf8");
    for (const m of src.matchAll(/<Image\b.*?\/>/gs)) {
      images++;
      if (/\balt=/.test(m[0])) bad.push(`${f}: ${m[0].slice(0, 60)}`);
    }
  }
  expect(images).toBeGreaterThan(15);
  expect(bad).toEqual([]);
});
