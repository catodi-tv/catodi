import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// A household downloads these from docs.catodi.tv: every Catodi image in them is the published one.
const root = join(import.meta.dir, "..");

test("the household compose files name the published images", () => {
  for (const f of ["deploy/compose.yaml", "deploy/compose.music.yaml"]) {
    const images = [...readFileSync(join(root, f), "utf8").matchAll(/^[ #]*image: (\S*catodi\S*)/gm)].map((m) => m[1]);
    expect(images.length).toBeGreaterThan(0);
    expect(images.filter((i) => !/^ghcr\.io\/catodi-tv\/[a-z-]+:latest$/.test(i ?? ""))).toEqual([]);
  }
});
