// The library's A–Z rail (board Library1900): names are sorted without a leading "the", digits and signs come first
// as "#". Pure, so the jump is tested.
export const LETTERS = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"] as const;

/** The rail letter of a name: "The Long Room" is L, "Ärzte" is A, "99 Luftballons" is #. */
export function letterOf(name: string): string {
  const first = name
    .trim()
    .replace(/^the\s+(?=\S)/i, "")
    .normalize("NFKD")
    .charAt(0)
    .toUpperCase();
  return first >= "A" && first <= "Z" ? first : "#";
}

const rank = (letter: string) => LETTERS.indexOf(letter as (typeof LETTERS)[number]);

/** True once the loaded names reach `letter` or beyond: more pages cannot bring it in (the list is sorted). */
export const reached = (letter: string, lastName: string | undefined) =>
  lastName !== undefined && rank(letterOf(lastName)) >= rank(letter);

/** The first item of each letter in the loaded list, by index: `{ A: 0, B: 7, … }`. */
export function firstOfEach(names: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  names.forEach((n, i) => {
    const l = letterOf(n);
    if (!(l in out)) out[l] = i;
  });
  return out;
}

/** The letter to scroll to for a tap on `letter`: itself, or the next one that has an entry; null past the end. */
export function target(letter: string, firsts: Record<string, number>): string | null {
  return LETTERS.slice(Math.max(rank(letter), 0)).find((l) => l in firsts) ?? null;
}
