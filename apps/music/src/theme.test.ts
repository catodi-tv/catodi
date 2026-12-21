// The theme tables are tokens.json's values, and text stays readable in each theme.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { color, contrastRatio, mix, tokenKey } from "../../../packages/ui-core/palette.ts";
import { PALETTES, readAppearance, readTheme, resolveTheme, SHADOWS } from "./theme.ts";

type Token = { name: string; value: unknown };
const tokens = JSON.parse(
  readFileSync(join(import.meta.dir, "../../../docs/design/catodi/system/tokens.json"), "utf8"),
) as {
  color: { tokens: Token[] };
  shadow: { tokens: Token[] };
};

test("every Paper and Contrast colour and shadow is the token's value", () => {
  for (const th of ["paper", "contrast"] as const) {
    for (const tk of tokens.color.tokens) {
      const v = tk.value as unknown;
      if (typeof v !== "object" || v === null) continue;
      const key = tokenKey(tk.name);
      if (!(key in color)) continue;
      expect(PALETTES[th][key as keyof typeof color], `${th} ${tk.name}`).toBe((v as Record<string, string>)[th]);
    }
    for (const tk of tokens.shadow.tokens)
      expect(SHADOWS[th][tokenKey(tk.name) as keyof (typeof SHADOWS)["paper"]]).toBe(
        (tk.value as Record<string, string>)[th] as string,
      );
  }
});

test("primary and secondary text pass 4.5:1 on every ground; amber passes as text in Paper", () => {
  for (const p of Object.values(PALETTES))
    for (const ground of [p.ink0, p.ink1, p.ink2, p.ink3] as string[])
      for (const ink of [p.cream, p.sand] as string[]) expect(contrastRatio(ink, ground)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(PALETTES.paper.amber as string, PALETTES.paper.ink0 as string)).toBeGreaterThanOrEqual(4.5);
});

test("an unknown stored theme is Cinema", () => {
  expect(readTheme("paper")).toBe("paper");
  expect(readTheme("neon")).toBe("cinema");
  expect(readTheme(null)).toBe("cinema");
});

test("'like the system' follows the system's light or dark; the other picks stay as they are", () => {
  expect(readAppearance("system")).toBe("system");
  expect(readAppearance("neon")).toBe("cinema");
  expect(resolveTheme("system", true)).toBe("paper");
  expect(resolveTheme("system", false)).toBe("cinema");
  expect(resolveTheme("contrast", true)).toBe("contrast");
  // A stored "system" is never a palette on its own.
  expect(readTheme("system")).toBe("cinema");
});

// Round 3: Paper's scrubber track was Cinema's cream 25% laid on a light ground, nearly invisible. The track is a
// token per theme now (player-v1-spec: `color.track` in Cinema, `color.line` in Paper and Contrast).
test("the scrubber track shows on every ground and the played amber shows on it, in all three themes", () => {
  const solid = (ground: string, over: string) =>
    `#${(mix(ground, over, 1).match(/[\d.]+/g) ?? [])
      .slice(0, 3)
      .map((n) => Number(n).toString(16).padStart(2, "0"))
      .join("")}`;
  expect(PALETTES.paper.track).toBe(PALETTES.paper.line);
  expect(PALETTES.contrast.track).toBe(PALETTES.contrast.line);
  for (const p of [color, { ...color, ...PALETTES.paper }, { ...color, ...PALETTES.contrast }])
    for (const g of [p.ink0, p.ink1, p.ink2]) {
      const track = solid(g, p.track);
      expect(contrastRatio(track, g), `track on ${g}`).toBeGreaterThanOrEqual(1.9);
      expect(contrastRatio(p.amber, track), `amber on ${track}`).toBeGreaterThanOrEqual(2);
      expect(solid(track, p.buffered)).not.toBe(track);
    }
});
