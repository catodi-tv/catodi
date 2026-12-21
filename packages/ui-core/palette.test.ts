import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  chipLook,
  color,
  contrastRatio,
  genreColor,
  genreGrounds,
  glassBlur,
  glassLook,
  mix,
  shadow,
  stateFill,
  stateMix,
  tokenKey,
} from "./palette.ts";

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

const opacityToken = (name: string) => tokens.opacity.tokens.find((t) => t.name === name)?.value ?? "";
const surfaces = ["ink0", "ink1", "ink2", "ink3"] as const;
const hex = (c: string) => /^#[0-9a-f]{6}$/i.test(c);

test("contrastRatio matches the WCAG reference values", () => {
  expect(contrastRatio("#FFFFFF", "#000000")).toBeCloseTo(21, 5);
  expect(contrastRatio("#777777", "#FFFFFF")).toBeCloseTo(4.48, 2);
  expect(contrastRatio("#123456", "#123456")).toBe(1);
});

test("every colour token of tokens.json exists with its Cinema value", () => {
  for (const tk of tokens.color.tokens) {
    const want = typeof tk.value === "string" ? tk.value : String(tk.value.cinema);
    expect(color[tokenKey(tk.name) as keyof typeof color] as string, tk.name).toBe(want);
  }
});

test("the shadows are the Cinema ones of tokens.json", () => {
  // focus-bloom stays in the JSON for the web TV apps; Android TV uses `tvFocus` (below).
  for (const tk of tokens.shadow.tokens) {
    if (tk.name === "focus-bloom") continue;
    const key = tokenKey(tk.name) as keyof typeof shadow;
    expect(shadow[key] as string).toBe(String(tk.value.cinema));
  }
});

test("the Android TV focus shadow is the amber ring only: no second shadow, no blur", () => {
  expect(shadow.tvFocus.includes(",")).toBe(false);
  const [x, y, blur, spread] = shadow.tvFocus.split(" ").map(Number.parseFloat);
  expect([x, y, blur, spread]).toEqual([0, 0, 0, 4]);
});

test("cream and sand meet 4.5:1 on every ink; dust on ink0–ink2 only (its token usage says so)", () => {
  for (const bg of surfaces) {
    for (const fg of ["cream", "sand", "danger", "available", "requested"] as const)
      expect(contrastRatio(color[fg], color[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  }
  for (const bg of ["ink0", "ink1", "ink2"] as const)
    expect(contrastRatio(color.dust, color[bg]), `dust on ${bg}`).toBeGreaterThanOrEqual(4.5);
});

test("the scrubber track and buffered part are cream 25% (player-v1-spec `color.track`), played amber stands out", () => {
  expect(color.track).toBe("rgba(246,236,221,0.25)");
  expect(color.buffered).toBe(color.track);
  // Laid on ink-000 the track is #46423d.
  expect(mix(color.ink0, color.track, 1)).toBe("rgba(70,66,61,1)");
  expect(contrastRatio("#46423d", color.ink0)).toBeGreaterThanOrEqual(1.9);
  expect(contrastRatio(color.amber, "#46423d")).toBeGreaterThanOrEqual(3);
});

test("labels on amber are readable in every state", () => {
  for (const bg of ["amber", "amberHot", "amberPressed"] as const)
    expect(contrastRatio(color.onAmber, color[bg]), `onAmber on ${bg}`).toBeGreaterThanOrEqual(4.5);
});

test("the amber focus ring stands out from every surface (3:1, WCAG 1.4.11)", () => {
  for (const bg of surfaces) expect(contrastRatio(color.amber, color[bg])).toBeGreaterThanOrEqual(3);
});

test("the initial on every avatar ground is readable (3:1, large bold text)", () => {
  for (const bg of ["avatar1", "avatar2", "avatar3", "avatar4"] as const) {
    expect(hex(color[bg])).toBe(true);
    expect(contrastRatio(color.onAvatar, color[bg]), bg).toBeGreaterThanOrEqual(3);
  }
});

test("state colours mix the label into the fill, as the boards' color-mix does", () => {
  // Opaque fill: ink-300 with 8% cream.
  expect(mix(color.ink3, color.cream, 0.08)).toBe("rgba(55,48,41,1)");
  // Transparent fill (ghost, outline): just the label at 8% / 16%.
  expect(mix("transparent", color.cream, 0.08)).toBe("rgba(246,236,221,0.08)");
  expect(stateFill("transparent", color.sand, { pressed: true })).toBe("rgba(205,189,168,0.16)");
  // Translucent fill (glass): stays translucent, a little more opaque and lighter.
  const glass = mix(color.glass, color.cream, 0.16);
  expect(glass).toBe("rgba(246,236,221,0.278)");
  expect(stateFill(color.ink3, color.cream, {})).toBe(color.ink3);
  expect(stateFill(color.ink3, color.cream, { hovered: true, pressed: true })).toBe(mix(color.ink3, color.cream, 0.16));
  expect<number>(stateMix.hover).toBe(Number.parseFloat(opacityToken("state-hover")) / 100);
  expect<number>(stateMix.press).toBe(Number.parseFloat(opacityToken("state-press")) / 100);
});

test("genre colours: the eight fixed ones by TMDB ID, any other one stable", () => {
  expect(genreColor("18")).toBe(color.coverPlum);
  expect(genreColor("99")).toBe(color.coverMoss);
  expect(genreColor("10759")).toBe(color.coverRust);
  expect(genreGrounds).toContain(genreColor("10770") as never);
  expect(genreColor("10770")).toBe(genreColor("10770"));
});

test("glass is see-through with the blur, else the solid ink; text on it is checked against the solid", () => {
  expect(glassLook("bar", true)).toEqual({ backgroundColor: color.glassBar, backdropFilter: glassBlur });
  expect(glassLook("layer", true).backgroundColor).toBe(color.glassLayer);
  expect(glassLook("bar", false)).toEqual({ backgroundColor: color.ink1 });
  expect(glassLook("layer", false)).toEqual({ backgroundColor: color.ink2 });
  for (const bg of [color.ink1, color.ink2]) expect(contrastRatio(color.cream, bg)).toBeGreaterThanOrEqual(4.5);
});

test("chip look: on and off differ in fill, check and outline; focus changes none of it", () => {
  const on = chipLook(true, {});
  const off = chipLook(false, {});
  expect([on.fill, on.check, off.fill, off.check]).toEqual([color.cream, true, "transparent", false]);
  expect(on.border).not.toBe(off.border);
  for (const v of [true, false]) expect(chipLook(v, { focused: true })).toEqual(chipLook(v, {}));
  // Hover tints the fill only.
  expect({ ...chipLook(true, { hovered: true }), fill: "" }).toEqual({ ...on, fill: "" });
});
