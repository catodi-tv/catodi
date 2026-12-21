// The music app's touch gestures as decisions (owner, 5 Dec 2026): a sideways swipe on the Now playing cover and the
// mini player skips or goes back (the Spotify convention; Apple Music has it on the mini player only), a queue row
// swiped left goes (with Undo), and rows make room while one is dragged. Which taps on a speaker wait: cast-state.ts.

/** A drag counts as sideways once it moved clearly more across than up or down (not a tap's jitter, not a scroll). */
export const swipeClaims = (dx: number, dy: number) => Math.abs(dx) > 12 && Math.abs(dx) > 2 * Math.abs(dy);

/**
 * A released sideways swipe on a cover or the mini player: left is the next track, right the one before. It counts past
 * a quarter of `width`, or as a flick (px/ms) in its own direction that moved a little; anything else springs back.
 */
export function swipeSkip(dx: number, vx: number, width: number): "next" | "previous" | null {
  const far = Math.abs(dx) > width / 4 || (Math.abs(vx) > 0.5 && Math.sign(vx) === Math.sign(dx) && Math.abs(dx) > 30);
  return far ? (dx < 0 ? "next" : "previous") : null;
}

/** A queue row's swipe to remove: only leftwards claims it (right does nothing). */
export const removeClaims = (dx: number, dy: number) => dx < -12 && -dx > 2 * Math.abs(dy);
/** Released: gone past 40 % of the row, or a leftward flick past 60 px. */
export const swipeRemoves = (dx: number, vx: number, width: number) => dx < -width * 0.4 || (vx < -0.5 && dx < -60);

/**
 * A list being dragged in, by where its rows stand (`tops`: each row's top by index, px, measured, so a section head
 * between rows counts); a row not measured is counted from the dragged one by `h`.
 */
export type RowTops = { tops: readonly (number | undefined)[]; from: number; h: number };
const topOf = (r: RowTops, i: number) => r.tops[i] ?? (r.tops[r.from] ?? 0) + (i - r.from) * r.h;

/** Where the dragged row lands after moving `dy`: the row whose top is nearest, kept after the playing one (`at`). */
export function dropAt(r: RowTops, dy: number, at: number, total: number): number {
  const y = topOf(r, r.from) + dy;
  let best = r.from;
  for (let i = at + 1; i < total; i++) if (Math.abs(topOf(r, i) - y) < Math.abs(topOf(r, best) - y)) best = i;
  return best;
}

/**
 * While it would land at `to`, how far row `index` stands aside (px): the rows between take the place of their
 * neighbour towards the gap, so the empty slot is where it lands, across a section head too.
 */
export function shiftAt(r: RowTops, index: number, to: number): number {
  if (r.from < to && index > r.from && index <= to) return topOf(r, index - 1) - topOf(r, index);
  if (to < r.from && index >= to && index < r.from) return topOf(r, index + 1) - topOf(r, index);
  return 0;
}

/** The dragged row's own offset in its landing slot (a mouse drag shows it there). */
export const landAt = (r: RowTops, to: number) => topOf(r, to) - topOf(r, r.from);

/** Lyrics follow the sung line again once the person has not scrolled them for this long. */
export const FOLLOW_AFTER_MS = 4000;
export const followsLyrics = (scrolledAt: number, now: number) => now - scrolledAt >= FOLLOW_AFTER_MS;
