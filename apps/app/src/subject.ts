// The words of the details page of a title the library may lack (app/discover/[subject].tsx), pure so bun test covers
// them: the facts line and the line of dates a person understands.
import type { Schemas } from "@catodi/client";
import type { translator } from "@catodi/i18n";
import { ratingValue } from "./household.ts";
import { episodeCode } from "./title.ts";

export type Subject = Schemas["SubjectScreen"];
type Tr = ReturnType<typeof translator>;

/** "Film · 2026 · 118 min · IMDb 7.6 (18,234 votes)"; TMDB's score, named, when IMDb has none; `short` without votes. */
export function subjectFacts(
  s: Pick<Subject, "kind" | "year" | "runtimeMin" | "seasons" | "imdb" | "tmdb">,
  t: Tr,
  locale: string,
  short = false,
): string[] {
  const r = s.imdb ?? s.tmdb;
  const value = r ? ratingValue(r.value, locale) : "";
  return [
    t(s.kind === "movie" ? "requestKindMovie" : "requestKindSeries"),
    s.year ? `${s.year}` : null,
    s.kind === "movie" && s.runtimeMin ? t("minutes", { n: s.runtimeMin }) : null,
    s.kind === "series" && s.seasons ? t("titleSeasonCount", { n: s.seasons }) : null,
    !r
      ? null
      : short
        ? `${s.imdb ? "IMDb" : "TMDB"} ${value}`
        : t(s.imdb ? "imdbRating" : "tmdbRating", { value, votes: r.votes.toLocaleString(locale) }),
  ].filter((x): x is string => !!x);
}

/** A release date as "20. Nov." in the locale ("Nov 20" in English); the year only when it is not this year. */
export function shortDate(iso: string, locale: string, now = Date.now()): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const sameYear = d.getUTCFullYear() === new Date(now).getUTCFullYear();
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(d);
}

const YEAR = 365 * 86_400_000;

/**
 * A film: "In cinemas 17 Dec · At home from about 3 Mar" ("At home since …" once it is out; another country's date
 * says which: "3 Mar (US)"; "No date for home yet" while its cinema date is less than a year ago, an old film without
 * one says nothing). A series: "Starts 12 Feb", "Next episode 7 Jan (S1 · E7)" or "Ended 2024". Null: nothing known.
 */
export function datesLine(
  s: Pick<Subject, "kind" | "year" | "status" | "dates">,
  t: Tr,
  locale: string,
  now = Date.now(),
): string | null {
  const d = s.dates;
  const today = new Date(now).toISOString().slice(0, 10);
  // "3 Mar" said in December is next March: the year only from half a year away.
  const date = (iso: string) =>
    shortDate(iso, locale, Math.abs(Date.parse(iso) - now) < YEAR / 2 ? Date.parse(iso) : now);
  if (s.kind === "series") {
    if (d.firstAired && d.firstAired > today) return t("subjectStarts", { date: date(d.firstAired) });
    if (d.next && d.next.date >= today)
      return t("subjectNext", {
        date: date(d.next.date),
        code: episodeCode({ season: d.next.season, number: d.next.episode }, t) ?? "",
      });
    return s.status === "ended" && d.lastAired ? t("subjectEnded", { year: d.lastAired.slice(0, 4) }) : null;
  }
  const out = d.cinema ?? (s.year ? `${s.year}-12-31` : null);
  const home = d.home
    ? t(d.home > today ? "subjectHomeFrom" : "subjectHomeSince", {
        date: d.homeCountry ? `${date(d.home)} (${d.homeCountry})` : date(d.home),
      })
    : !out || Date.parse(out) > now - YEAR
      ? t("subjectHomeUnknown")
      : null;
  return [d.cinema ? t("subjectCinema", { date: date(d.cinema) }) : null, home].filter(Boolean).join(" · ") || null;
}

/** Discover narrowed to a genre or a tag (its page reads these names; a tag's name comes along for its chip). */
export function discoverBy(s: Pick<Subject, "kind" | "anime">, by: { genre: number } | { tag: number; name: string }) {
  const type = s.anime ? "anime" : s.kind;
  return "genre" in by
    ? `/discover?type=${type}&genre=${by.genre}`
    : `/discover?type=${type}&tag=${by.tag}&tagName=${encodeURIComponent(by.name)}`;
}
