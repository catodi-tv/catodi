import { expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

mock.module("react-native", () => ({ Platform: { OS: "web", isTV: false } }));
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
const { gutter, navTab, radius, size, space, tvSafe, type } = await import("./tokens.ts");

const camel = (name: string) =>
  name === "title-1"
    ? "t1"
    : name === "title-2"
      ? "t2"
      : name === "title-3"
        ? "t3"
        : name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
const px = (v: string) => Number.parseFloat(v);

test("every type style of tokens.json exists with its size, line height and weight", () => {
  for (const group of tokens.type.groups)
    for (const s of group.styles) {
      const role: { fontSize?: number; lineHeight?: number; fontFamily?: string; letterSpacing?: number } =
        type[camel(s.name) as keyof typeof type];
      expect(role, s.name).toBeDefined();
      expect(role.fontSize, s.name).toBe(px(s.fontSize));
      expect(role.lineHeight, s.name).toBe(px(s.lineHeight));
      if (s.name !== "mono") expect(role.fontFamily, s.name).toContain(`Atkinson-${s.fontWeight}`);
      else expect(role.fontFamily).toContain("AtkinsonMono-500");
      if ("letterSpacing" in s && s.letterSpacing)
        expect(role.letterSpacing, s.name).toBeCloseTo(px(s.letterSpacing) * px(s.fontSize), 5);
    }
});

test("nothing on TV is smaller than 22px", () => {
  for (const [name, role] of Object.entries(type))
    if (name.startsWith("tv")) expect(role.fontSize ?? 0, name).toBeGreaterThanOrEqual(22);
});

test("every spacing and radius token exists", () => {
  for (const s of tokens.spacing.tokens) {
    const n = /^space-(\d+)$/.exec(s.name)?.[1];
    if (n) expect(space[Number(n) as keyof typeof space] as number, s.name).toBe(px(s.value));
  }
  for (const r of tokens.radius.tokens)
    expect(radius[r.name.slice(7) as keyof typeof radius] as number, r.name).toBe(px(r.value));
});

test("the top bar's tabs are TV buttons on TV, the size of Search and Wünsche beside them", () => {
  const tv = navTab(true);
  expect(tv.text.fontSize).toBe(type.tvLabel.fontSize);
  expect(tv.text.lineHeight).toBe(type.tvLabel.lineHeight);
  expect(tv.minHeight).toBe(size.tvButton);
  const desk = navTab(false);
  expect(desk.text.fontSize).toBe(type.label.fontSize);
  expect(desk.minHeight).toBe(size.touch);
});

test("on TV the page edge is the TV safe area, not the desktop gutter", () => {
  expect(gutter(1920, true)).toBe(tvSafe.x);
  expect(gutter(1920)).toBe(space[12]);
  expect(gutter(800)).toBe(space[6]);
  expect(gutter(375)).toBe(space[4]);
});
