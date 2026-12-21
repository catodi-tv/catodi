import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { icons } from "./icons.ts";
import { glyphSvg, iconSvg } from "./logos.ts";

const design = join(import.meta.dir, "../../docs/design/catodi");
const boards = readdirSync(join(design, "screens")).filter((f) => f.endsWith(".dc.html"));

test("every i-* icon a Catodi board uses exists", () => {
  const used = new Set<string>();
  for (const b of boards)
    for (const m of readFileSync(join(design, "screens", b), "utf8").matchAll(/\bi-([a-z]+)\b/g))
      used.add(m[1] as string);
  for (const size of ["sm", "lg", "xl"]) used.delete(size);
  expect(used.size).toBeGreaterThan(30);
  for (const name of used) expect(icons, `i-${name}`).toHaveProperty(name);
});

test("the paths are the stylesheet's", () => {
  const css = readFileSync(join(design, "system/components/bundle.css"), "utf8");
  for (const [name, icon] of Object.entries(icons)) {
    const svg = decodeURIComponent(
      css.match(new RegExp(`\\.i-${name}\\{--m:url\\("data:image/svg\\+xml,(.*?)"\\)`))?.[1] ?? "",
    );
    for (const [, attrs] of icon.shapes) for (const v of Object.values(attrs)) expect(svg, name).toContain(`'${v}'`);
    if ("cut" in icon) expect(svg, name).toContain(`'${icon.cut}'`);
    if ("stroke" in icon) expect(svg).toContain(`stroke-width='${icon.stroke}'`);
    else expect(svg).not.toContain("stroke-width");
  }
});

test("the logos are the files, unchanged", () => {
  expect(glyphSvg).toBe(readFileSync(join(design, "system/logos/catodi-glyph.svg"), "utf8"));
  expect(iconSvg).toBe(readFileSync(join(design, "system/logos/catodi-icon.svg"), "utf8"));
});
