import { expect, test } from "bun:test";
import { FILMS, SERIES } from "./sources.ts";

test("public-domain entries keep the strict rule; CC entries carry a credit line", () => {
  for (const f of [...FILMS.filter((f) => !f.cc), ...SERIES]) {
    expect(f.year, f.name).toBeLessThan(1931);
    for (const a of f.authors) expect(a.died ?? 9999, `${f.name}: ${a.name}`).toBeLessThan(1956);
  }
  for (const f of FILMS.filter((f) => f.cc)) {
    expect(f.cc?.licence, f.name).toMatch(/^CC BY \d\.\d$/);
    expect(f.cc?.credit.length, f.name).toBeGreaterThan(10);
    expect(f.start, f.name).toBeUndefined(); // kept whole and unchanged
  }
  const slugs = [...FILMS, ...SERIES].map((f) => f.slug);
  expect(new Set(slugs).size).toBe(slugs.length);
});
