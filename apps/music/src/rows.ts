// The place in a long list (longlist.tsx). Pure, so it is tested.

/** Rows drawn beyond the screen each way, in screens: a flick meets rows, not gaps. */
const BEYOND = 0.75;
/** The range moves in steps, so a scroll draws new rows every few rows, not at each one. */
const STEP = 4;

/** The rows to draw of a list of `rows` rows, `step` px each, whose top is at `top` in a window `screen` px high. */
export function rowsNear(top: number, screen: number, step: number, rows: number) {
  const last = Math.max(0, Math.ceil(rows / STEP) * STEP);
  const row = (y: number) => (y - top) / step;
  const from = Math.floor(row(-BEYOND * screen) / STEP) * STEP;
  const to = Math.ceil(row((1 + BEYOND) * screen) / STEP) * STEP;
  const clamp = (n: number) => Math.max(0, Math.min(n, last));
  return { from: clamp(Math.min(from, rows - 1 - ((rows - 1) % STEP))), to: clamp(to) };
}
