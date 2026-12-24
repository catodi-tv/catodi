// The TMDB v3 client (spec.md "Metadata"): bearer token, a token bucket of 40 requests per second, a 429 waits its
// Retry-After. Typed only as far as Catodi reads the payloads (developer.themoviedb.org). The token never reaches a log.
import { defineError, Problem } from "@catodi/kernel";

export const TMDB_API = "https://api.themoviedb.org";
export const TMDB_IMAGES = "https://image.tmdb.org/t/p";

/**
 * TMDB's series genres that merge two film genres, as those (VAPP-1): one genre per idea on Home and in the pickers,
 * and an "Action & Adventure" series is in Action. Migration 0021 re-mapped the stored titles and smart lists.
 */
const TV_GENRES: Record<number, number[]> = {
  10759: [28, 12], // Action & Adventure → Action, Adventure
  10765: [878, 14], // Sci-Fi & Fantasy → Science Fiction, Fantasy
  10768: [10752], // War & Politics → War
  10762: [10751], // Kids → Family
};
export const filmGenres = (ids: number[]) => [...new Set(ids.flatMap((id) => TV_GENRES[id] ?? [id]))];
const PER_SECOND = 40;
const RETRIES = 3;
/** A request TMDB never answers fails after this, so nothing waits on it for minutes. */
const TIMEOUT_MS = 30_000;

export const tmdbErrors = {
  unavailable: defineError({
    code: "catalog.tmdb-unavailable",
    status: 502,
    title: "TMDB did not answer or refused the request; try again later.",
  }),
};

export type TmdbImage = {
  file_path: string;
  width: number;
  height: number;
  iso_639_1: string | null;
  vote_average?: number;
};
type Translation = {
  iso_639_1: string;
  iso_3166_1: string;
  data: { title?: string; name?: string; overview?: string; tagline?: string };
};
type Credits = {
  cast: { id: number; name: string; character: string | null; order: number; profile_path: string | null }[];
  crew: { id: number; name: string; job: string; profile_path: string | null }[];
};
type Common = {
  id: number;
  original_language: string;
  overview: string;
  tagline?: string;
  genres: { id: number; name: string }[];
  popularity: number;
  translations?: { translations: Translation[] };
  images?: { posters: TmdbImage[]; backdrops: TmdbImage[]; logos?: TmdbImage[] };
  credits?: Credits;
};
export type TmdbMovie = Common & {
  title: string;
  original_title: string;
  release_date: string;
  runtime: number | null;
  belongs_to_collection: { id: number; name: string } | null;
  alternative_titles?: { titles: { iso_3166_1: string; title: string }[] };
  external_ids?: { imdb_id: string | null };
  /** Released, Post Production, Planned, … */
  status?: string;
  release_dates?: {
    results: { iso_3166_1: string; release_dates: { certification: string; type: number; release_date: string }[] }[];
  };
};
/** What the details page of a title the library may lack reads on top (video.discover). */
type Extra = {
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number;
  vote_count?: number;
  /** Films list them as `keywords`, series as `results`. */
  keywords?: { keywords?: { id: number; name: string }[]; results?: { id: number; name: string }[] };
  videos?: {
    results: {
      key: string;
      site: string;
      type: string;
      official?: boolean;
      iso_639_1: string;
      published_at?: string;
    }[];
  };
  recommendations?: { results: TmdbHit[] };
};
export type TmdbMovieDetails = TmdbMovie & Extra;
type AiredEpisode = { air_date: string | null; season_number: number; episode_number: number; runtime?: number | null };
export type TmdbShowDetails = TmdbShow &
  Extra & {
    status?: string;
    last_air_date?: string | null;
    last_episode_to_air?: AiredEpisode | null;
    next_episode_to_air?: AiredEpisode | null;
    episode_run_time?: number[];
    number_of_seasons?: number;
    number_of_episodes?: number;
  };
export type TmdbCollection = {
  id: number;
  name: string;
  parts: { id: number; title: string; release_date?: string }[];
};
export type TmdbSeasonRef = {
  season_number: number;
  episode_count: number;
  air_date: string | null;
  name: string;
  poster_path?: string | null;
};
export type TmdbShow = Common & {
  name: string;
  original_name: string;
  first_air_date: string;
  created_by?: { id: number; name: string; profile_path: string | null }[];
  seasons: TmdbSeasonRef[];
  alternative_titles?: { results: { iso_3166_1: string; title: string }[] };
  external_ids?: { imdb_id: string | null; tvdb_id: number | null };
  content_ratings?: { results: { iso_3166_1: string; rating: string }[] };
  episode_groups?: { results: { id: string; name: string; type: number }[] };
  /** Everyone over all seasons; `credits` is only the latest season's (VAPP-13). */
  aggregate_credits?: {
    cast: {
      id: number;
      name: string;
      order: number;
      profile_path: string | null;
      roles: { character: string | null; episode_count: number }[];
    }[];
  };
};
export type TmdbEpisode = {
  id: number;
  season_number: number;
  episode_number: number;
  name: string;
  overview: string;
  air_date: string | null;
  runtime: number | null;
  still_path: string | null;
};
export type TmdbSeason = { season_number: number; name: string; air_date: string | null; episodes: TmdbEpisode[] };
export type TmdbGroup = { groups: { order: number; episodes: (TmdbEpisode & { order: number })[] }[] };
export type TmdbHit = {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  overview?: string;
  poster_path?: string | null;
  popularity?: number;
  vote_average?: number;
  vote_count?: number;
  original_language?: string;
  genre_ids?: number[];
};

/** One entry of a person's combined credits: a movie or a show, as cast (character) or crew (job). */
export type TmdbPersonCredit = {
  id: number;
  media_type: "movie" | "tv";
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  character?: string | null;
  job?: string;
  episode_count?: number;
  popularity?: number;
  adult?: boolean;
};
export type TmdbPerson = {
  id: number;
  name: string;
  biography: string;
  birthday: string | null;
  deathday: string | null;
  place_of_birth: string | null;
  known_for_department: string | null;
  profile_path: string | null;
  combined_credits?: { cast: TmdbPersonCredit[]; crew: TmdbPersonCredit[] };
  translations?: { translations: { iso_639_1: string; data: { biography?: string } }[] };
};

export type Tmdb = ReturnType<typeof createTmdb>;
export type TmdbList = "trending/movie/week" | "trending/tv/week";

const MOVIE_APPEND = "translations,alternative_titles,images,credits,external_ids,release_dates";
const TV_APPEND =
  "translations,alternative_titles,images,credits,aggregate_credits,external_ids,content_ratings,episode_groups";
const DETAILS_APPEND = "translations,images,credits,external_ids,keywords,videos,recommendations";

/**
 * A show's cast is the whole series' (`aggregate_credits`, by episodes), each with the role of most episodes: the
 * latest season's alone named Night Country's cast for all of True Detective (VAPP-13). The crew stays the show's own.
 */
export const showCast = (x: TmdbShow): TmdbShow =>
  x.aggregate_credits
    ? {
        ...x,
        credits: {
          cast: x.aggregate_credits.cast.map(({ roles, ...c }) => ({
            ...c,
            character: roles.toSorted((a, b) => b.episode_count - a.episode_count)[0]?.character ?? null,
          })),
          crew: x.credits?.crew ?? [],
        },
      }
    : x;

export function createTmdb(opts: {
  token: string;
  fetch?: (req: Request) => Promise<Response>;
  base?: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}) {
  const base = opts.base ?? TMDB_API;
  const doFetch = opts.fetch ?? ((r: Request) => fetch(r));
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => Bun.sleep(ms));
  let tokens = PER_SECOND;
  let last = now();

  /** Token bucket: refills 40 per second, holds at most 40. */
  async function take() {
    for (;;) {
      const t = now();
      tokens = Math.min(PER_SECOND, tokens + ((t - last) * PER_SECOND) / 1000);
      last = t;
      if (tokens >= 1) {
        tokens -= 1;
        return;
      }
      await sleep(Math.ceil(((1 - tokens) * 1000) / PER_SECOND));
    }
  }

  /** GET a path; null on 404; Problem `catalog.tmdb-unavailable` on anything else that is not 2xx. */
  async function get<T>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T | null> {
    const url = new URL(`/3${path}`, base);
    for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    for (let attempt = 0; ; attempt++) {
      await take();
      const res = await doFetch(
        new Request(url.toString(), {
          headers: { authorization: `Bearer ${opts.token}`, accept: "application/json" },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        }),
      ).catch(() => null);
      if (res?.status === 404) return null;
      if (res?.ok) {
        const body = (await res.json().catch(() => undefined)) as T | undefined;
        if (body !== undefined) return body;
      }
      if (res?.status === 429 && attempt < RETRIES) {
        await sleep(Math.max(1, Number(res.headers.get("retry-after")) || 1) * 1000);
        continue;
      }
      throw new Problem(tmdbErrors.unavailable, { status: res?.status ?? null, path });
    }
  }

  const images = (langs: string[]) => [...new Set(langs)].join(",") + (langs.length ? ",null" : "null");

  const details = (append: string, langs: string[]) => ({
    append_to_response: append,
    language: langs[0],
    include_image_language: images(langs),
    include_video_language: [...new Set([langs[0] ?? "en", "en"])].join(","),
  });

  return {
    movie: (id: number, langs: string[]) =>
      get<TmdbMovie>(`/movie/${id}`, { append_to_response: MOVIE_APPEND, include_image_language: images(langs) }),
    tv: (id: number, langs: string[]) =>
      get<TmdbShow>(`/tv/${id}`, { append_to_response: TV_APPEND, include_image_language: images(langs) }).then(
        (x) => x && showCast(x),
      ),
    /** The details page: texts, genres and recommendations in the first language, trailers in it and in English. */
    movieDetails: (id: number, langs: string[]) =>
      get<TmdbMovieDetails>(`/movie/${id}`, details(`${DETAILS_APPEND},release_dates`, langs)),
    showDetails: (id: number, langs: string[]) =>
      get<TmdbShowDetails>(`/tv/${id}`, details(`${DETAILS_APPEND},aggregate_credits,content_ratings`, langs)).then(
        (x): TmdbShowDetails | null => x && { ...x, ...showCast(x) },
      ),
    collection: (id: number) => get<TmdbCollection>(`/collection/${id}`, { language: "en" }),
    person: (id: number) => get<TmdbPerson>(`/person/${id}`, { append_to_response: "combined_credits,translations" }),
    season: (id: number, n: number, lang: string) => get<TmdbSeason>(`/tv/${id}/season/${n}`, { language: lang }),
    episodeGroup: (id: string) => get<TmdbGroup>(`/tv/episode_group/${encodeURIComponent(id)}`),
    async search(kind: "movie" | "tv", q: string, year: number | null, lang: string): Promise<TmdbHit[]> {
      const r = await get<{ results: TmdbHit[] }>(`/search/${kind}`, {
        query: q,
        language: lang,
        [kind === "movie" ? "year" : "first_air_date_year"]: year ?? undefined,
      });
      return r?.results ?? [];
    },
    async find(id: string, source: "imdb_id" | "tvdb_id") {
      const r = await get<{ movie_results: TmdbHit[]; tv_results: TmdbHit[] }>(`/find/${encodeURIComponent(id)}`, {
        external_source: source,
      });
      return { movie: r?.movie_results ?? [], tv: r?.tv_results ?? [] };
    },
    /** What is trending this week; the first page. */
    async list(path: TmdbList, lang: string): Promise<TmdbHit[]> {
      return (await get<{ results: TmdbHit[] }>(`/${path}`, { language: lang }))?.results ?? [];
    },
    /** One page of /discover (its filters are `query`) with how many pages can be read: TMDB serves at most 500. */
    async discover(kind: "movie" | "tv", query: Record<string, string | number | undefined>) {
      const r = await get<{ results: TmdbHit[]; total_pages: number }>(`/discover/${kind}`, query);
      return { hits: r?.results ?? [], pages: Math.min(r?.total_pages ?? 0, 500) };
    },
    /** Keywords (English) by name, best match first. */
    async keywords(query: string) {
      return (await get<{ results: { id: number; name: string }[] }>("/search/keyword", { query }))?.results ?? [];
    },
    /** What Discover keeps of a title it lists: the English name, the IMDb ID, the first release and a film's dates per country. */
    brief: (kind: "movie" | "tv", id: number) =>
      get<
        Pick<TmdbMovie, "title" | "release_date" | "external_ids" | "release_dates"> &
          Partial<Pick<TmdbShow, "name" | "first_air_date">>
      >(`/${kind}/${id}`, {
        append_to_response: kind === "movie" ? "external_ids,release_dates" : "external_ids",
      }),
    /** IDs TMDB changed since `start` (YYYY-MM-DD), every page. */
    async changes(kind: "movie" | "tv", start: string): Promise<number[]> {
      const ids: number[] = [];
      for (let page = 1; ; page++) {
        const r = await get<{ results: { id: number }[]; total_pages: number }>(`/${kind}/changes`, {
          start_date: start,
          page,
        });
        ids.push(...(r?.results ?? []).map((x) => x.id));
        if (!r || page >= r.total_pages || page >= 50) return ids;
      }
    },
    async genres(kind: "movie" | "tv", lang: string) {
      return (
        (await get<{ genres: { id: number; name: string }[] }>(`/genre/${kind}/list`, { language: lang }))?.genres ?? []
      );
    },
  };
}
