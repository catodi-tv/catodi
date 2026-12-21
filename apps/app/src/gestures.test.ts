import { expect, test } from "bun:test";
import { CHAIN_MS, EDGE, HOLD_MS, levelAt, nextTap, pinchFill, spread, TAP2_MS, touchKind } from "./gestures.ts";

const at = (o: Partial<Parameters<typeof touchKind>[0]>) =>
  touchKind({ dx: 0, dy: 0, ms: 100, fingers: 1, x0: 500, y0: 200, w: 900, h: 400, up: false, ...o });

test("one touch is one kind: tap, hold, pinch, level swipes, close, or nothing", () => {
  expect(at({})).toBe("pending");
  expect(at({ up: true })).toBe("tap");
  expect(at({ ms: HOLD_MS })).toBe("hold");
  // A jitter within the slop is still a tap or a hold.
  expect(at({ dx: 5, dy: -6, up: true })).toBe("tap");
  expect(at({ dx: 8, ms: HOLD_MS + 1 })).toBe("hold");
  // A second finger makes it a pinch whatever moved.
  expect(at({ fingers: 2, dy: 80 })).toBe("pinch");
  // Vertical: left third brightness, right third volume, middle third a swipe down closes.
  expect(at({ x0: 100, dy: -40 })).toBe("brightness");
  expect(at({ x0: 100, dy: 40 })).toBe("brightness");
  expect(at({ x0: 800, dy: 40 })).toBe("volume");
  expect(at({ x0: 450, dy: 40 })).toBe("close");
  expect(at({ x0: 450, dy: -40 })).toBe("none");
  // Sideways does nothing (the scrubber seeks); a diagonal goes by its larger part.
  expect(at({ x0: 100, dx: 40 })).toBe("none");
  expect(at({ x0: 100, dx: 30, dy: 40 })).toBe("brightness");
  expect(at({ x0: 100, dx: 40, dy: 30 })).toBe("none");
});

// Emulator check of the fb0f74f7 APK, 5 Dec 2026: swiping down from the top edge to see the hidden status bar (immersive
// player) also reached the picture and closed the player. A drag that starts in the system's edge band is the system's.
test("a vertical drag from the top or bottom edge band is the system's, not close or a level", () => {
  expect(at({ x0: 450, y0: 2, dy: 300 })).toBe("none");
  expect(at({ x0: 100, y0: EDGE - 1, dy: 60 })).toBe("none");
  expect(at({ x0: 800, y0: 400 - EDGE + 1, dy: -60 })).toBe("none");
  // Just inside the picture it is the player's again; a tap in the band still counts.
  expect(at({ x0: 450, y0: EDGE, dy: 300 })).toBe("close");
  expect(at({ x0: 450, y0: 2, up: true })).toBe("tap");
});

test("a level follows the finger over the screen's height, within 0–1", () => {
  expect(levelAt(0.5, -100, 400)).toBe(0.75);
  expect(levelAt(0.5, 100, 400)).toBe(0.25);
  expect(levelAt(0.9, -400, 400)).toBe(1);
  expect(levelAt(0.1, 400, 400)).toBe(0);
});

test("pinch out fills, pinch in fits, a small pinch keeps the mode", () => {
  expect(pinchFill(1.3, false)).toBe(true);
  expect(pinchFill(0.7, true)).toBe(false);
  expect(pinchFill(1.05, true)).toBe(true);
  expect(pinchFill(0.95, false)).toBe(false);
  expect(
    spread([
      { pageX: 0, pageY: 0 },
      { pageX: 3, pageY: 4 },
    ]),
  ).toBe(5);
  expect(spread([{ pageX: 1, pageY: 1 }])).toBe(0);
});

test("double tap jumps, more taps on the same side chain, the other side starts over", () => {
  const a = nextTap(null, 0, 1);
  expect(a.n).toBe(0); // the first tap: the controls
  const b = nextTap(a, TAP2_MS - 1, 1);
  expect(b.n).toBe(1); // +10 s
  const c = nextTap(b, b.at + CHAIN_MS - 1, 1);
  expect(c.n).toBe(2); // +20 s: the chain allows a slower beat than the double tap
  const d = nextTap(c, c.at + CHAIN_MS - 1, 1);
  expect(d.n).toBe(3); // +30 s
  expect(nextTap(d, d.at + CHAIN_MS, 1).n).toBe(0); // too late: a lone tap again
  expect(nextTap(d, d.at + 10, -1).n).toBe(0); // the other side: a new first tap
  // Two slow taps are two lone taps.
  expect(nextTap(a, TAP2_MS, 1).n).toBe(0);
});
