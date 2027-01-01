import { expect, test } from "bun:test";
import {
  focus,
  focusFirst,
  genreCover,
  isBack,
  isOk,
  keyDir,
  lastIn,
  mediaKey,
  move,
  pick,
  pickRow,
  type Rect,
  refocus,
  reveal,
  rowScroll,
} from "./index.ts";

const r = (left: number, top: number, width = 100, height = 100): Rect => ({ left, top, width, height });

// A 3x2 grid of 100 px cards with 20 px gaps.
const grid = [r(0, 0), r(120, 0), r(240, 0), r(0, 120), r(120, 120), r(240, 120)];

test("moves to the neighbour in each direction", () => {
  const from = grid[4] as Rect; // bottom middle
  const others = grid.filter((g) => g !== from);
  expect(others[pick(from, others, "left")]).toBe(grid[3] as Rect);
  expect(others[pick(from, others, "right")]).toBe(grid[5] as Rect);
  expect(others[pick(from, others, "up")]).toBe(grid[1] as Rect);
  expect(pick(from, others, "down")).toBe(-1);
});

test("Left and Right take only what shares some height, Up and Down the same column over a nearer diagonal", () => {
  const from = r(0, 0);
  const sameRowFar = r(400, 0);
  const diagonalNear = r(120, 150);
  expect(pick(from, [diagonalNear, sameRowFar], "right")).toBe(1);
  expect(pick(from, [diagonalNear], "right")).toBe(-1);
  expect(pick(from, [r(120, 99)], "right")).toBe(0); // one pixel of it is enough: lines of different heights
  expect(pick(from, [diagonalNear], "right", true)).toBe(0);
  expect(pick(from, [r(120, 120), r(0, 400)], "down")).toBe(0);
});

test("ignores overlapping and behind candidates", () => {
  expect(pick(r(0, 0), [r(50, 0), r(-200, 0)], "right")).toBe(-1);
  expect(pick(r(0, 0), [r(99, 0)], "right")).toBe(0); // 1 px border slack
});

test("maps remote keys", () => {
  expect(keyDir(37)).toBe("left");
  expect(keyDir(40)).toBe("down");
  expect(keyDir(13)).toBeUndefined();
  expect(isBack(461)).toBe(true);
  expect(isBack(10009)).toBe(true);
  expect(isBack(13)).toBe(false);
});

// A tiny fake DOM: elements with a box, the areas they sit in, and focus() that sets document.activeElement.
type Box = { rect: Rect; group?: object; menu?: object; side?: object };
type El = Box & { focus(): void; getBoundingClientRect(): Rect; closest(sel: string): object | null };
function fakeDom(boxes: Box[]) {
  const doc = { activeElement: null as El | null, querySelectorAll: () => els };
  const els: El[] = boxes.map((b) => ({
    ...b,
    focus() {
      doc.activeElement = this;
    },
    getBoundingClientRect() {
      return this.rect;
    },
    closest(sel) {
      return this[sel.slice("[data-focus-".length, -1) as "group" | "menu" | "side"] || null;
    },
  }));
  (globalThis as { document?: unknown }).document = doc;
  return { doc, els };
}

test("moving back into a row lands on the card focused there last, not the nearest", () => {
  const top = {};
  const row = {};
  // A button above a row of three cards.
  const { doc, els } = fakeDom([
    { rect: r(0, 0), group: top },
    { rect: r(0, 200), group: row },
    { rect: r(120, 200), group: row },
    { rect: r(240, 200), group: row },
  ]);
  const root = doc as unknown as ParentNode;
  expect(move("down", root)).toBe(true); // nothing focused: the first
  expect(doc.activeElement).toBe(els[0] as El);
  move("down", root);
  expect(doc.activeElement).toBe(els[1] as El);
  move("right", root);
  move("right", root);
  expect(doc.activeElement).toBe(els[3] as El);
  move("up", root);
  expect(doc.activeElement).toBe(els[0] as El);
  move("down", root); // nearest is the first card; the row remembers the third
  expect(doc.activeElement).toBe(els[3] as El);
  move("left", root); // within the row: plain geometry
  expect(doc.activeElement).toBe(els[2] as El);
  delete (globalThis as { document?: unknown }).document;
});

test("Left and Right stay in a row of cards: its ends keep focus, Up and Down still leave", () => {
  const style = { transform: "", transition: "" };
  const rect = () => r(0, 200, 400, 300);
  const track = { classList: { contains: (c: string) => c === "track" }, offsetWidth: 400, offsetLeft: 0, style };
  const row = { firstElementChild: { ...track, getBoundingClientRect: rect }, scrollLeft: 0, clientWidth: 1920 };
  Object.assign(row, { getBoundingClientRect: rect });
  (globalThis as { window?: unknown }).window = { innerWidth: 1920 };
  // Two cards in a row, the second at its right end; a row below starts under the gap, a card above the first.
  const { doc, els } = fakeDom([
    { rect: r(0, 0), group: {} },
    { rect: r(0, 200), group: row },
    { rect: r(120, 200), group: row },
    { rect: r(240, 400), group: {} },
  ]);
  const root = doc as unknown as ParentNode;
  (els[2] as El).focus();
  expect(move("right", root)).toBe(true); // the end: nothing right in the row, the card below is not taken
  expect(doc.activeElement).toBe(els[2] as El);
  expect(move("left", root)).toBe(true);
  expect(doc.activeElement).toBe(els[1] as El);
  expect(move("left", root)).toBe(true); // the start
  expect(doc.activeElement).toBe(els[1] as El);
  move("down", root);
  expect(doc.activeElement).toBe(els[3] as El);
  move("up", root); // the row remembers its card
  move("up", root);
  expect(doc.activeElement).toBe(els[0] as El);
  delete (globalThis as { document?: unknown }).document;
  delete (globalThis as { window?: unknown }).window;
});

test("Down from a row always lands in the next row, on the card nearest across, clamped to its cards", () => {
  const cont = {};
  const boxes = {};
  const posters = {};
  // Continue watching (400 px cards), Sammlungen with one box set at the left, then a poster row under it.
  const cands = [
    r(0, 0, 400, 225),
    r(440, 0, 400, 225),
    r(0, 400, 300, 400),
    r(0, 900, 200, 300),
    r(1300, 900, 200, 300),
  ];
  const rows = [cont, cont, boxes, posters, posters];
  const from = r(1320, 0, 400, 225); // the fourth continue card
  expect(pick(from, cands, "down")).toBe(4); // the old rule skipped the box set for the poster right below
  expect(pickRow(from, cands, rows, "down")).toBe(2);
  expect(pickRow(r(0, 400, 300, 400), cands, rows, "down")).toBe(3);
  expect(pickRow(r(1300, 900, 200, 300), cands, rows, "up")).toBe(2);
  expect(pickRow(r(1300, 400, 300, 400), cands, rows, "up")).toBe(1); // nearest across, clamped to the row's end
  expect(pickRow(r(1300, 900, 200, 300), cands.slice(0, 3), rows, "down")).toBe(-1);
  // Only rows of cards count: the menu, mid-slide nearer than the row, is not one.
  expect(pickRow(from, [r(1400, 300), r(1320, 500)], [null, posters], "down")).toBe(1);
  expect(pickRow(from, [r(1400, 300)], [null], "down")).toBe(-1);
});

test("Up and Down between rows of cards land on the card across, not the one remembered", () => {
  (globalThis as { window?: unknown }).window = { innerWidth: 1920 };
  const rowAt = (top: number) => {
    const rect = () => r(0, top, 1920, 300);
    const track = { classList: { contains: (c: string) => c === "track" }, offsetWidth: 1920, offsetLeft: 0 };
    return {
      firstElementChild: { ...track, style: { transform: "", transition: "" }, getBoundingClientRect: rect },
      scrollLeft: 0,
      clientWidth: 1920,
      getBoundingClientRect: rect,
    };
  };
  const a = rowAt(0);
  const b = rowAt(400);
  const { doc, els } = fakeDom([
    { rect: r(0, 0), group: a },
    { rect: r(800, 0), group: a },
    { rect: r(0, 400), group: b },
    { rect: r(800, 400), group: b },
  ]);
  const root = doc as unknown as ParentNode;
  (els[3] as El).focus();
  move("left", root); // the row below now remembers its first card
  expect(doc.activeElement).toBe(els[2] as El);
  move("up", root);
  expect(doc.activeElement).toBe(els[0] as El);
  move("right", root);
  expect(doc.activeElement).toBe(els[1] as El);
  move("down", root); // the row below last had its first card; the card across wins
  expect(doc.activeElement).toBe(els[3] as El);
  delete (globalThis as { document?: unknown }).document;
  delete (globalThis as { window?: unknown }).window;
});

test("buttons that wrapped: Right stays in the line, Up and Down reach the other line first", () => {
  const buttons = {};
  const episodes = {};
  const { doc, els } = fakeDom([
    { rect: r(0, 0, 200), group: buttons },
    { rect: r(220, 0, 200), group: buttons },
    { rect: r(0, 120, 200), group: buttons }, // the long label on a second line
    { rect: r(220, 240, 200), group: episodes },
    { rect: r(600, 240, 200), group: episodes },
  ]);
  const root = doc as unknown as ParentNode;
  (els[1] as El).focus();
  expect(move("right", root)).toBe(false); // was the episode down there
  expect(doc.activeElement).toBe(els[1] as El);
  move("down", root); // the episode is straight below, but the buttons' own line comes first
  expect(doc.activeElement).toBe(els[2] as El);
  move("down", root);
  expect(doc.activeElement).toBe(els[3] as El);
  delete (globalThis as { document?: unknown }).document;
});

test("areas side by side: Left and Right go over even with nothing straight across, Up and Down never do", () => {
  const list = {};
  const grid = {};
  const { doc, els } = fakeDom([
    { rect: r(0, 0), group: list, side: list },
    { rect: r(0, 600), group: list, side: list },
    { rect: r(300, 0), group: grid, side: grid },
    { rect: r(420, 0), group: grid, side: grid },
    { rect: r(300, 900), side: grid }, // a button under the grid
  ]);
  const root = doc as unknown as ParentNode;
  (els[1] as El).focus();
  move("right", root); // the nearest of the other area
  expect(doc.activeElement).toBe(els[4] as El);
  expect(move("down", root)).toBe(false);
  move("up", root);
  expect(doc.activeElement).toBe(els[2] as El);
  move("right", root);
  move("left", root); // the grid's own line before the list
  expect(doc.activeElement).toBe(els[2] as El);
  move("left", root);
  expect(doc.activeElement).toBe(els[0] as El);
  expect(move("up", root)).toBe(false);
  (els[1] as El).focus();
  expect(move("down", root)).toBe(false); // the button under the grid is lower, but not in the list
  expect(doc.activeElement).toBe(els[1] as El);
  delete (globalThis as { document?: unknown }).document;
});

test("the menu: Up enters it on the open tab, Up inside it does nothing, Left and Right stay in it", () => {
  const tabs = {};
  const menu = { querySelector: (): unknown => null };
  const { doc, els } = fakeDom([
    { rect: r(0, 0), group: tabs, menu },
    { rect: r(120, 0), group: tabs, menu },
    { rect: r(1700, 0), menu }, // search
    { rect: r(1700, -300) }, // a card of a row scrolled out of sight
    { rect: r(1820, 50) }, // and one that lies behind the menu
    { rect: r(1700, 300) },
  ]);
  const root = doc as unknown as ParentNode;
  (els[5] as El).focus();
  move("up", root); // no open tab (settings, a person): the nearest
  expect(doc.activeElement).toBe(els[2] as El);
  expect(move("up", root)).toBe(true);
  expect(move("right", root)).toBe(true);
  expect(doc.activeElement).toBe(els[2] as El);
  move("down", root);
  expect(doc.activeElement).toBe(els[5] as El);
  menu.querySelector = () => els[1];
  move("up", root);
  expect(doc.activeElement).toBe(els[1] as El);
  move("right", root);
  expect(doc.activeElement).toBe(els[2] as El);
  (els[3] as El).rect = r(1700, 150); // a row above the one left, faded out but nearer to the menu
  move("down", root); // back to the card left, not the nearest
  expect(doc.activeElement).toBe(els[5] as El);
  els.pop(); // the page under the menu changed: the nearest
  (els[2] as El).focus();
  move("down", root);
  expect(doc.activeElement).toBe(els[3] as El);
  delete (globalThis as { document?: unknown }).document;
});

test("the menu walks through every chip, not to the one it was left on", () => {
  const [tabs, chips, menu] = [{}, {}, { querySelector: () => null }];
  const { doc, els } = fakeDom([
    { rect: r(0, 0), group: tabs, menu },
    { rect: r(1300, 0), group: chips, menu },
    { rect: r(1420, 0), group: chips, menu },
  ]);
  focus(els[2] as unknown as HTMLElement);
  focus(els[0] as unknown as HTMLElement);
  move("right", doc as unknown as ParentNode);
  expect(doc.activeElement).toBe(els[1] as El);
  delete (globalThis as { document?: unknown }).document;
});

test("focus that fell off goes back to the element that had it, else to the first", () => {
  const { doc, els } = fakeDom([{ rect: r(0, 0) }, { rect: r(0, 200) }, { rect: r(0, 400) }]);
  const root = doc as unknown as ParentNode;
  const lose = () => {
    doc.activeElement = null;
  };
  focus(els[1] as unknown as HTMLElement);
  lose(); // the screensaver hid the screen
  expect(focusFirst(root)).toBe(true);
  expect(doc.activeElement).toBe(els[1] as El);
  lose();
  move("down", root); // the key puts focus back, it does not move on from nowhere
  expect(doc.activeElement).toBe(els[1] as El);
  lose();
  els.splice(1, 1); // gone meanwhile
  expect(refocus(root)).toBe(false);
  expect(focusFirst(root)).toBe(true);
  expect(doc.activeElement).toBe(els[0] as El);
  delete (globalThis as { document?: unknown }).document;
});

test("reveal slides a row to an element past the screen's edge without focusing it", () => {
  (globalThis as { window?: unknown }).window = { innerWidth: 1920 };
  const style = { transform: "", transition: "" };
  const box = () => r(0, 0, 1920, 60);
  const track = { classList: { contains: () => true }, offsetWidth: 6000, offsetLeft: 96, style };
  const row = {
    firstElementChild: { ...track, getBoundingClientRect: () => r(96, 0, 6000, 60) },
    scrollLeft: 0,
    clientWidth: 1920,
    getBoundingClientRect: box,
  };
  const { doc, els } = fakeDom([{ rect: r(3000, 0, 200, 60), group: row }]);
  reveal(els[0] as unknown as HTMLElement);
  expect(style.transform).toBe("translateX(-2140px)"); // its centre, 3100, on the screen's
  expect(doc.activeElement).toBeNull();
  // A row knows the element focused in it last, while it is still there.
  const group = Object.assign(row, { contains: () => true }) as unknown as Element;
  expect(lastIn(group)).toBeNull();
  focus(els[0] as unknown as HTMLElement);
  expect(lastIn(group)).toBe(els[0] as unknown as HTMLElement);
  Object.assign(row, { contains: () => false });
  expect(lastIn(group)).toBeNull();
  delete (globalThis as { document?: unknown }).document;
  delete (globalThis as { window?: unknown }).window;
});

test("maps media keys", () => {
  expect(mediaKey(415)).toBe("play");
  expect(mediaKey(19)).toBe("pause");
  expect(mediaKey(10252)).toBe("playpause");
  expect(mediaKey(417)).toBe("forward");
  expect(mediaKey(37)).toBeUndefined();
  expect(isOk(13)).toBe(true);
});

test("genre tiles get the app's colour for the same genre", async () => {
  const { genreColor, color } = await import("../ui-core/palette.ts");
  const byName = (c: string) =>
    `cover-${Object.entries(color)
      .find(([, v]) => v === c)?.[0]
      .slice(5)
      .toLowerCase()}`;
  for (const id of ["18", "28", "10759", "35", "53", "12", "80", "16", "99", "10770", "37", "878"])
    expect(genreCover(id)).toBe(byName(genreColor(id)));
});

test("rowScroll centres the card on screen, clamped to the row's ends", () => {
  // A 1920 px screen, a row that scrolls up to 3000 px.
  expect(rowScroll(300, 1920, 3000)).toBe(0); // start: stays at 0, the first cards at the padding
  expect(rowScroll(2000, 1920, 3000)).toBe(1040); // middle: centre at 960 on screen
  expect(rowScroll(4800, 1920, 3000)).toBe(3000); // end: stops at the max, the last card at the padding
  expect(rowScroll(1500, 1920, 0)).toBe(0); // a row narrower than the screen never moves
});
