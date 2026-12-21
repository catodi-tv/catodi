// The PIN keypad's pure parts (board TvPin). A profile PIN is 4 to 6 digits (core/profiles).

export const PIN_MIN = 4;
export const PIN_MAX = 6;
/** With 4 or 5 digits typed, the PIN goes this long after the last one (the keypad has no OK key). */
export const PIN_REST_MS = 1200;

/**
 * The digit of a remote's or keyboard's number key (top row 48–57, number pad 96–105; a key event without a code,
 * as some drivers send, by its key name), else null.
 */
export function pinDigit(keyCode: number, key = ""): string | null {
  if (keyCode >= 48 && keyCode <= 57) return String(keyCode - 48);
  if (keyCode >= 96 && keyCode <= 105) return String(keyCode - 96);
  return !keyCode && /^[0-9]$/.test(key) ? key : null;
}
