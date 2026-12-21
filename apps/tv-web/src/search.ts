// TV search (board TvSearch): an on-screen keyboard the D-pad walks, since a remote has no keys to type with. The
// server ignores accents and case (unaccent), so the keys are the plain letters, the German extras the board shows,
// digits and the two marks titles use. ES2019 only (no `?.`, no `??`) for Chromium 79.
import type { S } from "./api.ts";
import { query } from "./screens.ts";

/** Seven keys a row, six rows (board: 7 columns). */
export const KEYS = "abcdefghijklmnopqrstuvwxyzäöüß-'1234567890".split("");
export const COLUMNS = 7;
/** Longer than any title; the box never grows past it. */
export const MAX = 60;

/** The text after pressing `key`: a character, "space" (never leading, never doubled) or "delete". */
export function typed(text: string, key: string): string {
  if (key === "delete") return text.slice(0, -1);
  if (key === "space") return text === "" || text[text.length - 1] === " " || text.length >= MAX ? text : `${text} `;
  return text.length >= MAX ? text : text + key;
}

/** The key a hardware keyboard press means here, if any (a TV with a USB or Bluetooth keyboard). */
export function keyOf(e: { key: string; keyCode: number }): string | undefined {
  if (e.keyCode === 8) return "delete";
  if (e.key === " ") return "space";
  const k = e.key.toLowerCase();
  return k.length === 1 && (KEYS.indexOf(k) >= 0 || /[à-ÿ]/.test(k)) ? k : undefined;
}

/** The search route within the chips (`lang` absent: every language). */
export const searchPath = (q: string, lang?: string) => `/api/v1/search${query({ q: q.trim(), lang, limit: 24 })}`;

/** People a search row shows at most: one row that fits beside the keyboard without scrolling. */
export const PEOPLE = 6;

/**
 * What one search answer draws (people and titles in one paint): the people row (only people credited in a title the
 * profile can see, which the server guarantees; none: no row and no header), the titles, and whether it says "nothing
 * found" (only when neither people nor titles matched, here or in other languages).
 */
export function searchView(body: S["SearchResult"]) {
  const people = body.people.filter((p) => p.titles > 0).slice(0, PEOPLE);
  const other = body.otherLanguages.count;
  return { people, titles: body.items, none: !body.items.length && !other && !people.length };
}
