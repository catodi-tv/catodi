// The details page of a film or series the library may lack (spec.md "Details"): TMDB's record told for one viewer,
// IMDb's score, and what the viewer's library has of it and its people.
import type { discover } from "@catodi/contract";
import { Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import * as lang from "@catodi/lang";
import { and, eq, like } from "drizzle-orm";
import type { z } from "zod";
import { crewOf, movieRatings, titleText } from "../catalog/catalog.ts";
import { type Catalog, catalogErrors, dayCache, externalId, tmdbErrors, type Viewer } from "../catalog/index.ts";
import { JOB_ORDER } from "../catalog/people.ts";
import type { TmdbHit, TmdbImage, TmdbMovieDetails, TmdbShowDetails } from "../catalog/tmdb.ts";
import { rating } from "../ratings/schema.ts";
import type { createCards } from "./cards.ts";
import { filmDates } from "./dates.ts";

export type SubjectScreen = z.infer<typeof discover.SubjectScreen>;
type Kind = SubjectScreen["kind"];
type Person<T> = Omit<T, "id"> & { tmdb: number };
/** What TMDB says, the same for every viewer of these languages and country; kept for a day. */
type Facts = Omit<SubjectScreen, "titleId" | "imdb" | "cast" | "crew" | "similar" | "requestable"> & {
  imdbId: string | null;
  cast: Person<SubjectScreen["cast"][number]>[];
  crew: Person<SubjectScreen["crew"][number]>[];
  similar: TmdbHit[];
};

const CAST = 20;
const CREW = 12;
const TAGS = 20;
const SIMILAR = 20;
const KEPT = 300;
const ANIMATION = 16;

/** TMDB answers "" for a date it does not know. */
const dateOf = (d: string | null | undefined) => d || null;
const blank = (s: string | null | undefined) => (s?.trim() ? s.trim() : null);
const firstBy = <T>(xs: T[], key: (x: T) => unknown) =>
  xs.filter((x, i) => xs.findIndex((y) => key(y) === key(x)) === i);

/** YouTube's page of the newest official trailer in the viewer's language, else in English. */
export function trailerOf(videos: NonNullable<TmdbMovieDetails["videos"]>["results"], l: string): string | null {
  const official = videos
    .filter((v) => v.site === "YouTube" && v.type === "Trailer" && v.official && /^[\w-]{5,20}$/.test(v.key))
    .toSorted((a, b) => (b.published_at ?? "").localeCompare(a.published_at ?? ""));
  const v = official.find((x) => x.iso_639_1 === l) ?? official.find((x) => x.iso_639_1 === "en");
  return v ? `https://www.youtube.com/watch?v=${v.key}` : null;
}

export function subjectFacts(
  subject: string,
  x: { film: TmdbMovieDetails } | { show: TmdbShowDetails },
  v: Pick<Viewer, "textLangs" | "country">,
  imageBase: string,
  today: string,
): Facts {
  const film = "film" in x ? x.film : null;
  const show = "show" in x ? x.show : null;
  const m = "film" in x ? x.film : x.show;
  const kind: Kind = film ? "movie" : "series";
  const original = {
    originalName: film?.original_title ?? show?.original_name ?? "",
    originalLanguage: lang.baseCode(m.original_language),
  };
  const rows = (m.translations?.translations ?? []).map(({ iso_639_1: l, data }) => ({
    lang: l,
    // TMDB leaves the name out of the original language's translation.
    name: blank(data.title ?? data.name) ?? (l === original.originalLanguage ? original.originalName : null),
    overview: data.overview,
    tagline: data.tagline,
    locked: [],
  }));
  const shown = titleText(rows, v, original).name;
  // English before the original here: many titles come from languages the viewer does not read.
  const text = lang.pickText(rows, [...v.textLangs, "en"], original.originalLanguage);
  const image = (
    kind: "poster" | "backdrop",
    list: TmdbImage[] | undefined,
    main: string | null | undefined,
    w: number,
  ) => {
    const refs = (list ?? []).map((i, rank) => ({ lang: i.iso_639_1, rank, path: i.file_path }));
    const path = lang.pickImage(refs, kind, v.textLangs, original.originalLanguage)?.path ?? main;
    return path ? `${imageBase}/w${w}${path}` : null;
  };
  const photo = (p: string | null) => (p ? `${imageBase}/w185${p}` : null);
  const named = (xs: { id: number; name: string }[] | undefined) =>
    (xs ?? []).flatMap((g) => {
      const name = blank(g.name);
      return name ? [{ id: g.id, name }] : [];
    });

  const first = dateOf(show?.first_air_date);
  const dates = film ? filmDates(film, v.country) : { cinema: null, home: null, homeCountry: null };
  const out = [dates.cinema, dates.home, first].some((d) => d !== null && d <= today);
  const next = show?.next_episode_to_air;
  const nextDay = dateOf(next?.air_date);
  const status = (): Facts["status"] => {
    if (show?.status === "Ended" || show?.status === "Canceled") return "ended";
    if (out) return show ? "running" : "released";
    if (film?.status === "Released" && !dates.cinema && !dates.home) return "released";
    return m.status === "Canceled" ? null : "upcoming";
  };
  const name = shown || film?.title || show?.name || "";
  return {
    subject,
    kind,
    anime: !!show && original.originalLanguage === "ja" && m.genres.some((g) => g.id === ANIMATION),
    name,
    originalName: original.originalName && original.originalName !== name ? original.originalName : null,
    year: Number((film ? film.release_date : show?.first_air_date)?.slice(0, 4)) || null,
    tagline: text.tagline ?? blank(m.tagline),
    overview: text.overview ?? blank(m.overview),
    posterUrl: image("poster", m.images?.posters, m.poster_path, 342),
    backdropUrl: image("backdrop", m.images?.backdrops, m.backdrop_path, 1280),
    genres: named(m.genres),
    tags: named(m.keywords?.keywords ?? m.keywords?.results).slice(0, TAGS),
    originalLang: original.originalLanguage,
    runtimeMin: (film ? film.runtime : (show?.episode_run_time?.[0] ?? show?.last_episode_to_air?.runtime)) || null,
    certification: blank(
      film
        ? movieRatings(film)[v.country]
        : show?.content_ratings?.results.find((r) => r.iso_3166_1 === v.country)?.rating,
    ),
    tmdb: m.vote_count ? { value: Math.round((m.vote_average ?? 0) * 10) / 10, votes: m.vote_count } : null,
    dates: {
      ...dates,
      firstAired: first,
      lastAired: dateOf(show?.last_episode_to_air?.air_date ?? show?.last_air_date),
      next:
        next && nextDay && nextDay >= today
          ? { date: nextDay, season: next.season_number, episode: next.episode_number }
          : null,
    },
    status: status(),
    seasons: show?.number_of_seasons ?? null,
    episodes: show?.number_of_episodes ?? null,
    trailerUrl: trailerOf(m.videos?.results ?? [], v.textLangs[0] ?? "en"),
    imdbId: blank(m.external_ids?.imdb_id)?.toLowerCase() ?? null,
    cast: firstBy(
      (m.credits?.cast ?? []).toSorted((a, b) => a.order - b.order),
      (c) => c.id,
    )
      .slice(0, CAST)
      .map((c) => ({ tmdb: c.id, name: c.name, character: blank(c.character), photoUrl: photo(c.profile_path) })),
    crew: firstBy(crewOf(m), (c) => `${c.id} ${c.role}`)
      .toSorted((a, b) => JOB_ORDER.indexOf(a.role) - JOB_ORDER.indexOf(b.role))
      .slice(0, CREW)
      .map((c) => ({ tmdb: c.id, name: c.name, job: c.role, photoUrl: photo(c.profile_path) })),
    similar: (m.recommendations?.results ?? []).filter((h) => h.id !== m.id).slice(0, SIMILAR),
  };
}

export function createSubjects(deps: {
  db: Db["db"];
  catalog: Pick<Catalog, "tmdb" | "imageBase" | "cardsOf" | "peopleOf">;
  cards: ReturnType<typeof createCards>;
  wishKinds: () => Promise<ReadonlySet<string>>;
  now?: () => number;
}) {
  const { db, catalog } = deps;
  const now = deps.now ?? Date.now;
  const facts = dayCache<Facts | null>(KEPT, now);

  function factsOf(v: Viewer, subject: string): Promise<Facts | null> {
    const m = /^tmdb:(movie|tv):(\d{1,9})$/.exec(subject);
    if (!m) return Promise.resolve(null);
    const id = Number(m[2]);
    return facts([subject, v.country, ...v.textLangs].join("|"), async () => {
      const { tmdb, imageBase } = catalog;
      if (!tmdb) throw new Problem(tmdbErrors.unavailable);
      const film = m[1] === "movie" ? await tmdb.movieDetails(id, v.textLangs) : null;
      const show = m[1] === "tv" ? await tmdb.showDetails(id, v.textLangs) : null;
      const x = film ? { film } : show ? { show } : null;
      return x && subjectFacts(subject, x, v, imageBase, new Date(now()).toISOString().slice(0, 10));
    });
  }

  return async function screen(v: Viewer, subject: string): Promise<SubjectScreen> {
    const owned = await db
      .select({ id: externalId.owner })
      .from(externalId)
      .where(
        and(
          eq(externalId.source, "tmdb"),
          eq(externalId.value, subject.replace(/^tmdb:/, "")),
          like(externalId.owner, "ti\\_%"),
        ),
      );
    const [own] = await catalog.cardsOf(
      v,
      owned.map((o) => o.id),
    );
    // A kids profile learns nothing of titles its library lacks: no rating to check them by.
    if (v.kidsMaxAge !== null && !own) throw new Problem(catalogErrors.notFound);
    const f = await factsOf(v, subject);
    if (!f) throw new Problem(catalogErrors.notFound);
    const { imdbId, cast, crew, similar, ...rest } = f;
    const [kinds, people, cards, [score]] = await Promise.all([
      deps.wishKinds(),
      catalog.peopleOf(
        v,
        [...cast, ...crew].map((p) => p.tmdb),
      ),
      deps.cards(
        v,
        similar.map((hit) => ({ kind: f.kind, hit })),
      ),
      imdbId ? db.select().from(rating).where(eq(rating.imdbId, imdbId)) : [],
    ]);
    const requestable = v.kidsMaxAge === null && kinds.has(f.kind);
    const linked = <T extends { tmdb: number }>({ tmdb, ...p }: T) => ({
      id: people.get(tmdb) ?? `tmdb-${tmdb}`,
      ...p,
    });
    return {
      ...rest,
      titleId: own?.id ?? null,
      imdb: score ? { value: score.value, votes: score.votes } : null,
      cast: cast.map(linked),
      crew: crew.map(linked),
      // Titles nobody can get are not listed (owner): only the library's own then.
      similar: cards.filter((c) => requestable || c.titleId),
      requestable,
    };
  };
}
