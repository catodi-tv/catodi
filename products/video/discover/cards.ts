// video.discover (spec.md "Cards"): TMDB hits as the cards of Discover and of a title's similar titles.
import type { discover } from "@catodi/contract";
import type { Db } from "@catodi/kernel/db";
import { and, eq, inArray, like } from "drizzle-orm";
import type { z } from "zod";
import { latin } from "../catalog/catalog.ts";
import { type Card, type Catalog, externalId, tmdbValue, type Viewer } from "../catalog/index.ts";
import type { TmdbHit } from "../catalog/tmdb.ts";
import { rating } from "../ratings/schema.ts";
import type { discoverRef } from "./schema.ts";

export type DiscoverCard = z.infer<typeof discover.DiscoverCard>;
export type Ref = Omit<typeof discoverRef.$inferSelect, "subject" | "checkedAt">;
/** A hit of one of TMDB's lists; `date`: the day its row is about, absent: none shown. */
export type Found = { kind: "movie" | "series"; hit: TmdbHit; date?: string | null };

/** Under this many votes TMDB's average is noise and not shown: three votes make a 10. */
export const TMDB_VOTES = 20;

export const subjectOf = (kind: "movie" | "series", id: number) => `tmdb:${kind === "movie" ? "movie" : "tv"}:${id}`;

/**
 * When a film is out at home for a country: its own day, else the United States' (TMDB knows few home dates of many
 * countries), else the first anywhere. `country` is set when the day is another country's.
 */
export function homeDate(
  home: Record<string, string>,
  country: string,
): { date: string; country: string | null } | null {
  const own = home[country];
  if (own) return { date: own, country: null };
  if (home.US) return { date: home.US, country: "US" };
  const [first] = Object.entries(home).sort((a, b) => a[1].localeCompare(b[1]));
  return first ? { date: first[1], country: first[0] } : null;
}

/** A title of the viewer's library as a card. */
export const ownCard = (c: Card, subject: string | null, v: Viewer): DiscoverCard => {
  const first = v.audioLangs[0];
  return {
    subject,
    kind: c.kind,
    name: c.name,
    year: c.year,
    poster: c.poster,
    posterUrl: null,
    titleId: c.id,
    missingLang:
      first && c.availability === "available" && !c.langs.includes(first) && c.moreLangs === 0 ? first : null,
    date: null,
    score: c.imdbRating === null ? null : { value: c.imdbRating, source: "imdb" },
    newEpisodes: 0,
  };
};

/**
 * One card per hit, in the same order. A title in the library shows as the viewer sees it there; one they may not see
 * looks like any title the library lacks. `refs`: what Catodi remembers of these subjects (refs.ts); without it only
 * library titles have IMDb's score.
 */
export function createCards(deps: {
  db: Db["db"];
  catalog: Pick<Catalog, "cardsOf" | "imageBase">;
  refs?: (subjects: string[]) => Promise<Map<string, Ref>>;
}) {
  const { db, catalog } = deps;
  return async (v: Viewer, found: Found[]): Promise<DiscoverCard[]> => {
    if (!found.length) return [];
    const tmdbOf = (f: Found) => tmdbValue(f.kind === "movie" ? "movie" : "tv", f.hit.id);
    const [owners, refs] = await Promise.all([
      db
        .select({ id: externalId.owner, value: externalId.value })
        .from(externalId)
        .where(
          and(
            eq(externalId.source, "tmdb"),
            inArray(externalId.value, found.map(tmdbOf)),
            like(externalId.owner, "ti\\_%"),
          ),
        ),
      deps.refs?.(found.map((f) => subjectOf(f.kind, f.hit.id))) ?? new Map<string, Ref>(),
    ]);
    const imdb = [...refs.values()].flatMap((r) => r.imdbId ?? []);
    const [cards, rated] = await Promise.all([
      catalog.cardsOf(
        v,
        owners.map((o) => o.id),
        { missing: true },
      ),
      imdb.length
        ? db.select({ id: rating.imdbId, value: rating.value }).from(rating).where(inArray(rating.imdbId, imdb))
        : [],
    ]);
    const byId = new Map(cards.map((c) => [c.id, c]));
    const own = new Map(
      owners.flatMap((o) => {
        const c = byId.get(o.id);
        return c ? [[o.value, c] as const] : [];
      }),
    );
    const scores = new Map(rated.map((r) => [r.id, r.value]));
    return found.map((f): DiscoverCard => {
      const { hit: h, kind } = f;
      const subject = subjectOf(kind, h.id);
      const ref = refs.get(subject);
      const imdbScore = ref?.imdbId ? scores.get(ref.imdbId) : undefined;
      const score: DiscoverCard["score"] =
        imdbScore !== undefined
          ? { value: imdbScore, source: "imdb" }
          : h.vote_average && (h.vote_count ?? 0) >= TMDB_VOTES
            ? { value: Math.round(h.vote_average * 10) / 10, source: "tmdb" }
            : null;
      const posterUrl = h.poster_path ? `${catalog.imageBase}/w342${h.poster_path}` : null;
      const date = f.date || null;
      const c = own.get(tmdbOf(f));
      if (c) {
        const mine = ownCard(c, subject, v);
        return { ...mine, posterUrl: mine.poster ? null : posterUrl, date, score: mine.score ?? score };
      }
      // TMDB answers the original name when it has none in the viewer's language: English for one they cannot read.
      const listed = h.title || h.name || h.original_title || h.original_name || "";
      const unreadable = !!listed && !latin(listed) && !v.textLangs.includes(h.original_language ?? "");
      return {
        subject,
        kind,
        name: (unreadable && ref?.name) || listed || ref?.name || "",
        year: Number((ref?.released || h.release_date || h.first_air_date || "").slice(0, 4)) || null,
        poster: null,
        posterUrl,
        titleId: null,
        missingLang: null,
        date,
        score,
        newEpisodes: 0,
      };
    });
  };
}
