// The Catodi palette: the Cinema theme of docs/design/catodi/system/tokens.json (Catodi is dark only, D20), and the
// contrast maths that keeps it readable. Pure, no react-native import, so bun test covers it. palette.test.ts checks
// every colour token of the JSON against this table (`tokenKey` maps the design name to the key here).

export const color = {
  /** Grounds: page, sunken (tab bar, sidebar, placeholders), raised (sheets, menus, groups), controls on raised. */
  ink0: "#0b0908",
  ink1: "#12100d",
  ink2: "#1b1713",
  ink3: "#262019",
  /** Hairlines, dividers, progress tracks, the idle input border. */
  line: "#3b3128",
  /** The scrubber's unplayed track and, laid over it, the buffered part (player-v1-spec `color.track`). */
  track: "rgba(246,236,221,0.25)",
  buffered: "rgba(246,236,221,0.25)",
  /** Text: primary, secondary, tertiary (tertiary on ink0–ink2 only). */
  cream: "#f6ecdd",
  sand: "#cdbda8",
  dust: "#9a8b7a",
  /** Amber ("glow"): the one primary action, focus, progress, the playing row. Nothing else. */
  amber: "#f6b648",
  amberHot: "#ffdfa3",
  amberPressed: "#d99a2e",
  /** Text and marks on amber. */
  onAmber: "#1e1206",
  /** Selected background, always with an amber border or check. */
  glowFill: "rgba(246,182,72,0.12)",
  /** The CRT bloom behind the logo, the hero play button and TV focus; never a text ground. */
  glowHaze: "rgba(246,182,72,0.22)",
  /** Logo details only. */
  detail: "#1e1206",
  /** Status, always with a word or icon: arrived, on its way (blue, never amber), errors. */
  available: "#bdf2cf",
  requested: "#a9c8f2",
  danger: "#ffa08f",
  /** Scrim behind sheets and under text on backdrops. */
  veil: "rgba(11,9,8,0.62)",
  /** Profile avatar grounds and the initial on them. */
  avatar1: "#b4532a",
  avatar2: "#3f6b5c",
  avatar3: "#5b4a86",
  avatar4: "#7a5a2a",
  onAvatar: "#ffffff",
  /** Catodi Music's generated covers; here so the token set stays whole. */
  coverTeal: "#2f5d4f",
  coverPlum: "#4a2c66",
  coverRust: "#8e3b2a",
  /** Genre tiles on Home (cream text only) and generated covers. */
  coverOchre: "#6e5126",
  coverIndigo: "#2c3d6b",
  coverWine: "#6b2638",
  coverMoss: "#46552a",
  coverSlate: "#3a4650",
  /** Scrolled header and sticky title bar, with backdrop blur (solid on TV). */
  glassBar: "rgba(11,9,8,0.80)",
  /** Menus, popovers, dialogs and track menus, with backdrop blur (solid on TV). */
  glassLayer: "rgba(27,23,19,0.88)",
  /** The `glass` button over artwork (bundle.css `.btn.glass`). */
  glass: "rgba(246,236,221,0.14)",
} as const;

export type ColorName = keyof typeof color;

const renamed: Record<string, ColorName> = {
  "ink-000": "ink0",
  "ink-100": "ink1",
  "ink-200": "ink2",
  "ink-300": "ink3",
  glow: "amber",
  "glow-hot": "amberHot",
  "glow-pressed": "amberPressed",
  "on-glow": "onAmber",
};

/** The key in `color` for a design token name: `ink-000` → `ink0`, `glow-fill` → `glowFill`, `avatar-1` → `avatar1`. */
export const tokenKey = (name: string): string =>
  renamed[name] ?? name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** Box shadows (react-native and the web take the CSS string). */
export const shadow = {
  /** Keyboard focus on web and phone: a 3px ink gap, then a 3px amber ring. */
  focusRing: `0 0 0 3px ${color.ink0}, 0 0 0 6px ${color.amber}`,
  /** Android TV focus: the sharp 4px amber ring only, no blur (DESIGN-8), with scale 1.08. The web TV apps still use `focus-bloom`. */
  tvFocus: `0 0 0 4px ${color.amber}`,
  /** Menus, popovers, toasts. Never cards. */
  float: "0 16px 48px rgba(0,0,0,0.55)",
  /** The haze behind the hero's play button (bundle.css `.btn.hero-glow`). */
  heroGlow: "0 0 40px 6px rgba(246,182,72,0.28)",
} as const;

const channel = (v: number) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** WCAG relative luminance of a #RRGGBB colour. */
export function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// --- Glass (README "Build defaults" 1) -----------------------------------------------------------------------------

export type GlassKind = "bar" | "layer";
/** The blur of both glass kinds (`glass-blur` 20px, saturate 1.2). */
export const glassBlur = "blur(20px) saturate(1.2)";

/**
 * The fill of a glass surface: see-through with the blur where blur is on, else solid (`ink-100` for the bar,
 * `ink-200` for layers, as bundle.css without `backdrop-filter`). Text contrast is checked against the solid colour,
 * so the blur is decoration only.
 */
export const glassLook = (kind: GlassKind, blur: boolean): { backgroundColor: string; backdropFilter?: string } =>
  blur
    ? { backgroundColor: kind === "bar" ? color.glassBar : color.glassLayer, backdropFilter: glassBlur }
    : { backgroundColor: kind === "bar" ? color.ink1 : color.ink2 };

// --- Interaction states (README "Interaction states"): colour only -------------------------------------------------

/** Hover and pressed mix the control's own label colour into its fill (tokens.json `state-hover`, `state-press`). */
export const stateMix = { hover: 0.08, press: 0.16 } as const;

type Rgba = [r: number, g: number, b: number, a: number];
function rgba(css: string): Rgba {
  if (css === "transparent") return [0, 0, 0, 0];
  if (css.startsWith("#")) {
    const n = Number.parseInt(css.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const [r, g, b, a = 1] = (css.match(/[\d.]+/g) ?? []).map(Number);
  return [r ?? 0, g ?? 0, b ?? 0, a];
}

/**
 * `ink` laid over `fill` at `amount` (CSS `color-mix` of the boards, as one colour): the two layers composited
 * source-over, so a translucent or transparent fill stays translucent and the backdrop still shows through.
 */
export function mix(fill: string, ink: string, amount: number): string {
  const [fr, fg, fb, fa] = rgba(fill);
  const [ir, ig, ib, ia] = rgba(ink);
  const top = ia * amount;
  const a = top + fa * (1 - top);
  if (a === 0) return "transparent";
  const ch = (i: number, f: number) => Math.round((i * top + f * fa * (1 - top)) / a);
  return `rgba(${ch(ir, fr)},${ch(ig, fg)},${ch(ib, fb)},${Math.round(a * 1000) / 1000})`;
}

/** A control's fill in its state: rest, hover (8% of its label colour) or pressed (16%). Pressed wins. */
export const stateFill = (fill: string, ink: string, s: { hovered?: boolean; pressed?: boolean }) =>
  s.pressed ? mix(fill, ink, stateMix.press) : s.hovered ? mix(fill, ink, stateMix.hover) : fill;

/**
 * An on/off chip's look (owner, 13 Dec 2026: on or off must read while focused, from 3 m on a TV): on = cream fill, ink
 * text, a check in an ink disc; off = no fill, an outline and an empty ring, cream text. Hover and press tint the fill;
 * focus is drawn on top (ring, TV scale) and never changes any of these.
 */
export const chipLook = (on: boolean, s: { hovered?: boolean; pressed?: boolean; focused?: boolean }) => ({
  fill: stateFill(on ? color.cream : "transparent", on ? color.ink0 : color.cream, s),
  ink: on ? color.ink0 : color.cream,
  border: on ? color.cream : color.line,
  mark: on ? color.ink0 : "transparent",
  ring: on ? color.ink0 : color.sand,
  check: on,
});

// --- Genre colours (README "Home rhythm") --------------------------------------------------------------------------

/** The eight genre grounds, in the order other genres cycle through them. Text on them is cream only. */
export const genreGrounds = [
  color.coverPlum,
  color.coverRust,
  color.coverOchre,
  color.coverSlate,
  color.coverTeal,
  color.coverWine,
  color.coverIndigo,
  color.coverMoss,
] as const;
/** Fixed grounds by TMDB genre ID (movie and TV lists): Drama, Action, Comedy, Thriller, Adventure, Crime, … */
const fixedGenres: Record<string, string> = {
  "18": color.coverPlum,
  "28": color.coverRust,
  "10759": color.coverRust,
  "35": color.coverOchre,
  "53": color.coverSlate,
  "12": color.coverTeal,
  "80": color.coverWine,
  "16": color.coverIndigo,
  "99": color.coverMoss,
};
/** A genre's ground, the same on every visit and device: fixed for the eight, else by its ID. */
export function genreColor(id: string): string {
  const fixed = fixedGenres[id];
  if (fixed) return fixed;
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return genreGrounds[h % genreGrounds.length] as string;
}
