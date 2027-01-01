// The library's A–Z rail (board Library1900) and the place in a long list: names are sorted without a leading "the",
// digits, signs and other scripts are "#"; the server says where each letter starts (`/api/v1/library-index`). Pure, so
// the jump is tested.
export const LETTERS = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"] as const;

/** The letter to go to for a tap on `letter`: itself, or the next one that has an entry; null past the end. */
export function target(letter: string, starts: Record<string, number>): string | null {
  return LETTERS.slice(Math.max((LETTERS as readonly string[]).indexOf(letter), 0)).find((l) => l in starts) ?? null;
}

/** The letter under a finger at `y` on a rail `height` high; past its ends the first or the last. */
export const letterAt = (y: number, height: number) =>
  LETTERS[Math.max(0, Math.min(LETTERS.length - 1, Math.floor((y / height) * LETTERS.length)))] as string;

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
