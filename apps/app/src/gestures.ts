// The video player's touch gestures (phone, tablet, web on touch), decided by pure functions so tap, double tap,
// hold, swipe and pinch never fight: one touch becomes exactly one kind, chosen once and kept until the finger lifts.
// The controls (scrubber, buttons) sit above the picture and take their own touches; these see only the picture.

/** A finger that moves less than this (px) is still a tap or a hold. */
export const SLOP = 12;
/** A finger held still this long (ms) plays at 2× while it stays down. */
export const HOLD_MS = 500;
/** After a double tap, more taps on the same side within this long (ms) jump 10 s further each (YouTube, Netflix). */
export const CHAIN_MS = 800;
/** Two taps within this long (ms) are a double tap. */
export const TAP2_MS = 300;
/** A swipe down longer than this share of the screen's height closes the player. */
export const CLOSE_SHARE = 0.2;
/**
 * The top and bottom band (dp) where a drag is the system's: pulling the hidden status bar or the navigation. Android
 * hands that touch to the app too, so the player leaves it alone (24 dp bars plus a margin for the finger).
 */
export const EDGE = 32;

export type Kind = "pending" | "tap" | "hold" | "pinch" | "brightness" | "volume" | "close" | "none";

/**
 * What one touch is. `fingers` is the most that were down; `x0` where it started, `w` the screen's width. Two fingers
 * are a pinch. A vertical move is brightness on the left third and volume on the right third (Infuse: left half and
 * right half) and, in the middle third, a swipe down that closes (iOS, YouTube): thirds so both fit. A sideways move
 * does nothing (the scrubber seeks). A still finger is a hold after HOLD_MS, else a tap once it lifts (`up`). A vertical
 * drag that starts within EDGE of the top or bottom (`y0`, `h` the screen's height) is the system's: nothing.
 */
export function touchKind(t: {
  dx: number;
  dy: number;
  ms: number;
  fingers: number;
  x0: number;
  y0: number;
  w: number;
  h: number;
  up: boolean;
}): Kind {
  if (t.fingers >= 2) return "pinch";
  const ax = Math.abs(t.dx);
  const ay = Math.abs(t.dy);
  if (ay > SLOP && ay > ax) {
    if (t.y0 < EDGE || t.y0 > t.h - EDGE) return "none";
    if (t.x0 < t.w / 3) return "brightness";
    if (t.x0 > (t.w * 2) / 3) return "volume";
    return t.dy > 0 ? "close" : "none";
  }
  if (ax > SLOP) return "none";
  if (t.ms >= HOLD_MS) return "hold";
  return t.up ? "tap" : "pending";
}

/** A brightness or volume level dragged from `start` (0–1): the whole height of the screen is the whole range. */
export const levelAt = (start: number, dy: number, h: number) =>
  Math.max(0, Math.min(1, Math.round((start - dy / (h || 1)) * 100) / 100));

/** Pinch out to fill the screen (cropping the edges), pinch in to fit; a small pinch changes nothing. */
export function pinchFill(scale: number, fill: boolean): boolean {
  if (scale > 1.15) return true;
  if (scale < 0.87) return false;
  return fill;
}

/** The distance between the first two fingers, for the pinch's scale. */
export const spread = (touches: readonly { pageX: number; pageY: number }[]) =>
  touches.length < 2
    ? 0
    : Math.hypot(
        (touches[0]?.pageX ?? 0) - (touches[1]?.pageX ?? 0),
        (touches[0]?.pageY ?? 0) - (touches[1]?.pageY ?? 0),
      );

/** The last tap and how many jumps its run made (0: a lone tap). */
export type Taps = { at: number; side: -1 | 1; n: number };

/**
 * A tap after `last`: `n` 0 is a lone tap (the controls), 1 a double tap (jump 10 s to `side`), 2 and more a chain
 * (each tap on the same side within CHAIN_MS jumps 10 s further; the ripple shows n × 10 s). A tap on the other side
 * ends the chain and counts as a new first tap.
 */
export function nextTap(last: Taps | null, at: number, side: -1 | 1): Taps {
  if (!last || last.side !== side) return { at, side, n: 0 };
  const gap = at - last.at;
  if (last.n > 0) return { at, side, n: gap < CHAIN_MS ? last.n + 1 : 0 };
  return { at, side, n: gap < TAP2_MS ? 1 : 0 };
}

/** Fill or fit as the last pinch left it, for the rest of the app's session (the next episode too). */
export const pinched = { fill: false };
