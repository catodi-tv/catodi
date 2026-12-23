// Spatial focus for tv-web (architecture §13): the arrow keys move focus to the nearest focusable element in that
// direction, so a remote works without per-screen wiring. Mark an element with `data-focusable` and a tabIndex.
// A row or list marked `data-focus-group` remembers its last focused element: moving back into the group lands
// there, not on the geometrically nearest one (ui-rules §4.1); only Up and Down between rows of cards land on the
// card nearest across in the adjacent row (pickRow). Scrolling is the browser's own: `focus()` scrolls the
// element into view at once, except in a row of cards: a group whose first child is a `.track` gets one transform
// write that centres the card on screen (rowScroll), sliding by the track's CSS transition. Written in ES2019 on purpose: Bun bundles it for
// Chromium 79 without lowering syntax.

export type Dir = "up" | "down" | "left" | "right";
export type Rect = { left: number; top: number; width: number; height: number };

// Every screen is drawn for 1920×1080. LG's Full HD models give an app a 1280×720 window (their own package,
// apps/tv-web/package-webos.ts), so the page is zoomed to fit. Under zoom Chromium 79 still reports rects in the
// page's own pixels and newer ones in the window's; scroll positions, the pointer and innerHeight are the window's.
let zoom = 1;
let rectScale = 1;

/** Zooms the page so 1920 px fill the window; call it before the first render. */
export function fitScreen() {
  zoom = window.innerWidth / 1920;
  if (zoom === 1) return;
  document.documentElement.style.zoom = String(zoom);
  const probe = document.body.appendChild(document.createElement("div"));
  probe.style.cssText = "position:absolute;width:1000px";
  rectScale = 1000 / probe.getBoundingClientRect().width;
  document.body.removeChild(probe);
}

/** An element's box in the page's own pixels (1920×1080), whatever the window's size. */
export function rectOf(el: Element) {
  const r = el.getBoundingClientRect();
  const k = rectScale;
  if (k === 1) return r;
  return {
    left: r.left * k,
    top: r.top * k,
    right: r.right * k,
    bottom: r.bottom * k,
    width: r.width * k,
    height: r.height * k,
  };
}

/** Window pixels (the pointer, `innerHeight`) in the page's own pixels. */
export const toPage = (px: number) => px / zoom;
/** The page's own pixels in window pixels (`scrollBy`, `scrollTo`). */
export const toWindow = (px: number) => px * zoom;

/**
 * Index of the best candidate to move to from `from` towards `dir`, or -1 when nothing lies that way.
 * A candidate must start beyond `from`'s edge (1 px slack for borders); the score is the gap along the direction
 * plus twice the offset of the centres across it, so the element in the same row or column wins over a nearer
 * diagonal one.
 */
export function pick(from: Rect, candidates: Rect[], dir: Dir): number {
  const horizontal = dir === "left" || dir === "right";
  const sign = dir === "right" || dir === "down" ? 1 : -1;
  let best = -1;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let i = 0; i < candidates.length; i++) {
    const r = candidates[i] as Rect;
    const gap = horizontal
      ? sign > 0
        ? r.left - (from.left + from.width)
        : from.left - (r.left + r.width)
      : sign > 0
        ? r.top - (from.top + from.height)
        : from.top - (r.top + r.height);
    if (gap < -1) continue;
    const offset = horizontal
      ? Math.abs(r.top + r.height / 2 - (from.top + from.height / 2))
      : Math.abs(r.left + r.width / 2 - (from.left + from.width / 2));
    const score = Math.max(gap, 0) + 2 * offset;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

/**
 * Up or Down from a row of cards (owner, 5 Dec 2026): always the adjacent row that way, never one further on.
 * The row is the one of the nearest candidate beyond `from`'s edge (`rows[i]` is its row of cards; a candidate
 * outside one, such as the menu, is not counted: mid-slide it can lie nearer than the row); in it, the card whose
 * centre is nearest `from`'s centre across, so a row's ends clamp. -1 when no row lies that way.
 */
export function pickRow(from: Rect, candidates: Rect[], rows: unknown[], dir: "up" | "down"): number {
  const gap = (r: Rect) => (dir === "down" ? r.top - (from.top + from.height) : from.top - (r.top + r.height));
  let near = -1;
  for (let i = 0; i < candidates.length; i++) {
    const g = gap(candidates[i] as Rect);
    if (rows[i] && g >= -1 && (near < 0 || g < gap(candidates[near] as Rect))) near = i;
  }
  if (near < 0) return -1;
  const across = (r: Rect) => Math.abs(r.left + r.width / 2 - (from.left + from.width / 2));
  let best = near;
  for (let i = 0; i < candidates.length; i++)
    if (rows[i] === rows[near] && across(candidates[i] as Rect) < across(candidates[best] as Rect)) best = i;
  return best;
}

const KEY_DIRS: Record<number, Dir> = { 37: "left", 38: "up", 39: "right", 40: "down" };

/** The direction for an arrow keyCode (the same on webOS and Tizen remotes), else undefined. */
export const keyDir = (keyCode: number): Dir | undefined => KEY_DIRS[keyCode];

/** Back on the webOS remote (461), the Tizen remote (10009), and Escape or Backspace on a keyboard. */
export const isBack = (keyCode: number) => keyCode === 461 || keyCode === 10009 || keyCode === 27 || keyCode === 8;

const focusables = (root: ParentNode) =>
  Array.prototype.slice.call(root.querySelectorAll("[data-focusable]")) as HTMLElement[];

/** The last focused element per `data-focus-group` element. */
const remembered = new WeakMap<Element, HTMLElement>();
const groupOf = (el: Element) => el.closest("[data-focus-group]");

/**
 * How far a row's track moves left so a card's centre sits on the screen's centre: `centre` is the card's centre on
 * screen with the track unmoved, `view` the screen's width, `max` how far the track can move. Clamped, so the first
 * cards stay at the row's start and the last ones at its end, and a row narrower than the screen does not move.
 */
export const rowScroll = (centre: number, view: number, max: number) =>
  Math.max(0, Math.min(Math.round(centre - view / 2), max));

/** Focuses `el`, notes it as its group's last focused element and, in a row of cards, centres it (slideRow). */
export function focus(el: HTMLElement) {
  const from = document.activeElement;
  el.focus();
  const group = groupOf(el) as HTMLElement | null;
  if (!group) return;
  remembered.set(group, el);
  const track = trackOf(group);
  if (track) slideRow(group, track, el, !!from && groupOf(from) === group);
}

/** Brings `el` into view in its row of cards while focus is elsewhere (the season shown, the next episode). */
export function reveal(el: HTMLElement) {
  const group = groupOf(el) as HTMLElement | null;
  const track = group && trackOf(group);
  if (group && track) slideRow(group, track, el, false);
}

/** The element of `group` that had focus last and is still there. */
export const lastIn = (group: Element) => {
  const el = remembered.get(group);
  return el && group.contains(el) ? el : null;
};

/** A row of cards' track: the group's first child when it is a `.track`. */
const trackOf = (group: Element) => {
  const first = group.firstElementChild as HTMLElement | null;
  return first && first.classList.contains("track") ? first : null;
};

/**
 * Moves a row's track so `el` sits mid-screen. The browser's own focus scroll left a card that was partly inside the
 * clip where it was (Chromium scrolls only an element fully out of view), half off screen; it also scrolls the clip
 * for a card fully out of view, which goes back to 0 since the transform does that job. Offsets are layout values
 * (no transform in them) and the two rects move together, so a slide still running gives the right target. Only a
 * move within the row slides: a landing (first render, Back, from the row above or below) is in place at once.
 */
function slideRow(group: HTMLElement, track: HTMLElement, el: HTMLElement, slide: boolean) {
  if (group.scrollLeft) group.scrollLeft = 0;
  const max = track.offsetWidth + 2 * track.offsetLeft - group.clientWidth; // the row's padding is the same both sides
  const r = rectOf(el);
  const centre = rectOf(group).left + track.offsetLeft + r.left - rectOf(track).left;
  const value = `translateX(${-rowScroll(centre + r.width / 2, toPage(window.innerWidth), max)}px)`;
  if (track.style.transform === value) return;
  if (!slide) track.style.transition = "none";
  track.style.transform = value;
  if (!slide) {
    void track.offsetWidth; // commits the jump before the transition is back
    track.style.transition = "";
  }
}

/** Focuses the first `[data-focusable]` in `root` unless focus already is on one; call it after a screen renders. */
export function focusFirst(root: ParentNode = document): boolean {
  const all = focusables(root);
  if (all.indexOf(document.activeElement as HTMLElement) >= 0) return true;
  if (all[0]) focus(all[0]);
  return all.length > 0;
}

/**
 * Moves focus among `[data-focusable]` in `root`; focuses the first one when focus is elsewhere. Left and Right in a
 * row of cards stay in the row: at its ends focus stays put (handled, so the key does nothing else).
 */
export function move(dir: Dir, root: ParentNode = document): boolean {
  const all = focusables(root);
  const current = document.activeElement as HTMLElement | null;
  if (!current || all.indexOf(current) < 0) return focusFirst(root);
  const own = groupOf(current);
  const cardRow = own && trackOf(own) ? own : null;
  const inRow = dir === "left" || dir === "right" ? cardRow : null;
  const others = all.filter((el) => el !== current && (!inRow || groupOf(el) === inRow));
  if (inRow && !others.length) return true;
  const from = rectOf(current);
  const rects = others.map(rectOf);
  // Up and Down from a row of cards go to the adjacent row, on the card nearest across (pickRow); with no row of
  // cards that way, plain geometry (the menu above Home's first row).
  const rowMove = !inRow && cardRow && (dir === "up" || dir === "down");
  const rows = rowMove ? others.map((el) => groupOf(el)).map((g) => (g && trackOf(g) ? g : null)) : [];
  let i = rowMove ? pickRow(from, rects, rows, dir as "up" | "down") : -1;
  if (i < 0) i = pick(from, rects, dir);
  if (i < 0) return !!inRow;
  let target = others[i] as HTMLElement;
  const group = groupOf(target);
  // A group remembers its last element, except a row of cards entered from another: there the card across wins.
  if (group && group !== own && !rows[i]) {
    const last = remembered.get(group);
    if (last && last !== current && all.indexOf(last) >= 0) target = last;
  }
  focus(target);
  return true;
}

export type MediaKey = "play" | "pause" | "playpause" | "stop" | "rewind" | "forward";

// The remotes' media keys: W3C UI Events keyCodes as webOS (LG's "Key codes" page) and Tizen (Samsung's "Remote
// control" guide, after `tvinputdevice.registerKey`) send them; 179 is a keyboard's play/pause.
const MEDIA_KEYS: Record<number, MediaKey> = {
  415: "play",
  19: "pause",
  10252: "playpause",
  179: "playpause",
  413: "stop",
  412: "rewind",
  417: "forward",
};

/** The media action of a keyCode, else undefined. */
export const mediaKey = (keyCode: number): MediaKey | undefined => MEDIA_KEYS[keyCode];

/** OK on every remote (Enter). */
export const isOk = (keyCode: number) => keyCode === 13;

/** Tizen sends media keys only after the app registers them by these names; webOS sends them unasked. */
export const TIZEN_MEDIA_KEYS = [
  "MediaPlay",
  "MediaPause",
  "MediaPlayPause",
  "MediaStop",
  "MediaRewind",
  "MediaFastForward",
];

/** The genre grounds in the order other genres cycle through them (README "Home rhythm"); classes in tv-web. */
const COVERS = ["plum", "rust", "ochre", "slate", "teal", "wine", "indigo", "moss"];
/** Fixed grounds by TMDB genre ID: Drama, Action (and TV's Action & Adventure), Comedy, Thriller, Adventure, … */
const FIXED_COVERS: Record<string, string> = {
  "18": "plum",
  "28": "rust",
  "10759": "rust",
  "35": "ochre",
  "53": "slate",
  "12": "teal",
  "80": "wine",
  "16": "indigo",
  "99": "moss",
};
/** The tv-web class of a genre tile's ground (`cover-plum` …): the same colour as the app's for that genre. */
export function genreCover(id: string): string {
  let name = FIXED_COVERS[id];
  if (!name) {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    name = COVERS[h % COVERS.length] as string;
  }
  return `cover-${name}`;
}
