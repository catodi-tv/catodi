// When a film is out (spec.md "Dates"): the one rule behind the details page and a request that waits (video.scan).
import type { TmdbMovie } from "../catalog/tmdb.ts";
import { homeDate } from "./cards.ts";
import { CINEMA, datesOf, HOME } from "./refs.ts";

/** Released this long ago without a word of a home release: out at home all the same (TMDB often lacks the date). */
const OUT_AFTER_MS = 90 * 24 * 3600_000;

type Film = Pick<TmdbMovie, "release_date" | "release_dates" | "status">;
const earliest = (days: Record<string, string>) => Object.values(days).sort()[0] ?? null;

/**
 * In cinemas and at home (digital or disc, whichever is first) in a country; `homeCountry` is set when the home date is
 * another country's. Without a cinema date there: TMDB's main date, unless the film goes straight to homes.
 */
export function filmDates(m: Film, country: string) {
  const cinema = datesOf(m, CINEMA);
  const homes = datesOf(m, HOME);
  const home = homeDate(homes, country);
  const straight = !earliest(cinema) && !!home;
  return {
    cinema: cinema[country] ?? (straight ? null : m.release_date || null),
    home: home?.date ?? null,
    homeCountry: home?.country ?? null,
  };
}

/** A film not out at home yet: when it is expected (null: no date known); null: it is out. */
export function filmWaits(m: Film, country: string, today: string): { expected: string | null } | null {
  const { cinema, home } = filmDates(m, country);
  const longAgo = new Date(Date.parse(today) - OUT_AFTER_MS).toISOString().slice(0, 10);
  // Long out elsewhere: a late disc in this country (a reissue) holds nothing back.
  if (home) return home > today && (earliest(datesOf(m, HOME)) ?? home) > longAgo ? { expected: home } : null;
  return (cinema ? cinema <= longAgo : m.status === "Released") ? null : { expected: null };
}
