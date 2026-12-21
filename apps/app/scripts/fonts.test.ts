import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { glyphSvg } from "../../../packages/ui-core/logos.ts";
import { FONTS } from "./fonts.ts";

const html = readFileSync(join(import.meta.dir, "../public/index.html"), "utf8");
const tokens = readFileSync(join(import.meta.dir, "../../../packages/ui-core/tokens.ts"), "utf8");

test("index.html declares and preloads every font file under the family font() uses", () => {
  for (const [family, spec] of Object.entries(FONTS)) {
    const file = `/fonts/${basename(spec)}`;
    expect(html).toContain(
      `font-family: "${family}";\n        src: url("${file}") format("truetype");\n        font-display: swap;`,
    );
    expect(html).toContain(`<link rel="preload" href="${file}" as="font" type="font/ttf" crossorigin />`);
  }
});

test("every web font stack names fallbacks that index.html declares", () => {
  expect(tokens).toContain(["Atkinson-$", "{weight}-fallback, Atkinson-$", "{weight}-fallback-wide"].join(""));
  for (const w of [400, 700, 800])
    for (const suffix of ["fallback", "fallback-wide"]) {
      const face = html.match(new RegExp(`font-family: "Atkinson-${w}-${suffix}";[^}]*size-adjust: ([\\d.]+)%`));
      expect(Number(face?.[1])).toBeGreaterThan(80);
    }
});

test("the static first paint draws the logo file as it is", () => {
  const shell = html.match(/<div id="splash" class="shell"[^>]*>(<svg[\s\S]*?<\/svg>)/)?.[1];
  expect(shell).toBe(glyphSvg);
});
