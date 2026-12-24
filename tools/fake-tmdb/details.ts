// Two invented titles with everything a details page shows (20 people, tags, trailers, release dates per country, the
// next episode). Found by ID, by their people and in a test's own catalogue; never in search or a list.
import type { FakeMovie, FakeShow } from "./index.ts";
import { type FakeDetails, hitOf } from "./lists.ts";

/** What /movie/{id} and /tv/{id} answer beyond the lists' details; every title may carry it. */
export type FakeSubject = FakeDetails & {
  status?: string;
  videos?: { key: string; lang: string; type?: string; official?: boolean; site?: string; published?: string }[];
  /** IDs of the same kind, resolved in the fake's titles. */
  recommendations?: number[];
  /** Series: the last and the next episode. */
  last?: { date: string; season: number; episode: number; runtime?: number };
  next?: { date: string; season: number; episode: number };
};

const people = (from: number) =>
  Array.from({ length: 20 }, (_, i) => ({
    id: from + i,
    name: `Robin Example ${i + 1}`,
    character: `Character ${i + 1}`,
    ...(i % 3 ? { photo: `/person-${from + i}.jpg` } : {}),
  }));

export const DETAILED_MOVIES: FakeMovie[] = [
  {
    id: 950001,
    title: "The Quiet Harbour",
    original: "Der stille Hafen",
    originalLanguage: "de",
    date: "2026-11-12",
    runtime: 118,
    genres: [18, 80],
    popularity: 70,
    imdb: "tt9500001",
    text: {
      en: {
        name: "The Quiet Harbour",
        overview: "A pilot finds a ship lost for forty years.",
        tagline: "It came back.",
      },
      // As TMDB: the original language's translation leaves the name out.
      de: { name: "", overview: "Ein Lotse findet ein verschollenes Schiff." },
      it: { name: "Il porto silenzioso" },
    },
    ratings: { DE: "12", US: "PG-13" },
    posters: [
      { path: "/harbour-en.jpg", lang: "en", w: 1000, h: 1500, votes: 9 },
      { path: "/harbour-de.jpg", lang: "de", w: 1000, h: 1500, votes: 5 },
    ],
    backdrops: [{ path: "/harbour-bd.jpg", lang: null, w: 1920, h: 1080 }],
    cast: people(960001),
    directors: [{ id: 960101, name: "Kim Sample" }],
    writers: [
      { id: 960102, name: "Alex Sample" },
      { id: 960101, name: "Kim Sample" },
    ],
    details: {
      status: "Released",
      releases: {
        DE: [
          { type: 3, date: "2026-12-17" },
          { type: 5, date: "2027-03-20" },
          { type: 4, date: "2027-03-03" },
        ],
        US: [
          { type: 3, date: "2026-11-12" },
          { type: 4, date: "2027-01-15" },
        ],
      },
      keywords: [
        { id: 10051, name: "heist" },
        { id: 4379, name: "time travel" },
      ],
      videos: [
        { key: "aaaaaaaaaaa", lang: "en", published: "2026-08-01" },
        { key: "bbbbbbbbbbb", lang: "en", published: "2026-10-01" },
        { key: "ccccccccccc", lang: "de", published: "2026-09-01" },
        { key: "ddddddddddd", lang: "de", published: "2026-11-01", official: false },
        { key: "eeeeeeeeeee", lang: "de", published: "2026-11-02", type: "Teaser" },
      ],
      recommendations: [238, 603],
      score: { average: 7.3, votes: 911 },
    },
  },
];

export const DETAILED_SHOWS: FakeShow[] = [
  {
    id: 950002,
    name: "Paper Lamplights",
    original: "紙の灯",
    originalLanguage: "ja",
    date: "2026-10-04",
    genres: [16, 35],
    popularity: 60,
    imdb: "tt9500002",
    tvdb: 950102,
    text: { en: { name: "Paper Lamplights", overview: "A lamplight maker's last summer." } },
    ratings: { US: "TV-14", DE: "12" },
    posters: [{ path: "/lamplights.jpg", lang: null, w: 1000, h: 1500 }],
    backdrops: [],
    cast: people(960201),
    creators: [{ id: 960301, name: "Jo Sample" }],
    seasons: { 1: 12 },
    details: {
      status: "Returning Series",
      keywords: [{ id: 210024, name: "anime" }],
      videos: [{ key: "fffffffffff", lang: "en", published: "2026-09-01" }],
      recommendations: [30001],
      score: { average: 8.1, votes: 240 },
      last: { date: "2026-11-22", season: 1, episode: 8, runtime: 24 },
      next: { date: "2026-11-29", season: 1, episode: 9 },
    },
  },
];

/** The fields and appended parts of a title's `details`, as TMDB shapes them. */
export function detailFields(x: FakeMovie | FakeShow, q: URLSearchParams, others: (FakeMovie | FakeShow)[]) {
  const append = new Set((q.get("append_to_response") ?? "").split(","));
  const d = x.details ?? {};
  const movie = "title" in x;
  const episode = (e: FakeSubject["last"]) =>
    e ? { air_date: e.date, season_number: e.season, episode_number: e.episode, runtime: e.runtime ?? null } : null;
  return {
    status: d.status ?? (movie ? "Released" : "Ended"),
    vote_average: d.score?.average ?? 0,
    vote_count: d.score?.votes ?? 0,
    ...(!movie && {
      last_air_date: d.last?.date ?? x.date,
      last_episode_to_air: episode(d.last),
      next_episode_to_air: episode(d.next),
      episode_run_time: [],
    }),
    ...(append.has("keywords") && { keywords: { [movie ? "keywords" : "results"]: d.keywords ?? [] } }),
    ...(append.has("videos") && {
      videos: {
        results: (d.videos ?? []).map((v) => ({
          key: v.key,
          site: v.site ?? "YouTube",
          type: v.type ?? "Trailer",
          official: v.official ?? true,
          iso_639_1: v.lang,
          published_at: `${v.published ?? x.date}T09:00:00.000Z`,
        })),
      },
    }),
    ...(append.has("recommendations") && {
      recommendations: {
        page: 1,
        results: (d.recommendations ?? []).flatMap((id) =>
          others
            .filter((o) => o.id === id && "title" in o === movie)
            .map((o) => ({ ...hitOf(o, q), media_type: movie ? "movie" : "tv" })),
        ),
      },
    }),
  };
}
