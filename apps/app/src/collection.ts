// The collection page's rules (board DeskCollection), pure so bun test covers them: the films in order with the ones
// the library lacks in their place, and the line "1 von 3 gesehen · 1 fehlt".
import type { Schemas } from "@catodi/client";
import type { translator } from "@catodi/i18n";

type Tr = ReturnType<typeof translator>;
type Card = Schemas["Card"];
type Detail = Schemas["CollectionDetail"];

export type Part = { n: number | null; card: Card; seen: boolean } | { n: number; missing: Detail["missing"][number] };

/**
 * A TMDB collection's films by year with the missing ones where they belong, numbered "1 · Orbit". A manual
 * collection keeps its order, without numbers (people ordered it, it is not a series).
 */
export function partsOf(c: Detail, cards: readonly Card[]): Part[] {
  const seen = new Set(c.watchedIds);
  const own = cards.map((card) => ({ card, seen: seen.has(card.id), year: card.year }));
  if (c.source !== "tmdb") return own.map((x) => ({ n: null, card: x.card, seen: x.seen }));
  // Hermes (Android) has no Array.prototype.toSorted: it crashed the collection page (round 3, 30 Nov).
  const all = [
    ...own.map((x) => ({ at: x.year ?? 9999, part: { card: x.card, seen: x.seen } as const })),
    ...c.missing.map((m) => ({ at: m.year ?? 9999, part: { missing: m } as const })),
  ].sort((a, b) => a.at - b.at);
  return all.map((x, i) => ({ n: i + 1, ...x.part }));
}

/** "1 von 3 gesehen · 1 fehlt": watched of the films the library has, and how many are missing. */
export const collectionLine = (c: Detail, t: Tr) =>
  [
    t("boxSetWatched", { n: c.watched, of: c.titles }),
    c.missing.length ? t("collectionMissing", { n: c.missing.length }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
