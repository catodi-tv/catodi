import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Read, not imported: packages import only packages (architecture §2).
type Token = { name: string; value: string | Record<string, string> };
type Style = { name: string; fontSize: string; lineHeight: string; fontWeight: number; letterSpacing?: string };
type Tokens = {
  color: { tokens: Token[] };
  shadow: { tokens: { name: string; value: Record<string, string> }[] };
  spacing: { tokens: { name: string; value: string }[] };
  radius: { tokens: { name: string; value: string }[] };
  opacity: { tokens: { name: string; value: string }[] };
  type: { groups: { name: string; styles: Style[] }[] };
};
const tokens: Tokens = JSON.parse(
  readFileSync(join(import.meta.dir, "../../docs/design/catodi/system/tokens.json"), "utf8"),
);
const css = readFileSync(join(import.meta.dir, "tokens.css"), "utf8");
// Biome formats the stylesheet (spaces after commas, line breaks), so values compare without white space.
// Biome drops trailing decimal zeros in CSS (0.80 -> 0.8); tokens.json keeps them.
const bare = (v: string | undefined) => v?.replace(/\s+/g, "").replace(/(\.\d*?[1-9])0+(?!\d)/g, "$1");
const vars = new Map([...css.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], bare(m[2])]));

test("every colour and shadow token is a CSS variable with its Cinema value", () => {
  for (const tk of [...tokens.color.tokens, ...tokens.shadow.tokens])
    expect(vars.get(tk.name), tk.name).toBe(bare(typeof tk.value === "string" ? tk.value : tk.value.cinema));
});

test("every spacing, radius and opacity token is a CSS variable", () => {
  for (const tk of [...tokens.spacing.tokens, ...tokens.radius.tokens, ...tokens.opacity.tokens])
    expect(vars.get(tk.name), tk.name).toBe(bare(tk.value));
});

test("the TV type scale: every tv-* style, none below 22px", () => {
  const tv = tokens.type.groups.find((g) => g.name === "TV")?.styles ?? [];
  expect(tv.length).toBeGreaterThan(0);
  for (const s of tv) {
    const rule = new RegExp(
      `\\.${s.name} \\{\\s*font-size: ${s.fontSize};\\s*line-height: ${s.lineHeight};\\s*font-weight: ${s.fontWeight};`,
    );
    expect(css, s.name).toMatch(rule);
  }
  for (const m of css.matchAll(/font-size:\s*(\d+)px/g)) expect(Number(m[1])).toBeGreaterThanOrEqual(22);
});

test("the font files exist and focus animates transform only", () => {
  for (const m of css.matchAll(/url\("([^"]+)"\)/g))
    expect(existsSync(join(import.meta.dir, m[1] as string)), m[1]).toBe(true);
  for (const m of css.matchAll(/transition:\s*([^;]+);/g)) expect(m[1]).toMatch(/^(transform\b|none)/);
});
