// Home's top 10 rotation (spec.md "Top rated"): each day, the same for everyone, one of all time, one year (the last
// ten years drawn more often) or this season (released in the last four months). The date that counts is a film's
// release date and a show's last aired episode; the order stays by rating (a show's minus SHOW_RATING_OFFSET).
// Pure: the caller hands in the titles.

export type TopMode = { mode: "all" | "season"; year: null } | { mode: "year"; year: number };
export const SEASON_MONTHS = 4;
export const RECENT_YEARS = 10;
/** The part of the year draw that goes to the last RECENT_YEARS years together; older years share the rest. */
export const RECENT_SHARE = 0.75;

/** A number in (0, 1) per seed. */
const unit = (seed: string) => (Number(BigInt(Bun.hash(seed)) % 4294967296n) + 0.5) / 4294967296;

/** The first day of this season: SEASON_MONTHS before today (YYYY-MM-DD, UTC). */
export function seasonFrom(today: string): string {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - SEASON_MONTHS);
  return d.toISOString().slice(0, 10);
}

/** These (distinct) years in a weighted random order for the seed (Efraimidis–Spirakis: key ln(u) / weight). */
export function yearOrder(years: number[], thisYear: number, seed: string): number[] {
  const isRecent = (y: number) => y > thisYear - RECENT_YEARS;
  const recent = years.filter(isRecent).length;
  const weight = (y: number) => (isRecent(y) ? RECENT_SHARE / recent : (1 - RECENT_SHARE) / (years.length - recent));
  return years
    .map((y) => ({ y, k: Math.log(unit(`${seed}:y${y}`)) / weight(y) }))
    .sort((a, b) => b.k - a.k)
    .map((x) => x.y);
}

/**
 * The day's mode and its titles: `ranked` holds every rated title, each with the date that counts. A year or the
 * season with fewer than `min` titles gives way to the next weighted year, the last of them to all time. Seeded by
 * the date alone, so everyone sees the same rotation and it holds all day.
 */
export function pickTop(
  ranked: { id: string; date: string | null }[],
  today: string,
  min: number,
): { mode: TopMode; ids: string[] } {
  const seed = `top:${today}`;
  const all = { mode: { mode: "all", year: null } as TopMode, ids: ranked.map((r) => r.id) };
  const pick = Math.floor(unit(`${seed}:mode`) * 3);
  if (pick === 0) return all;
  // Undated and not yet released titles only show in all time.
  const dated = ranked.flatMap((r) => (r.date && r.date <= today ? [{ id: r.id, date: r.date }] : []));
  const byYear = Map.groupBy(dated, (r) => Number(r.date.slice(0, 4)));
  const from = seasonFrom(today);
  const tries: [TopMode, string[]][] = [];
  if (pick === 2) tries.push([{ mode: "season", year: null }, dated.filter((r) => r.date >= from).map((r) => r.id)]);
  for (const year of yearOrder([...byYear.keys()], Number(today.slice(0, 4)), seed))
    tries.push([{ mode: "year", year }, (byYear.get(year) ?? []).map((r) => r.id)]);
  const hit = tries.find(([, ids]) => ids.length >= min);
  return hit ? { mode: hit[0], ids: hit[1] } : all;
}
