// The design run's measurements (design.ts): pure functions over screenshots and page surveys, unit-tested in
// design.test.ts with synthetic inputs, plus the scripts the run evaluates in the page. Each check produces named
// findings per route, never one pass/fail:
//   contrast        text over an image or backdrop below WCAG 4.5:1 (3:1 for 24px+, or 18.66px+ bold), measured
//                   against the rendered pixels behind the text (a screenshot with every text made transparent)
//   backdrop-edge   a hard horizontal luminance step where a backdrop ends, instead of a fade into the page ground
//   hairline        one bright row at the bottom of a backdrop (the image showing through the veil's last row)
//   layout-shift    the sum of layout-shift entries from navigation to settled, above 0.1
//   hover-moves, press-moves  a control whose box or transform changes on hover or mousedown (states are colour only)
//   edge-click      a click 1px inside a control's edge that does not end on it
//   duplicate-nav   a top tab bar and a separate Back button on one screen
//   repeated-title  the page's title shown a second time (an original title equal to the title)
//   board-text, board-layout  the route against its board: board labels missing, or shared labels displaced/resized
//   title-twice     a title in two places on Home (README "Home rhythm": each title once; genre tiles, box sets exempt)
//   back-place      a page's Back control off the one place (README build default 7: 48px gutter centred in the 72px
//                   top row on desktop and tablet, 16px under the safe area on a phone, tv-safe-x × tv-safe-y on TV)
//   header-text     after scrolling, page text drawn over the top bar, or showing through a bar without a surface
//                   (build default 2: the bar turns glass-bar once the hero has passed under it, so the hero's own
//                   text under a still transparent bar, while the hero's bottom is below the bar's, is designed)
//   header-geometry the top bar or phone header taller or shorter than its row (88px top bar, 72px Back row, 56px
//                   phone header, under the safe area), a control in it (logo, tabs, chips, search, avatar) off the
//                   row's centre line by more than 2px, or the bar moving between the top and a scrolled page
//   glass-contrast  text on a glass surface below WCAG against the surface's solid colour (build default 1: the blur
//                   is decoration only)
import { strings } from "@catodi/i18n";

export type Check =
  | "contrast"
  | "backdrop-edge"
  | "hairline"
  | "layout-shift"
  | "hover-moves"
  | "press-moves"
  | "edge-click"
  | "duplicate-nav"
  | "repeated-title"
  | "board-text"
  | "board-layout"
  | "title-twice"
  | "back-place"
  | "header-text"
  | "header-geometry"
  | "glass-contrast";
export const CHECKS: Check[] = [
  "contrast",
  "backdrop-edge",
  "hairline",
  "layout-shift",
  "hover-moves",
  "press-moves",
  "edge-click",
  "duplicate-nav",
  "repeated-title",
  "board-text",
  "board-layout",
  "title-twice",
  "back-place",
  "header-text",
  "header-geometry",
  "glass-contrast",
];
export type Finding = { route: string; check: Check; element: string; value: string; threshold: string };

// --- Colour ------------------------------------------------------------------------------------------------------

export type Rgb = [number, number, number];
export type Rgba = [number, number, number, number];

/** `rgb(…)` / `rgba(…)` / `#rrggbb` → [r, g, b, a] with a in 0..1; null for anything else (gradients, keywords). */
export function parseColor(css: string): Rgba | null {
  const hex = css.trim().match(/^#([0-9a-f]{6})$/i)?.[1];
  if (hex) return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).concat(1) as Rgba;
  const m = css.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/);
  if (!m) return null;
  const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? Number.parseFloat(m[4]) / 100 : Number(m[4]);
  return [Number(m[1]), Number(m[2]), Number(m[3]), a];
}

const lin = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
/** WCAG relative luminance of an sRGB colour (0..255 channels). */
export const luminance = ([r, g, b]: Rgb) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
/** WCAG contrast ratio, 1..21. */
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
/** A colour with alpha over an opaque background. */
export const blend = ([r, g, b, a]: Rgba, bg: Rgb): Rgb => [
  r * a + bg[0] * (1 - a),
  g * a + bg[1] * (1 - a),
  b * a + bg[2] * (1 - a),
];
/** WCAG 1.4.3: 3:1 for large text (24px, or 18.66px bold), else 4.5:1. */
export const contrastNeeded = (px: number, weight: number) => (px >= 24 || (px >= 18.66 && weight >= 700) ? 3 : 4.5);

// --- Pixels ------------------------------------------------------------------------------------------------------

/** An RGB picture, 3 bytes per pixel, rows top to bottom. */
export type Picture = { w: number; h: number; data: Uint8Array };
export type Box = [x: number, y: number, w: number, h: number];

const at = (p: Picture, x: number, y: number): Rgb => {
  const i = (y * p.w + x) * 3;
  return [p.data[i] as number, p.data[i + 1] as number, p.data[i + 2] as number];
};
/** The q-quantile (0..1) of a list. */
export const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))] ?? Number.NaN;
};

/**
 * Contrast of a text colour against the pixels in its box (device pixels): `low` is the 10th percentile (the worst
 * tenth of the background, where a busy picture breaks the text), `median` the typical value. Null when the box is
 * off the picture.
 */
export function textContrast(p: Picture, box: Box, color: Rgba): { low: number; median: number } | null {
  const x0 = Math.max(0, Math.floor(box[0]));
  const y0 = Math.max(0, Math.floor(box[1]));
  const x1 = Math.min(p.w, Math.ceil(box[0] + box[2]));
  const y1 = Math.min(p.h, Math.ceil(box[1] + box[3]));
  if (x1 - x0 < 1 || y1 - y0 < 1) return null;
  // Big boxes are sampled on a grid: a display title is 50k pixels, a few thousand say the same.
  const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 4000)));
  const ratios: number[] = [];
  for (let y = y0; y < y1; y += step)
    for (let x = x0; x < x1; x += step) {
      const bg = at(p, x, y);
      ratios.push(contrast(blend(color, bg), bg));
    }
  return { low: quantile(ratios, 0.1), median: quantile(ratios, 0.5) };
}

/** Mean luma (Rec. 709 weights on the 0..255 values) of row y between x0 and x1. */
export function rowLuma(p: Picture, y: number, x0: number, x1: number): number {
  const yy = Math.min(p.h - 1, Math.max(0, Math.round(y)));
  const a = Math.max(0, Math.floor(x0));
  const b = Math.min(p.w, Math.ceil(x1));
  let sum = 0;
  for (let x = a; x < b; x++) {
    const [r, g, bl] = at(p, x, yy);
    sum += 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  }
  return b > a ? sum / (b - a) : 0;
}

/**
 * Around a backdrop's bottom edge (rows `y-6 .. y+5`, given as their lumas): `step` is how much brighter the last
 * rows of the picture are than the first rows below it (a hard edge instead of a fade into the ground), `spike` the
 * most one row stands out above both neighbours (a hairline), with its offset from the edge.
 */
export function edgeProfile(rows: number[], edge = 6): { step: number; spike: number; spikeAt: number } {
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
  const step = mean(rows.slice(Math.max(0, edge - 3), edge)) - mean(rows.slice(edge, edge + 3));
  let spike = 0;
  let spikeAt = 0;
  for (let i = 1; i < rows.length - 1; i++) {
    const s = (rows[i] as number) - Math.max(rows[i - 1] as number, rows[i + 1] as number);
    if (s > spike) [spike, spikeAt] = [s, i - edge];
  }
  return { step, spike, spikeAt };
}
/** The edge profile over `bands` vertical strips of x0..x1, worst strip first by step, then by spike. */
export function edgeBands(p: Picture, edge: number, x0: number, x1: number, bands = 8) {
  const all = Array.from({ length: bands }, (_, b) => {
    const a = x0 + ((x1 - x0) * b) / bands;
    const z = x0 + ((x1 - x0) * (b + 1)) / bands;
    return edgeProfile(Array.from({ length: 12 }, (_, i) => rowLuma(p, edge - 6 + i, a, z)));
  });
  return {
    step: Math.max(...all.map((e) => e.step)),
    spike: Math.max(...all.map((e) => e.spike)),
    spikeAt: all.reduce((m, e) => (e.spike > m.spike ? e : m)).spikeAt,
  };
}
/**
 * How much of the picture is still there `back` pixels above its bottom edge: the brightest strip's luma there
 * minus the ground's just below the edge. A backdrop that fades into the ground is (nearly) gone by then; one that
 * runs bright almost to its end reads as a hard edge where the page continues, even with a short ramp.
 */
export function edgeTail(p: Picture, edge: number, back: number, x0: number, x1: number, bands = 8): number {
  const ground = rowLuma(p, edge + 4, x0, x1);
  return (
    Math.max(
      ...Array.from({ length: bands }, (_, b) =>
        rowLuma(p, edge - back, x0 + ((x1 - x0) * b) / bands, x0 + ((x1 - x0) * (b + 1)) / bands),
      ),
    ) - ground
  );
}
/** CSS px above a backdrop's end where it must have faded to within TAIL levels of the ground. */
export const TAIL_PX = 64;
export const TAIL = 40;
/** Luma levels (of 255): a step this big on a dark page is a visible edge; a row this much above both is a line. */
export const EDGE_STEP = 6;
export const HAIRLINE = 6;

// --- Layout shift ------------------------------------------------------------------------------------------------

export type Shift = { value: number; hadRecentInput: boolean; sources?: string[] };
/** The summed layout shift without input-caused entries, and the elements that moved most often. */
export function clsSum(entries: Shift[]): { total: number; sources: string[] } {
  const own = entries.filter((e) => !e.hadRecentInput);
  const count = new Map<string, number>();
  for (const e of own) for (const s of e.sources ?? []) count.set(s, (count.get(s) ?? 0) + 1);
  return {
    total: own.reduce((s, e) => s + e.value, 0),
    sources: [...count.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([s]) => s),
  };
}
export const CLS_LIMIT = 0.1;

// --- Interaction states ------------------------------------------------------------------------------------------

/** A control's geometry: its box and those of its descendants, and every non-`none` transform among them. */
export type Geo = { box: Box; parts: Box[]; transforms: string[] };
/** What changed between two geometries (0.5px tolerance), or null. */
export function geoChange(a: Geo, b: Geo): string | null {
  const diff = (p: Box, q: Box) => p.some((v, i) => Math.abs(v - (q[i] as number)) > 0.5);
  if (diff(a.box, b.box))
    return `box ${a.box.map((v) => Math.round(v * 10) / 10).join(",")} → ${b.box.map((v) => Math.round(v * 10) / 10).join(",")}`;
  if (a.transforms.join("|") !== b.transforms.join("|"))
    return `transform ${a.transforms.join(" ") || "none"} → ${b.transforms.join(" ") || "none"}`;
  const moved = a.parts.findIndex((p, i) => b.parts[i] && diff(p, b.parts[i] as Box));
  if (moved >= 0 || a.parts.length !== b.parts.length) return `inner box ${moved >= 0 ? moved : "count"} moved`;
  return null;
}

// --- DOM heuristics ----------------------------------------------------------------------------------------------

export type TextNode = {
  text: string;
  box: Box;
  color: string;
  size: number;
  weight: number;
  overImage: boolean;
  tag: string;
  /** The background colour of the glass surface the text sits on (an ancestor with a backdrop filter or a glass class). */
  glass?: string | null;
};
/** A title shown on the page: its name, its id when the link names one (`/title/<id>`), the section head above it. */
export type Mention = { name: string; id: string | null; slot: string };
export type Survey = {
  /** Visible texts with their tight boxes (CSS px, page coordinates). */
  texts: (TextNode & { inControl?: boolean })[];
  /** Pictures (img, CSS background images, video) with their boxes. */
  images: { box: Box; src: string; veil: number | null }[];
  h1: string[];
  /** Visible items of a tab/nav bar in the top 140px. */
  tabs: string[];
  /** Names of the visible controls (navFindings keeps the Back ones). */
  back: string[];
  /** The visible Back controls (by name, in any UI language) with their boxes. */
  backs?: { name: string; box: Box }[];
  /** Titles under the main landmark (Home's hero heading and every title or play link), in page order. */
  mentions?: Mention[];
  path?: string;
  vw: number;
  vh: number;
};

const BACK = new Set(Object.values(strings).map((s) => (s as { back: string }).back.toLowerCase()));
export const isBack = (name: string) =>
  BACK.has(
    name
      .trim()
      .toLowerCase()
      .replace(/^[←‹<]\s*/, ""),
  );

export function navFindings(route: string, s: Survey): Finding[] {
  const tabs = s.tabs.filter((t) => !isBack(t));
  if (tabs.length >= 2 && s.back.length)
    return [
      {
        route,
        check: "duplicate-nav",
        element: `tabs (${tabs.slice(0, 4).join(", ")}) + "${s.back[0]}"`,
        value: `${tabs.length} tabs and a Back button`,
        threshold: "one of the two",
      },
    ];
  return [];
}

const norm = (t: string) =>
  t
    .replace(/^[^:]{1,24}:\s*/, "")
    .replace(/\s*\(\d{4}\)$/, "")
    .trim()
    .toLowerCase();
/** A text other than the heading that says the heading again (an "original title" equal to the title). */
export function repeatedTitle(route: string, s: Survey): Finding[] {
  const out: Finding[] = [];
  for (const h of s.h1) {
    const n = norm(h);
    if (n.length < 2) continue;
    // Near the heading only (the lines under a title), not the same name on a card further down.
    const head = s.texts.find((t) => t.tag === "H1" && t.text.trim() === h.trim());
    const near = (t: TextNode) => !head || (t.box[1] > head.box[1] - 80 && t.box[1] < head.box[1] + head.box[3] + 160);
    const others = s.texts.filter((t) => t.tag !== "H1" && !t.inControl && norm(t.text) === n && near(t));
    if (others.length)
      out.push({
        route,
        check: "repeated-title",
        element: `"${h}"`,
        value: `shown ${others.length + 1}×`,
        threshold: "once",
      });
  }
  return out;
}

/**
 * The route against its board, both at the board's size: labels the board shows that the route lacks, and shared
 * labels more than 48px away or 2px off in size. Only texts of 3+ characters found exactly once on each side count,
 * so repeated data (card names) does not pair up by accident.
 */
export function boardFindings(route: string, page: TextNode[], board: TextNode[]): Finding[] {
  const once = (xs: TextNode[]) => {
    const m = new Map<string, TextNode[]>();
    for (const t of xs) {
      const k = t.text.trim();
      if (k.length >= 3 && !/^\{\{/.test(k)) m.set(k, [...(m.get(k) ?? []), t]);
    }
    return new Map([...m].filter(([, v]) => v.length === 1).map(([k, v]) => [k, v[0] as TextNode]));
  };
  const p = once(page);
  const b = once(board);
  const out: Finding[] = [];
  const shared = [...b.keys()].filter((k) => p.has(k));
  const missing = [...b.keys()].filter((k) => !p.has(k));
  if (b.size >= 4 && shared.length / b.size < 0.5)
    out.push({
      route,
      check: "board-text",
      element: missing
        .slice(0, 5)
        .map((k) => `"${k.slice(0, 30)}"`)
        .join(", "),
      value: `${shared.length} of ${b.size} board texts on the route`,
      threshold: "≥ 50%",
    });
  for (const k of shared) {
    const x = p.get(k) as TextNode;
    const y = b.get(k) as TextNode;
    const d = Math.hypot(x.box[0] - y.box[0], x.box[1] - y.box[1]);
    if (d > 48 || Math.abs(x.size - y.size) > 2)
      out.push({
        route,
        check: "board-layout",
        element: `"${k.slice(0, 40)}"`,
        value: `${Math.round(d)}px away, ${x.size}px vs board ${y.size}px`,
        threshold: "≤ 48px, ±2px",
      });
  }
  return out;
}

const key = (t: string) => t.trim().toLowerCase();
/** The Continue watching row's head in every language: a continue hero is also in that row (V23, owner 1 Dec 2026). */
const CONTINUE_ROW = new Set(
  Object.values(strings).map((s) => (s as { rowContinue: string }).rowContinue.slice(0, 40)),
);
/**
 * Each title once on Home: a name under two section heads is a finding. Mentions pair up by name (Continue watching
 * links to the player, not the title); two links naming different title ids are different titles (a remake). The
 * hero and the Continue watching row together are allowed.
 */
export function titleTwice(route: string, mentions: Mention[]): Finding[] {
  const byName = new Map<string, Mention[]>();
  for (const m of mentions) if (m.name.trim()) byName.set(key(m.name), [...(byName.get(key(m.name)) ?? []), m]);
  const out: Finding[] = [];
  for (const ms of byName.values()) {
    const ids = new Set(ms.flatMap((m) => (m.id ? [m.id] : [])));
    const groups = ids.size > 1 ? [...ids].map((id) => ms.filter((m) => m.id === id)) : [ms];
    for (const g of groups) {
      const slots = [...new Set(g.map((m) => m.slot || "top"))];
      if (slots.length === 2 && slots.includes("hero") && slots.some((x) => CONTINUE_ROW.has(x))) continue;
      if (slots.length > 1)
        out.push({
          route,
          check: "title-twice",
          element: `"${g[0]?.name}"`,
          value: `in ${slots.join(", ")}`,
          threshold: "once per Home",
        });
    }
  }
  return out;
}

/** Where Back belongs at a width (CSS px): its left edge, and its top or (desktop) its centre line. */
export function backPlace(vw: number, tv: boolean): { x: number; top?: number; mid?: number } {
  if (tv) return { x: 96, top: 54 };
  return vw < 768 ? { x: 16, top: 16 } : { x: 48, mid: 36 };
}
/**
 * The page's Back control (the first one in the top-left quarter; a dialog's "Zurück" lower down is not it) against
 * its place, ±2px.
 */
export function backFindings(route: string, s: Pick<Survey, "backs" | "vw">, tv = false): Finding[] {
  const b = (s.backs ?? []).find((x) => x.box[1] < 160 && x.box[0] < s.vw / 2);
  if (!b) return [];
  const want = backPlace(s.vw, tv);
  const [x, y, , h] = b.box;
  const off: string[] = [];
  if (Math.abs(x - want.x) > 2) off.push(`left ${Math.round(x)}px`);
  if (want.top !== undefined && Math.abs(y - want.top) > 2) off.push(`top ${Math.round(y)}px`);
  if (want.mid !== undefined && Math.abs(y + h / 2 - want.mid) > 2) off.push(`centre ${Math.round(y + h / 2)}px`);
  if (!off.length) return [];
  return [
    {
      route,
      check: "back-place",
      element: `"${b.name}"`,
      value: off.join(", "),
      threshold:
        want.top !== undefined ? `left ${want.x}px, top ${want.top}px ±2` : `left ${want.x}px, centre ${want.mid}px ±2`,
    },
  ];
}

/** The top bar after scrolling (HEADER_JS): its surface and the page texts under it. */
export type HeaderScan = {
  bar: { box: Box; alpha: number; blur: boolean };
  /**
   * Page texts whose box meets the bar's; `covered` when the bar is what a pointer at their middle hits; `hero` when
   * the text is in the Home hero and the hero still reaches below the bar (the bar is transparent there by design).
   */
  under: { text: string; covered: boolean; hero?: boolean }[];
} | null;
/** The scrolled bar's surface must hide what passes under it: glass-bar (80%) or more, or a backdrop blur. */
export const BAR_ALPHA = 0.8;
export function headerFindings(route: string, h: HeaderScan): Finding[] {
  if (!h?.under.length) return [];
  const over = h.under.find((u) => !u.covered);
  if (over)
    return [
      {
        route,
        check: "header-text",
        element: `"${over.text.slice(0, 40)}"`,
        value: "drawn over the top bar",
        threshold: "under the bar",
      },
    ];
  if (h.bar.alpha >= BAR_ALPHA || h.bar.blur) return [];
  const through = h.under.filter((u) => !u.hero);
  if (!through.length) return [];
  return [
    {
      route,
      check: "header-text",
      element: `"${through[0]?.text.slice(0, 40)}" under the top bar`,
      value: `bar surface ${Math.round(h.bar.alpha * 100)}%, no blur`,
      threshold: `≥ ${BAR_ALPHA * 100}% or glass`,
    },
  ];
}

/**
 * The top bar or phone header as BAR_JS measures it: its box, its top padding (the safe area) and its controls
 * (outermost focusables: logo, tabs, chips, search, Wünsche, avatar, Back), in CSS px.
 */
export type BarScan = { vw: number; bar: Box; pad: number; items: { name: string; box: Box }[] } | null;
/** The bar's row under the safe area: phone header 56, the Back row 72 (title pages), the top bar 88. */
export const barRow = (vw: number, back: boolean) => (vw < 768 ? 56 : back ? 72 : 88);
/**
 * The bar's height against its row and each control's centre against the row's centre line, ±2px (owner, 26 Nov:
 * the glass bar was taller than its row, its content 10px from the top). With `before` (the same bar at the top of
 * the page), the bar must not have moved or changed height once scrolled (README build default 2).
 */
export function barFindings(route: string, scan: BarScan, before?: BarScan): Finding[] {
  if (!scan) return [];
  const out: Finding[] = [];
  const add = (element: string, value: string, threshold: string) =>
    out.push({ route, check: "header-geometry", element, value, threshold });
  const [, y, , h] = scan.bar;
  const row = barRow(
    scan.vw,
    scan.items.some((i) => isBack(i.name)),
  );
  const inner = h - scan.pad;
  if (Math.abs(inner - row) > 2) add("bar", `${Math.round(inner)}px tall under the safe area`, `${row}px ±2`);
  const mid = y + scan.pad + inner / 2;
  const off = scan.items
    .map((i) => ({ name: i.name, d: i.box[1] + i.box[3] / 2 - mid }))
    .filter((i) => Math.abs(i.d) > 2)
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
  if (off[0])
    add(
      off
        .slice(0, 4)
        .map((i) => `"${i.name.slice(0, 30)}"`)
        .join(", ") + (off.length > 4 ? ` and ${off.length - 4} more` : ""),
      `centre ${off[0].d > 0 ? "+" : ""}${Math.round(off[0].d)}px from the row's centre line`,
      "±2px",
    );
  if (before) {
    const [, by, , bh] = before.bar;
    if (Math.abs(by - y) > 1 || Math.abs(bh - h) > 1)
      add("bar", `top ${Math.round(by)}→${Math.round(y)}px, height ${Math.round(bh)}→${Math.round(h)}px`, "no move");
  }
  return out;
}

/** Text on glass against the glass's solid colour (its alpha dropped), as the README measures it. */
export function glassFindings(route: string, texts: TextNode[]): Finding[] {
  const out: Finding[] = [];
  const said = new Set<string>();
  for (const t of texts) {
    const g = t.glass ? parseColor(t.glass) : null;
    const fg = parseColor(t.color);
    if (!g || !fg || fg[3] === 0 || said.has(t.text)) continue;
    const solid: Rgb = [g[0], g[1], g[2]];
    const c = contrast(blend(fg, solid), solid);
    const need = contrastNeeded(t.size, t.weight);
    if (c >= need) continue;
    said.add(t.text);
    out.push({
      route,
      check: "glass-contrast",
      element: `"${t.text.slice(0, 50)}" (${t.size}px ${t.weight})`,
      value: `${c.toFixed(2)}:1 on ${t.glass}`,
      threshold: `${need}:1`,
    });
  }
  return out;
}

// --- Report ------------------------------------------------------------------------------------------------------

const cell = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");
export function findingsTable(findings: Finding[]): string {
  return [
    "| Check | Element | Measured | Threshold |",
    "|---|---|---|---|",
    ...findings.map((f) => `| ${f.check} | ${cell(f.element)} | ${cell(f.value)} | ${cell(f.threshold)} |`),
  ].join("\n");
}
export function countByCheck(findings: Finding[]): Record<Check, number> {
  return Object.fromEntries(CHECKS.map((c) => [c, findings.filter((f) => f.check === c).length])) as Record<
    Check,
    number
  >;
}

// --- In-page scripts (evaluated by agent-browser; plain ES2019, no imports) --------------------------------------

/** Survey of the page: texts (tight boxes from their text nodes), images, headings, top tabs and Back controls. */
export const SURVEY_JS = `(() => {
  const vis = (el) => { const s = getComputedStyle(el); if (s.visibility === "hidden" || s.display === "none") return false;
    let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
    return o > 0.05; };
  const box = (r) => [r.left + scrollX, r.top + scrollY, r.width, r.height];
  const inter = (a, b) => Math.max(0, Math.min(a[0]+a[2], b[0]+b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1]+a[3], b[1]+b[3]) - Math.max(a[1], b[1]));
  const images = [];
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 40 || !vis(el)) continue;
    const bg = getComputedStyle(el).backgroundImage;
    if (el.tagName === "IMG" || el.tagName === "VIDEO" || (bg && bg.includes("url(")))
      images.push({ box: box(r), src: (el.currentSrc || el.src || bg || "").slice(0, 120), veil: null });
  }
  // The veils over each picture (SVG gradients covering most of it): where the lowest one ends.
  const svgs = [...document.querySelectorAll("svg")].map((e) => box(e.getBoundingClientRect()));
  for (const i of images) {
    const over = svgs.filter((v) => inter(v, i.box) >= i.box[2] * i.box[3] * 0.5);
    i.veil = over.length ? Math.max(...over.map((v) => v[1] + v[3])) : null;
  }
  // The glass surface a text sits on: the nearest ancestor with a backdrop filter or a glass class, by its colour.
  // An opaque fill in between (a primary button on a glass dialog) is the text's ground instead: not on glass.
  const glassOf = (el) => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const s = getComputedStyle(e);
    const f = s.backdropFilter || s.webkitBackdropFilter;
    if ((f && f !== "none") || /\\bglass-(bar|layer)\\b/.test(String(e.className))) return s.backgroundColor;
    if (/^rgb\\(/.test(s.backgroundColor)) return null; } return null; };
  const texts = [];
  // Text under an open modal (a sheet over the page) sits behind its scrim on purpose: not read, not checked.
  const modal = [...document.querySelectorAll("[aria-modal=true]")].pop();
  for (const el of document.querySelectorAll("body *")) {
    if (/^(SCRIPT|STYLE|INPUT|TEXTAREA|SELECT|OPTION|svg|title)$/.test(el.tagName)) continue;
    const nodes = [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
    if (!nodes.length || !vis(el)) continue;
    const range = document.createRange();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nodes) { range.selectNodeContents(n); for (const r of range.getClientRects()) {
      if (!r.width || !r.height) continue; x0 = Math.min(x0, r.left); y0 = Math.min(y0, r.top); x1 = Math.max(x1, r.right); y1 = Math.max(y1, r.bottom); } }
    const s = getComputedStyle(el);
    // Lines a clamp (or any clipping box) hides still have rects: only the element's visible box counts.
    if (s.overflow !== "visible") { const e = el.getBoundingClientRect(); x0 = Math.max(x0, e.left); y0 = Math.max(y0, e.top); x1 = Math.min(x1, e.right); y1 = Math.min(y1, e.bottom); }
    if (!(x1 > x0) || !(y1 > y0)) continue;
    let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
    const b = [x0 + scrollX, y0 + scrollY, x1 - x0, y1 - y0];
    const area = b[2] * b[3];
    texts.push({ text: nodes.map((n) => n.textContent).join(" ").trim().slice(0, 120), box: b,
      color: o < 1 ? s.color.replace(/rgba?\\(([^)]*)\\)/, (m, inner) => { const p = inner.split(/[ ,/]+/).filter(Boolean); return "rgba(" + p[0] + "," + p[1] + "," + p[2] + "," + ((p[3] === undefined ? 1 : Number(p[3])) * o) + ")"; }) : s.color,
      size: Number.parseFloat(s.fontSize), weight: Number((s.fontFamily.match(/-(\\d00)\\b/) || [])[1] || s.fontWeight) || 400, tag: el.tagName === "H1" || el.getAttribute("aria-level") === "1" ? "H1" : el.tagName,
      // An outlined numeral (RankCard) is drawn by its stroke, not its fill: the fill colour says nothing.
      overImage: (!modal || modal.contains(el)) && Number.parseFloat(s.webkitTextStrokeWidth || "0") === 0 && images.some((i) => inter(i.box, b) >= area * 0.3),
      inControl: !!el.closest("a, button, [role=button], [role=link], [role=tab], [role=menuitem], nav, [role=navigation]"),
      glass: glassOf(el) });
  }
  const name = (el) => (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40);
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && vis(el); };
  const h1 = [...document.querySelectorAll("h1, [role=heading][aria-level='1']")].filter(shown).map((e) => e.textContent.trim());
  const tabs = [...document.querySelectorAll("[role=tab], nav a, nav [role=link], [role=navigation] a, [role=navigation] [role=link], [role=tablist] [role=button]")]
    .filter((e) => shown(e) && e.getBoundingClientRect().top < 140).map(name);
  const controls = [...document.querySelectorAll("a, button, [role=button], [role=link]")].filter(shown);
  const back = controls.map(name);
  const BACKS = ${JSON.stringify([...BACK])};
  // A sidebar's back link (Admin, Settings: boards SettingsDesk, AdminPeople) is a navigation entry, not the page's Back.
  const backs = controls.filter((e) => !e.closest("nav, [role=navigation]") && BACKS.includes(name(e).toLowerCase().replace(/^[←‹<]\\s*/, "")))
    .map((e) => ({ name: name(e), box: box(e.getBoundingClientRect()) }));
  // Titles in page order under the section head above them; the level-1 heading is the hero's (or the page's) title.
  const mentions = []; let slot = "";
  const main = document.querySelector("main, [role=main]") || document.body;
  for (const el of main.querySelectorAll("*")) {
    if ((el.getAttribute("role") === "heading" || /^H[1-6]$/.test(el.tagName)) && shown(el)) {
      const level = el.getAttribute("aria-level") || el.tagName.slice(1);
      slot = level === "1" ? "hero" : el.textContent.trim().slice(0, 40);
      if (level === "1") mentions.push({ name: el.textContent.trim(), id: null, slot });
      continue;
    }
    const m = el.tagName === "A" && (el.getAttribute("href") || "").match(/^\\/(title|play)\\/([^/?#]+)/);
    if (!m || !shown(el)) continue;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let label = "";
    for (let n; (n = w.nextNode()); ) { const x = n.textContent.trim(); if (x.length >= 2 && !/^[\\d\\s.,·#%]+$/.test(x)) { label = x; break; } }
    mentions.push({ name: label || name(el), id: m[1] === "title" ? m[2] : null, slot });
  }
  return { texts, images, h1, tabs: [...new Set(tabs)], back, backs, mentions, path: location.pathname, vw: innerWidth, vh: innerHeight };
})()`;

/**
 * Scrolls the page (or its scrolling box) down by a screen, then finds the top bar (a wide element at the top that
 * stayed put, outside the scrolled content or sticky in it) and the page texts under it. Null without a scroll or a
 * bar, or with a dialog open. The caller scrolls back.
 */
export const HEADER_JS = `(async () => {
  // An open dialog or sheet covers the bar with its scrim: nothing to check under it.
  if (document.querySelector("[aria-modal=true], [role=dialog]")) return null;
  const sc = [...document.querySelectorAll("body *")].find((e) => e.scrollHeight > e.clientHeight + 40 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) || document.scrollingElement;
  const max = sc.scrollHeight - sc.clientHeight; if (max < 40) return null;
  const top = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
  const bars = () => [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect();
    const s = getComputedStyle(e); return r.top <= 1 && r.bottom > 0 && r.width >= innerWidth * 0.6 && r.height >= 32 && r.height <= 200 && s.visibility !== "hidden"
      && (!sc.contains(e) || s.position === "sticky" || s.position === "fixed") && e.querySelector("a, button, [role=button], [role=link], [role=tab]"); });
  const before = new Map(bars().map((e) => [e, top(e).join()]));
  sc.scrollTop = Math.min(max, innerHeight);
  await new Promise((r) => setTimeout(r, 400));
  // The outermost element that stayed in place.
  const still = bars().filter((e) => before.get(e) === top(e).join());
  const bar = still.find((e) => !still.some((o) => o !== e && o.contains(e)));
  if (!bar) return null;
  const b = bar.getBoundingClientRect();
  let alpha = 0; let blur = false;
  for (const e of [bar, ...bar.querySelectorAll("*")]) { const r = e.getBoundingClientRect(); if (r.width * r.height < b.width * b.height * 0.9) continue;
    const s = getComputedStyle(e); const f = s.backdropFilter || s.webkitBackdropFilter; if (f && f !== "none") blur = true;
    const m = s.backgroundColor.match(/rgba?\\(([^)]*)\\)/); if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean); alpha = Math.max(alpha, p[3] === undefined ? 1 : p[3].endsWith("%") ? parseFloat(p[3]) / 100 : Number(p[3])); } }
  // Hit tests skip pointer-events: none, which a bar's frame often has: make the bar hittable while testing.
  const pe = document.createElement("style"); pe.textContent = "[data-dc-bar], [data-dc-bar] * { pointer-events: auto !important; }";
  bar.setAttribute("data-dc-bar", ""); document.head.appendChild(pe);
  const under = [];
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode()) && under.length < 20; ) {
    const el = n.parentElement; const x = n.textContent.trim(); if (!x || !el || bar.contains(el)) continue;
    const s = getComputedStyle(el); if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) continue;
    const range = document.createRange(); range.selectNodeContents(n); const r = range.getBoundingClientRect();
    // Only the part its scrolling and clipping boxes let show (content scrolled out of a box below the bar is gone).
    let y0 = Math.max(r.top, b.top); let y1 = Math.min(r.bottom, b.bottom); let x0 = Math.max(r.left, b.left); let x1 = Math.min(r.right, b.right);
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) { if (getComputedStyle(a).overflow === "visible") continue;
      const c = a.getBoundingClientRect(); y0 = Math.max(y0, c.top); y1 = Math.min(y1, c.bottom); x0 = Math.max(x0, c.left); x1 = Math.min(x1, c.right); }
    if (y1 - y0 < 4 || x1 - x0 < 4) continue;
    const hit = document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2);
    const hero = el.closest("[aria-roledescription=carousel]");
    under.push({ text: x.slice(0, 60), covered: !!hit && bar.contains(hit), hero: !!hero && hero.getBoundingClientRect().bottom > b.bottom });
  }
  pe.remove(); bar.removeAttribute("data-dc-bar");
  return { bar: { box: [b.left, b.top, b.width, b.height], alpha, blur }, under };
})()`;
/**
 * The top bar or phone header (a banner at the top, at least 60% wide) and its outermost controls, for barFindings.
 * Null on pages without one (admin, settings, a phone title page).
 */
export const BAR_JS = `(() => {
  const bar = [...document.querySelectorAll("header, [role=banner]")].find((e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
    return r.top <= 1 && r.bottom > 0 && r.width >= innerWidth * 0.6 && s.visibility !== "hidden" && s.display !== "none"; });
  if (!bar) return null;
  const box = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
  const all = [...bar.querySelectorAll("a, button, [role=button], [role=link], [tabindex]")].filter((e) => { const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; });
  const items = all.filter((e) => !all.some((o) => o !== e && o.contains(e)))
    .map((e, i) => { e.setAttribute("data-dc-bi", String(i)); return { name: (e.getAttribute("aria-label") || e.textContent || "").trim(), box: box(e) }; });
  return { vw: innerWidth, bar: box(bar), pad: parseFloat(getComputedStyle(bar).paddingTop) || 0, items };
})()`;
/** Scrolls the page's tallest scrolling box (or the document) down by a screen; false with nothing to scroll. */
export const SCROLL_SCREEN_JS = `(() => { const max = (e) => e.scrollHeight - e.clientHeight;
  const sc = [document.scrollingElement, ...[...document.querySelectorAll("body *")].filter((e) => /(auto|scroll)/.test(getComputedStyle(e).overflowY))].sort((a, b) => max(b) - max(a))[0];
  if (max(sc) < 40) return false; sc.scrollTop = Math.min(max(sc), innerHeight); return true; })()`;
/** Scrolls the page and its scrolling boxes back to the top. */
export const SCROLL_TOP_JS = `(() => { scrollTo(0, 0); for (const e of document.querySelectorAll("body *")) if (e.scrollTop) e.scrollTop = 0; return true; })()`;

/**
 * Shows only the backdrops (pictures at least 60% of the width), the veils over them and the page ground, or
 * undoes it: the edge and hairline checks then see no button or poster that happens to end on the same row.
 */
export const backdropsOnly = (on: boolean) =>
  on
    ? `(() => { const s = document.createElement("style"); s.id = "dc-bd"; s.textContent = "body * { visibility: hidden !important; } [data-dc-anc] { visibility: visible !important; } [data-dc-anc] > *:not([data-dc-anc]):not([data-dc-keep]) { visibility: hidden !important; } [data-dc-keep], [data-dc-keep] * { visibility: visible !important; }";
      const keep = (e) => { e.setAttribute("data-dc-keep", ""); for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) a.setAttribute("data-dc-anc", ""); };
      const big = [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); const bg = getComputedStyle(e).backgroundImage; return r.width >= innerWidth * 0.6 && (e.tagName === "IMG" || (bg && bg.includes("url("))); });
      big.forEach(keep);
      for (const v of document.querySelectorAll("svg")) { const r = v.getBoundingClientRect(); if (big.some((b) => { const q = b.getBoundingClientRect(); return Math.abs(q.left - r.left) < 2 && Math.abs(q.top - r.top) < 2 && Math.abs(q.width - r.width) < 2; })) keep(v); }
      document.head.appendChild(s); return big.length; })()`
    : `(() => { document.getElementById("dc-bd")?.remove(); document.querySelectorAll("[data-dc-keep],[data-dc-anc]").forEach((e) => { e.removeAttribute("data-dc-keep"); e.removeAttribute("data-dc-anc"); }); return true; })()`;

/** Makes every text transparent (shadows and the picture behind stay), or undoes it. */
export const transparentText = (on: boolean) =>
  on
    ? `(() => { const s = document.createElement("style"); s.id = "dc-clear"; s.textContent = "*, *::before, *::after, ::placeholder { color: transparent !important; -webkit-text-fill-color: transparent !important; caret-color: transparent !important; }"; document.head.appendChild(s); return true; })()`
    : `(() => { document.getElementById("dc-clear")?.remove(); return true; })()`;

/** Every layout-shift entry since navigation (buffered), with up to three moved elements each. */
export const SHIFTS_JS = `new Promise((done) => {
  const out = []; const desc = (n) => !n || n.nodeType !== 1 ? "" : n.tagName.toLowerCase() + (n.getAttribute("role") ? "[" + n.getAttribute("role") + "]" : "") + (n.getAttribute("aria-label") ? '"' + n.getAttribute("aria-label").slice(0, 24) + '"' : n.textContent ? ' "' + n.textContent.trim().slice(0, 24) + '"' : "");
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) out.push({ value: e.value, hadRecentInput: e.hadRecentInput, sources: (e.sources || []).map((s) => desc(s.node)).filter(Boolean).slice(0, 3) }); }).observe({ type: "layout-shift", buffered: true }); } catch (e) {}
  setTimeout(() => done(out), 300);
})`;

/** The largest scroll height on the page (the document or an inner scroller), so a tall viewport shows it all. */
export const CONTENT_HEIGHT_JS = `Math.max(document.documentElement.scrollHeight, ...[...document.querySelectorAll("body *")].filter((e) => e.scrollHeight > e.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)).map((e) => e.scrollHeight + e.getBoundingClientRect().top))`;

/** Marks up to `max` controls (one per look) with data-dc and lists them; destructive ones are left out. */
/** The viewport top of the first heading or text node that reads exactly `text` (−1: none). */
export const textTopJs = (text: string) =>
  `(() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode()); ) if (n.textContent.trim() === ${JSON.stringify(text)}) { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().top; } return -1; })()`;
/** Scrolls the page (or its scrolling box) so the text `text` sits at viewport top `y`, as on a board. */
export const scrollTextToJs = (text: string, y: number) =>
  `(() => { const top = ${textTopJs(text)}; if (top < 0) return false; const box = [...document.querySelectorAll("body *")].find((e) => e.scrollHeight > e.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) || document.scrollingElement; box.scrollTop += top - ${y}; return true; })()`;
export const controlsJs = (max: number) => `(() => {
  const risky = /abmelden|sign out|log out|löschen|delete|entfernen|remove|reset|widerrufen|revoke|beenden|stop/i;
  const seen = new Set(); const out = [];
  document.querySelectorAll("[data-dc]").forEach((e) => e.removeAttribute("data-dc"));
  for (const el of document.querySelectorAll("a[href], button, [role=button], [role=link], [role=tab], [role=checkbox], [role=radio], [role=switch], [role=menuitem]")) {
    const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    if (r.width < 8 || r.height < 8 || s.visibility === "hidden" || el.getAttribute("aria-disabled") === "true" || el.disabled) continue;
    if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) continue;
    const name = (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40);
    if (risky.test(name)) continue;
    const sig = (el.getAttribute("role") || el.tagName) + "|" + (el.className || "").toString().slice(0, 200) + "|" + Math.round(r.height / 4);
    if (seen.has(sig)) continue; seen.add(sig);
    el.setAttribute("data-dc", String(out.length));
    out.push({ i: out.length, name: (el.getAttribute("role") || el.tagName.toLowerCase()) + ' "' + name + '"', box: [r.left, r.top, r.width, r.height] });
    if (out.length >= ${max}) break;
  }
  return out;
})()`;

/** The geometry of control i (see Geo). */
export const geoJs = (i: number) => `(() => {
  const el = document.querySelector('[data-dc="${i}"]'); if (!el) return null;
  const b = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
  const all = [el, ...el.querySelectorAll("*")].slice(0, 40);
  return { box: b(el), parts: all.slice(1).map(b), transforms: all.map((e) => getComputedStyle(e).transform).filter((t) => t && t !== "none") };
})()`;

/** Swallows clicks (no control acts during the checks) and remembers where the last one landed. */
export const CLICK_TRAP_JS = `(() => { if (!window.__dcTrap) { window.__dcTrap = true; window.addEventListener("click", (e) => { window.__dcClick = e.target; e.preventDefault(); e.stopImmediatePropagation(); }, true); } window.__dcClick = null; return true; })()`;
export const clickedJs = (i: number) =>
  `(() => { const el = document.querySelector('[data-dc="${i}"]'); const t = window.__dcClick; window.__dcClick = null; return !!(el && t && el.contains(t)); })()`;
