// The pure rules behind the fix-round components (README "Build defaults (fix round)"): where Back sits, when the
// header turns glass, the track menu's filter, the offset stepper, the scrubber's maths and the hero's steps.
// No react-native import, so bun test covers them (rules.test.ts).

/** Window widths: phone below 768, tablet and desktop from there (README "Space, shape and layout"). */
const PHONE = 768;

/** The page's side padding by window width: phone 16, tablet 24, desktop 48 (tokens.ts `gutter` adds the TV). */
export const sidePad = (width: number) => (width < PHONE ? 16 : width < 1024 ? 24 : 48);

/**
 * Where Back's outer edge sits (README build default 7), from the safe area's top left: on the page's own left edge
 * (`sidePad`), centred in the 72px top row; on a phone 16px under the safe area; TV the TV safe area. Every page, the
 * player and the top bar take it from here, so Back never jumps when the page changes.
 */
export function backPlace(width: number, tv = false): { left: number; top: number } {
  if (tv) return { left: 96, top: 54 };
  return { left: sidePad(width), top: width < PHONE ? 16 : (72 - 44) / 2 };
}

/**
 * The hero logo's box: at most 420 x 140 (phone 260 x 90), shrunk to the logo's own aspect ratio, so the art starts
 * at the box's left edge in line with the overline and facts (a wider box would centre it). Without a ratio, the
 * full box.
 */
export function heroLogoSize(ratio: number | null | undefined, phone: boolean): { width: number; height: number } {
  const [w, h] = phone ? [260, 90] : [420, 140];
  if (!ratio || !Number.isFinite(ratio) || ratio <= 0) return { width: w, height: h };
  return ratio >= w / h ? { width: w, height: Math.round(w / ratio) } : { width: Math.round(h * ratio), height: h };
}

/** The bar turns glass after this much scroll on a page without a hero. */
export const BAR_SCROLL = 24;

/**
 * Whether the top bar is glass (README build default 2): over a hero it stays transparent until the hero's bottom
 * passes under the bar; without a hero (`heroBottom` undefined) after 24px.
 */
export const barGlass = (scrollY: number, barHeight: number, heroBottom?: number) =>
  heroBottom === undefined ? scrollY >= BAR_SCROLL : scrollY + barHeight >= heroBottom;

/**
 * A stack route's own path, from expo-router's route name and params ("browse/[kind]" with kind "movie" is
 * "/browse/movie", "lists/index" is "/lists"). A page lays out its frame (bar space, back row) for its own path, not
 * the one on top: a page that slides out keeps its layout while the next one slides in (Android jank, 30 Nov).
 */
export function routePath(name: string, params?: object): string {
  const p = (params ?? {}) as Record<string, unknown>;
  const parts = name
    .split("/")
    .filter((s) => s !== "index")
    .map((s) => s.replace(/^\[(?:\.\.\.)?(.+)\]$/, (_, k: string) => [p[k] ?? ""].flat().join("/")));
  return `/${parts.join("/")}`;
}

/** A tab switch slides toward its tab: forward (push) to a later tab, back (pop) to an earlier one. */
export const tabSlide = (from: number, to: number): "push" | "pop" => (to >= 0 && from > to ? "pop" : "push");

/**
 * What a press on the tab `href` does, from the Back stack's paths (the open page last) and `tabOf` (a path's place in
 * the tab order, -1 for none): nothing on the tab's own page; back to the tab when it is already in the stack, so it
 * is never there twice (a tab pressed on a page pushed over it); else a switch sliding toward it (`tabSlide`) from the
 * nearest tab in the stack, so from a pushed page too a tab further left comes in from the left.
 */
export function tabGo(
  stack: readonly string[],
  href: string,
  tabOf: (path: string) => number,
): "back" | "push" | "pop" | null {
  if (stack.at(-1) === href) return null;
  if (stack.slice(0, -1).includes(href)) return "back";
  const from = stack.map(tabOf).findLast((i) => i >= 0) ?? -1;
  return tabSlide(from, tabOf(href));
}

/** What a page's frame hands over on focus: its Stack's navigation (`seatStack`). */
type StackNav = {
  getState(): { index: number; routes: readonly { key: string; name: string; params?: object }[] };
};
let seat: StackNav | null = null;

/** Call from every Stack page's frame when it gains focus, so the shell can read the stack (`stackPaths`). */
export const seatStack = (nav: StackNav) => {
  seat = nav;
};

/** The paths of the focused Stack's routes up to the open page, and the open route's key (`seatStack`). */
export function stackNow(): { paths: string[]; top: string | null } {
  const s = seat?.getState();
  if (!s) return { paths: [], top: null };
  const routes = s.routes.slice(0, s.index + 1);
  return { paths: routes.map((r) => routePath(r.name, r.params)), top: routes.at(-1)?.key ?? null };
}

/** From this many rows on, a track menu gets its filter field (README build default 3). */
export const FILTER_FROM = 12;

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

type Filterable = { label: string; sub?: string; detail?: string };

/**
 * The sections of a menu whose rows match `query` in their label, second line or detail (case and accents ignored),
 * empty sections dropped. An empty query keeps everything.
 */
export function filterSections<I extends Filterable, S extends { items: readonly I[] }>(
  sections: readonly S[],
  query: string,
): S[] {
  const q = fold(query.trim());
  if (!q) return [...sections];
  return sections
    .map((s) => ({ ...s, items: s.items.filter((i) => fold([i.label, i.sub, i.detail].join(" ")).includes(q)) }))
    .filter((s) => s.items.length > 0);
}

/**
 * The row a menu opens on with a remote (APP-12): the selected one, else the first. An index over every section's rows
 * in order, as the menu lists them.
 */
export const menuFocusRow = (sections: readonly { items: readonly { selected?: boolean }[] }[]) =>
  Math.max(
    0,
    sections.flatMap((s) => s.items).findIndex((i) => i.selected),
  );

/**
 * The row a key moves a menu's focus to, from row `at` of `n` (↑ and ↓ go round, Home and End to the ends), or null.
 * `at` -1 is the filter field: ↓ goes to the `ticked` row, else the first, ↑ to the last, and Home and End stay its own.
 */
export function menuStep(key: string, at: number, n: number, ticked = -1): number | null {
  if (!n) return null;
  if (key === "ArrowDown") return at < 0 ? Math.max(0, ticked) : (at + 1) % n;
  if (key === "ArrowUp") return (at > 0 ? at : n) - 1;
  if (at < 0) return null;
  return key === "Home" ? 0 : key === "End" ? n - 1 : null;
}

/** The audio offset stepper: 50 ms steps within ±2000 ms (README build default 4). */
export const OFFSET = { step: 50, max: 2000 } as const;

/** One step of a stepper, held inside ±`max` and snapped to the step. */
export const stepValue = (value: number, dir: 1 | -1, step: number = OFFSET.step, max: number = OFFSET.max) =>
  Math.max(-max, Math.min(max, Math.round(value / step) * step + dir * step));

/** A signed millisecond value as the stepper shows it: "+150 ms", "−50 ms", "0 ms". */
export const signedMs = (ms: number) => `${ms > 0 ? "+" : ms < 0 ? "−" : ""}${Math.abs(ms)} ms`;

/** The scrubber's time under a pointer at `x` on a bar `width` wide. */
export const scrubAt = (x: number, width: number, duration: number) =>
  width > 0 ? Math.max(0, Math.min(1, x / width)) * duration : 0;

/** The left edge of something `size` wide centred on `x`, kept inside a bar `width` wide. */
export const centreOn = (x: number, size: number, width: number) => Math.max(0, Math.min(x - size / 2, width - size));

/** The trickplay slot above the scrubber (README build default 5). */
export const TRICK = { width: 160, height: 90 } as const;

/**
 * Where a tile of a trickplay sheet lands in the 160×90 slot: the scale of the sheet and its offset, so the tile at
 * (`x`, `y`) of size `w`×`h` fills the slot.
 */
export function trickFit(tile: { x: number; y: number; w: number; h: number }) {
  const scale = tile.w > 0 ? TRICK.width / tile.w : 1;
  return { scale, left: -tile.x * scale, top: -tile.y * scale, height: Math.round(tile.h * scale) };
}

/**
 * The trickplay sheets loaded so far, so the slot shows a frame only once its sheet is there (the time alone before,
 * never an empty frame). `ready(uri, then)`: true once loaded; else starts `load` once and calls `then` when it did.
 * A failed load (a rejection, or `false` as React Native's `Image.prefetch` says it; the web resolves with nothing) is
 * asked again next time.
 */
export function sheetLoader(load: (uri: string) => Promise<unknown>) {
  const sheets = new Map<string, boolean>();
  return (uri: string, then: () => void): boolean => {
    const s = sheets.get(uri);
    if (s !== undefined) return s;
    sheets.set(uri, false);
    load(uri).then(
      (ok) => {
        if (ok === false) return sheets.delete(uri);
        sheets.set(uri, true);
        then();
      },
      () => sheets.delete(uri),
    );
    return false;
  };
}

/** Chapter gaps: the bar's parts between chapter starts, as fractions of the duration (README build default 5). */
export function chapterParts(starts: readonly number[], duration: number): [from: number, to: number][] {
  if (duration <= 0) return [[0, 1]];
  const cuts = [...new Set(starts.map((s) => s / duration).filter((f) => f > 0 && f < 1))].sort((a, b) => a - b);
  const edges = [0, ...cuts, 1];
  return edges.slice(1).map((to, i) => [edges[i] as number, to]);
}

/** The chapter the position is in (the last one that has started), or undefined before the first. */
export function chapterAt<T extends { startMs: number }>(chapters: readonly T[], ms: number): T | undefined {
  let at: T | undefined;
  for (const c of chapters) if (c.startMs <= ms) at = c;
  return at;
}

/**
 * Where the chapter keys go (W10.5): next is the start of the next chapter; previous is the start of this one, or of
 * the one before when less than 3 s into it (as a DVD player does). null: none that way (stay).
 */
export function chapterStep(chapters: readonly { startMs: number }[], ms: number, dir: 1 | -1): number | null {
  const starts = chapters.map((c) => c.startMs).sort((a, b) => a - b);
  if (dir === 1) {
    const n = starts.find((s) => s > ms);
    return n === undefined ? null : n;
  }
  const before = starts.filter((s) => s < ms - 3000);
  return before.length ? (before[before.length - 1] as number) : ms > 3000 ? 0 : null;
}

/** The hero after one step towards `dir`, or null at the start or end (the hero never wraps or turns by itself). */
export const heroStep = (index: number, count: number, dir: 1 | -1) => {
  const next = index + dir;
  return next >= 0 && next < count ? next : null;
};

/** A swipe's direction: at least 40px sideways and more sideways than up or down; 1 goes to the next. */
export const swipeDir = (dx: number, dy: number): 1 | -1 | 0 =>
  Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 1 : -1) : 0;

/** A box on screen, as `measureInWindow` gives it. */
export type Box = { x: number; y: number; w: number; h: number };

/**
 * Where a tooltip goes (README "Menus, tooltips, feedback": below the button, never covering it): below unless that
 * runs off the bottom, then above; centred unless that runs off a side, then flush with the button's near edge.
 */
export function tipPlace(
  b: Box,
  win: { w: number; h: number },
  tip = { w: 200, h: 36 },
  gap = 8,
): { above: boolean; align: "center" | "start" | "end" } {
  const mid = b.x + b.w / 2;
  return {
    above: b.y + b.h + gap + tip.h > win.h,
    align: mid - tip.w / 2 < gap ? "start" : mid + tip.w / 2 > win.w - gap ? "end" : "center",
  };
}

/**
 * Where a popover of `w`×`h` opens (build answer: popovers sit at their buttons): `at.x` is the button's right edge
 * (`from` "button") or the pointer's x; `at.y` is the button's bottom; `up` the button's top, for opening above it
 * when there is no room below. Always inside the window, `margin` from every edge.
 */
export function menuPlace(
  at: { x: number; y: number; from: "button" | "pointer" | "touch"; up?: number },
  size: { w: number; h: number },
  win: { w: number; h: number },
  margin = 16,
): { left: number; top: number } {
  const left = Math.max(margin, Math.min(at.from === "button" ? at.x - size.w : at.x, win.w - size.w - margin));
  const y = Math.max(margin, at.y);
  const below = y + size.h + margin <= win.h;
  const up = at.up ?? (at.from === "button" ? at.y - 52 : at.y);
  const above = up - size.h - (at.up === undefined ? 0 : 8);
  // Neither side has room: stay under the button, pushed up just far enough to fit (it may cover the button).
  const top = below ? y : above >= margin ? above : Math.max(margin, Math.min(y, win.h - size.h - margin));
  return { left, top };
}

/** How long the time stays over the scrubber after a key seek (W13.3, V9; 2 s per the DeskPlayerScrub note: the keys show what the mouse hover shows). */
export const KEY_PEEK_MS = 2000;

/** Where ← / → (Shift: 60 s) take the position, kept inside the file. */
export const keySeek = (pos: number, duration: number, dir: 1 | -1, shift = false) =>
  Math.max(0, Math.min(duration, pos + dir * (shift ? 60_000 : 10_000)));

/**
 * A bottom sheet over the system's navigation bar (Android draws edge to edge, a Modal too): a floating sheet (the
 * menu, `gap` above the foot) moves up by the bar, a flush one (Dialog, the player's panel) pads its content by it, so
 * its ground still reaches the foot. The inset is 0 on the web and on TV, so nothing moves there.
 */
export const sheetFoot = (inset: number, gap?: number) =>
  gap === undefined ? { paddingBottom: inset } : { bottom: gap + inset };

/** The TV boards are drawn on a 1920 wide stage (16:9, 1080 high). */
export const STAGE_WIDTH = 1920;

type Size = { width: number; height: number; scale: number; fontScale: number };
/** What React Native's Dimensions.set takes: dp sizes, or physical pixels with their scale (Android). */
export type DimsPayload = { window?: Size; screen?: Size; windowPhysicalPixels?: Size; screenPhysicalPixels?: Size };

/**
 * How much smaller the stage is drawn than it is laid out: 0.5 on a 1080p Android TV at 320 dpi (960 dp wide), 3/4 at
 * 213 dpi, 1 where the window is 1920 wide (tvOS, a TV at 160 dpi).
 */
export function stageFactor(d: DimsPayload): number {
  const px = d.windowPhysicalPixels;
  const w = px ? px.width / px.scale : (d.window?.width ?? STAGE_WIDTH);
  return w > 0 ? w / STAGE_WIDTH : 1;
}

/** The payload as the stage sees it: `f` times larger in dp, its pixel scale `f` times higher. */
export function staged(d: DimsPayload, f: number): DimsPayload {
  const dp = (s?: Size) => s && { ...s, width: s.width / f, height: s.height / f, scale: s.scale * f };
  const px = (s?: Size) => s && { ...s, scale: s.scale * f };
  return {
    ...d,
    window: dp(d.window),
    screen: dp(d.screen),
    windowPhysicalPixels: px(d.windowPhysicalPixels),
    screenPhysicalPixels: px(d.screenPhysicalPixels),
  };
}

/**
 * The QR scanner's gate (qr-scan.tsx): the camera reports a code on every frame it is in view, so the same code fires
 * again only once it was out of view for `quietMs`, and a different one only `quietMs` after the last fire. `at` is
 * the time in ms; true means hand the code on.
 */
export function scanGate(quietMs = 1500) {
  let fired: string | null = null;
  let firedAt = Number.NEGATIVE_INFINITY;
  let seen = Number.NEGATIVE_INFINITY;
  return (data: string, at: number): boolean => {
    if (!data) return false;
    if (data === fired) {
      const back = at - seen > quietMs;
      seen = at;
      if (!back) return false;
    } else if (at - firedAt <= quietMs) return false;
    fired = data;
    firedAt = at;
    seen = at;
    return true;
  };
}

/**
 * Whether a sideways row is at its start or its end (the desktop arrows hide there). A row keeps its scroll position
 * in a ref and sets state only when this changes (`sameEdges`), never once per scroll event: a state update per event
 * re-rendered the row every frame of a swipe (Home jank on Android, ar-perf).
 */
export const rowEdges = (x: number, view: number, content: number) => ({
  start: x <= 1,
  end: x + view >= content - 1,
});
export const sameEdges = (a: { start: boolean; end: boolean }, b: { start: boolean; end: boolean }) =>
  a.start === b.start && a.end === b.end;

/** Where a tab row scrolls to show a tab in its middle; null: the tab already shows, clear of the faded ends. */
export function tabScroll(
  tab: { x: number; w: number },
  pos: { x: number; view: number; content: number },
  fade: number,
): number | null {
  const most = Math.max(0, pos.content - pos.view);
  const left = tab.x >= pos.x + (pos.x > 1 ? fade : 0);
  const right = tab.x + tab.w <= pos.x + pos.view - (pos.x < most - 1 ? fade : 0);
  return left && right ? null : Math.min(most, Math.max(0, tab.x - (pos.view - tab.w) / 2));
}

/** The letters beside a list sorted by name: `#` is digits, signs and other scripts. */
export const LETTERS = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"] as const;

/** Where a tap on `letter` goes: where it starts, or the next one that has an entry; null past the end. */
export function letterStart(letter: string, starts: Record<string, number>): number | null {
  const on = LETTERS.slice((LETTERS as readonly string[]).indexOf(letter)).find((l) => l in starts);
  return on ? (starts[on] as number) : null;
}

/** The letter under a finger at `y` on a rail `height` high; past its ends the first or the last. */
export const letterAt = (y: number, height: number) =>
  LETTERS[Math.max(0, Math.min(LETTERS.length - 1, Math.floor((y / height) * LETTERS.length)))] as string;

/**
 * The rows to draw of a list with its full height on the page: from a screen above to a screen and a half below what
 * shows, `top` px of the list being above the screen (the page tells it every half screen, `halfScreens`).
 */
export function rowsNear(top: number, screen: number, step: number, rows: number) {
  const row = (y: number) => Math.max(0, Math.min(rows, y / step));
  return { from: Math.floor(row(top - screen)), to: Math.ceil(row(top + 2.5 * screen)) };
}

/** How far a page is scrolled, told every half screen only. */
export const halfScreens = (y: number, screen: number) => Math.max(0, Math.floor((2 * y) / screen)) * (screen / 2);

/**
 * How much of a virtualised list is mounted (FlatList): the first render holds `initial` items, then `window`
 * viewports' worth (half before, half after). A TV row keeps one screen of cards each side: enough for a held D-pad
 * (15 presses a second on an emulator slowed to 1.2 cores), and light on an old TV. Android phones also detach what is
 * off screen (never on TV, where a detached view cannot take focus).
 */
export function listWindow(kind: "page" | "row", tv: boolean, android: boolean) {
  const initial = kind === "page" ? (tv ? 3 : 4) : tv ? 8 : 6;
  return {
    initialNumToRender: initial,
    maxToRenderPerBatch: initial,
    windowSize: tv && kind === "row" ? 3 : 5,
    removeClippedSubviews: android && !tv,
  };
}
