// A fake TMDB (API v3) and a fake AniList (GraphQL) for tests and local runs: Catodi never needs the real services in
// tests. Shaped only after the public docs (developer.themoviedb.org/reference, docs.anilist.co, read 2026-11-24).
// The catalogue is a handful of titles written by hand: real IDs and names (facts), made-up overviews and art paths.
//   auth   Authorization: Bearer <FAKE_TMDB_TOKEN>; anything else answers 401 (TMDB status_code 7)
//   GET    /3/movie/{id}, /3/tv/{id}       append_to_response: translations, alternative_titles, images, credits,
//                                           aggregate_credits (tv),
//                                           external_ids, release_dates | content_ratings, episode_groups,
//                                           keywords, videos, recommendations (details.ts)
//   GET    /3/tv/{id}/season/{n}?language= episodes, names in that language when the fake has them
//   GET    /3/tv/episode_group/{id}
//   GET    /3/search/movie|tv?query=&year=|first_air_date_year=&language=
//   GET    /3/trending/{movie|tv}/week   every title, by popularity
//   GET    /3/discover/{movie|tv}, /3/search/keyword   lists.ts
//   GET    /3/find/{id}?external_source=imdb_id|tvdb_id
//   GET    /3/collection/{id}               the films of a series (the catalogue's plus `also`)
//   GET    /3/person/{id}                   append_to_response: combined_credits, translations (built from the titles'
//                                           credits plus PEOPLE's details and credits outside this catalogue)
//   GET    /3/movie/changes, /3/tv/changes, /3/genre/movie/list, /3/genre/tv/list
//   GET    /t/p/{size}/{file}                the image host: a few bytes naming the size and file (art.ts draws real
//                                           pictures for the design run: bright, busy, saturated and dark)
//   POST   /anilist                           Media(id, search, type: ANIME) with relations
// `failNext(status, retryAfter)` makes the next TMDB call fail once (429 tests).

import { DETAILED_MOVIES, DETAILED_SHOWS, detailFields, type FakeSubject } from "./details.ts";
import { discoverList, hitOf, keywordList, releasesOf } from "./lists.ts";

export { DETAILED_MOVIES, DETAILED_SHOWS } from "./details.ts";
export { inventedTitles, ratingsFile } from "./lists.ts";

export const FAKE_TMDB_TOKEN = "fake-tmdb-token-0001";

type Lang = string;
type Text = { name: string; overview?: string; tagline?: string };
type Img = { path: string; lang: Lang | null; w: number; h: number; votes?: number };

export type FakeMovie = {
  id: number;
  title: string;
  original: string;
  originalLanguage: Lang;
  date: string;
  runtime: number;
  genres: number[];
  popularity: number;
  imdb: string | null;
  text: Record<Lang, Text>;
  alternatives?: { country: string; title: string }[];
  ratings: Record<string, string>;
  posters: Img[];
  backdrops: Img[];
  logos?: Img[];
  cast: { id: number; name: string; character: string; photo?: string }[];
  directors?: { id: number; name: string }[];
  writers?: { id: number; name: string }[];
  /** `also`: parts of the series that are not in this catalogue (the library lacks them). */
  collection?: { id: number; name: string; also?: { id: number; title: string; date: string }[] };
  details?: FakeSubject;
};

export type FakeShow = {
  id: number;
  name: string;
  original: string;
  originalLanguage: Lang;
  date: string;
  genres: number[];
  popularity: number;
  imdb: string | null;
  tvdb: number | null;
  text: Record<Lang, Text>;
  alternatives?: { country: string; title: string }[];
  ratings: Record<string, string>;
  posters: Img[];
  backdrops: Img[];
  cast: { id: number; name: string; character: string; photo?: string }[];
  creators?: { id: number; name: string }[];
  /** Episodes per season, season 0 first when there are specials. */
  seasons: Record<number, number>;
  /** TMDB numbers some anime episodes on across seasons (Grand Voyage S14 starts at 523). */
  continuous?: boolean;
  /** Episode names per language: `<season>x<episode>` → name. */
  episodeNames?: Record<Lang, Record<string, string>>;
  /** Adds an "Absolute" (type 2) episode group over the regular seasons. */
  absoluteGroup?: boolean;
  details?: FakeSubject;
};

/** A credit outside this fake's titles: what a person page lists as "not in the library". */
export type FakeOtherCredit = {
  kind: "movie" | "tv";
  id: number;
  name: string;
  date: string;
  character?: string;
  job?: string;
  poster?: string;
  episodes?: number;
  popularity?: number;
};

/** Details of people the titles credit; anyone else gets a bare record built from the credits. */
export type FakePerson = {
  id: number;
  birthday?: string;
  deathday?: string;
  place?: string;
  department?: string;
  photo?: string;
  bio: Record<Lang, string>;
  other?: FakeOtherCredit[];
};

export type FakeAnime = {
  id: number;
  title: string;
  format: "TV" | "MOVIE" | "OVA";
  episodes: number | null;
  sequel?: number;
};

const GENRES: Record<"movie" | "tv", Record<number, Record<Lang, string>>> = {
  movie: {
    18: { en: "Drama", de: "Drama", it: "Dramma" },
    80: { en: "Crime", de: "Krimi", it: "Crime" },
    35: { en: "Comedy", de: "Komödie", it: "Commedia" },
    878: { en: "Science Fiction", de: "Science Fiction", it: "Fantascienza" },
    12: { en: "Adventure", de: "Abenteuer", it: "Avventura" },
    14: { en: "Fantasy", de: "Fantasy", it: "Fantasy" },
    16: { en: "Animation", de: "Animation", it: "Animazione" },
    27: { en: "Horror", de: "Horror", it: "Horror" },
    28: { en: "Action", de: "Action", it: "Azione" },
    36: { en: "History", de: "Historie", it: "Storia" },
    53: { en: "Thriller", de: "Thriller", it: "Thriller" },
    9648: { en: "Mystery", de: "Mystery", it: "Mistero" },
    10749: { en: "Romance", de: "Liebesfilm", it: "Romance" },
    10751: { en: "Family", de: "Familie", it: "Famiglia" },
  },
  tv: {
    16: { en: "Animation", de: "Animation", it: "Animazione" },
    35: { en: "Comedy", de: "Komödie", it: "Commedia" },
    10759: { en: "Action & Adventure", de: "Action & Adventure", it: "Action & Adventure" },
    18: { en: "Drama", de: "Drama", it: "Dramma" },
    37: { en: "Western", de: "Western", it: "Western" },
    80: { en: "Crime", de: "Krimi", it: "Crime" },
    9648: { en: "Mystery", de: "Mystery", it: "Mistero" },
    10765: { en: "Sci-Fi & Fantasy", de: "Sci-Fi & Fantasy", it: "Sci-Fi & Fantasy" },
  },
};

export const MOVIES: FakeMovie[] = [
  {
    id: 238,
    title: "The Godfather",
    original: "The Godfather",
    originalLanguage: "en",
    date: "1972-03-14",
    runtime: 175,
    genres: [18, 80],
    popularity: 120.5,
    imdb: "tt0068646",
    text: {
      en: { name: "The Godfather", overview: "A crime family and its heir.", tagline: "An offer you can't refuse." },
      de: { name: "Der Pate", overview: "Eine Mafiafamilie und ihr Erbe." },
      it: { name: "Il padrino", overview: "Una famiglia mafiosa e il suo erede." },
    },
    alternatives: [{ country: "US", title: "Mario Puzo's The Godfather" }],
    ratings: { US: "R", DE: "16", IT: "VM14" },
    posters: [
      { path: "/gf-en.jpg", lang: "en", w: 1000, h: 1500, votes: 9 },
      { path: "/gf-de.jpg", lang: "de", w: 1000, h: 1500, votes: 5 },
      { path: "/gf-null.jpg", lang: null, w: 1000, h: 1500, votes: 7 },
    ],
    backdrops: [{ path: "/gf-bd.jpg", lang: null, w: 1920, h: 1080, votes: 8 }],
    logos: [{ path: "/gf-logo.png", lang: "en", w: 800, h: 200, votes: 5 }],
    cast: [
      { id: 3084, name: "Marlon Brando", character: "Don Vito Corleone", photo: "/brando.jpg" },
      { id: 1158, name: "Al Pacino", character: "Michael Corleone" },
    ],
    directors: [{ id: 1776, name: "Francis Ford Coppola" }],
    writers: [
      { id: 3083, name: "Mario Puzo" },
      { id: 1776, name: "Francis Ford Coppola" },
    ],
    collection: {
      id: 230,
      name: "The Godfather Collection",
      also: [{ id: 242, title: "The Godfather Part III", date: "1990-12-25" }],
    },
  },
  {
    id: 603,
    title: "The Matrix",
    original: "The Matrix",
    originalLanguage: "en",
    date: "1999-03-31",
    runtime: 136,
    genres: [878],
    popularity: 90,
    imdb: "tt0133093",
    text: { en: { name: "The Matrix", overview: "A hacker learns the truth." }, de: { name: "Matrix" } },
    ratings: { US: "R", DE: "16" },
    posters: [{ path: "/mx.jpg", lang: "en", w: 1000, h: 1500 }],
    backdrops: [{ path: "/mx-bd.jpg", lang: null, w: 1920, h: 1080 }],
    cast: [{ id: 6384, name: "Keanu Reeves", character: "Neo" }],
  },
  {
    id: 77338,
    title: "The Intouchables",
    original: "Intouchables",
    originalLanguage: "fr",
    date: "2011-11-02",
    runtime: 113,
    genres: [18, 35],
    popularity: 60,
    imdb: "tt1675434",
    text: {
      en: { name: "The Intouchables", overview: "An unlikely friendship." },
      de: { name: "Ziemlich beste Freunde", overview: "Eine unwahrscheinliche Freundschaft." },
      fr: { name: "Intouchables" },
    },
    ratings: { US: "R", DE: "6", FR: "U" },
    posters: [{ path: "/int-de.jpg", lang: "de", w: 1000, h: 1500 }],
    backdrops: [{ path: "/int-bd.jpg", lang: null, w: 1920, h: 1080 }],
    cast: [],
  },
  {
    id: 1771,
    title: "The Intouchables Again",
    original: "The Intouchables Again",
    originalLanguage: "en",
    date: "2015-01-01",
    runtime: 90,
    genres: [35],
    popularity: 1,
    imdb: null,
    text: { en: { name: "The Intouchables Again" } },
    ratings: {},
    posters: [],
    backdrops: [],
    cast: [],
  },
  // Shares a director and an actor with The Godfather (person pages, "Mehr wie das"); no name like another title's.
  {
    id: 28,
    title: "Apocalypse Now",
    original: "Apocalypse Now",
    originalLanguage: "en",
    date: "1979-08-15",
    runtime: 147,
    genres: [18],
    popularity: 50,
    imdb: "tt0078788",
    text: { en: { name: "Apocalypse Now", overview: "A river journey into a war." } },
    ratings: { US: "R", DE: "16" },
    posters: [{ path: "/an.jpg", lang: null, w: 1000, h: 1500 }],
    backdrops: [],
    cast: [{ id: 3084, name: "Marlon Brando", character: "Colonel Walter E. Kurtz", photo: "/brando.jpg" }],
    directors: [{ id: 1776, name: "Francis Ford Coppola" }],
  },
];

export const PEOPLE: FakePerson[] = [
  {
    id: 3084,
    birthday: "1924-04-03",
    deathday: "2004-07-01",
    place: "Omaha, Nebraska, USA",
    department: "Acting",
    photo: "/brando.jpg",
    bio: { en: "An American actor from Omaha.", de: "Ein amerikanischer Schauspieler aus Omaha." },
    other: [
      {
        kind: "movie",
        id: 702,
        name: "A Streetcar Named Desire",
        date: "1951-09-18",
        character: "Stanley Kowalski",
        poster: "/streetcar.jpg",
        popularity: 30,
      },
      {
        kind: "tv",
        id: 9001,
        name: "Roots: The Next Generations",
        date: "1979-02-18",
        character: "George Lincoln Rockwell",
        episodes: 1,
        popularity: 5,
      },
    ],
  },
  {
    id: 1776,
    birthday: "1939-04-07",
    place: "Detroit, Michigan, USA",
    department: "Directing",
    bio: { en: "An American film director." },
    other: [{ kind: "movie", id: 592, name: "The Conversation", date: "1974-04-07", job: "Director", popularity: 20 }],
  },
];

const GRAND_VOYAGE_SEASONS = [61, 16, 14, 39, 13, 52, 33, 35, 73, 45, 26, 14, 101, 58, 62];

export const SHOWS: FakeShow[] = [
  {
    id: 30001,
    name: "Grand Voyage",
    original: "グランドボヤージュ",
    originalLanguage: "ja",
    date: "1999-10-20",
    genres: [16, 10759],
    popularity: 150,
    imdb: "tt9000001",
    tvdb: 900101,
    text: { en: { name: "Grand Voyage", overview: "Pirates look for a treasure." }, de: { name: "Grand Voyage" } },
    ratings: { US: "TV-14", DE: "12" },
    posters: [{ path: "/op.jpg", lang: "en", w: 680, h: 1000 }],
    backdrops: [],
    cast: [],
    seasons: { 0: 3, ...Object.fromEntries(GRAND_VOYAGE_SEASONS.map((n, i) => [i + 1, n])) },
    continuous: true,
    absoluteGroup: true,
  },
  {
    id: 90002,
    name: "HEX ACADEMY",
    original: "呪符学園",
    originalLanguage: "ja",
    date: "2020-10-03",
    genres: [16, 10759],
    popularity: 80,
    imdb: "tt9000002",
    tvdb: 900102,
    text: { en: { name: "HEX ACADEMY", overview: "Curses." } },
    alternatives: [{ country: "JP", title: "Hex Academy" }],
    ratings: { DE: "16" },
    posters: [],
    backdrops: [],
    cast: [],
    seasons: { 1: 24, 2: 23 },
  },
  {
    id: 1668,
    name: "Friends",
    original: "Friends",
    originalLanguage: "en",
    date: "1994-09-22",
    genres: [35],
    popularity: 100,
    imdb: "tt0108778",
    tvdb: 79168,
    text: {
      en: {
        name: "Friends",
        // Long enough for the three lines the title pages clamp an overview to (the TV's worst case).
        overview:
          "Six friends in their twenties share two apartments across the hall, a coffee shop with an orange sofa and every breakup, job and wedding in Manhattan, from the night one of them runs out on her own wedding to the day the last of them moves out.",
      },
      it: { name: "Friends", overview: "Sei amici a New York." },
    },
    ratings: { US: "TV-14", DE: "12", IT: "T" },
    posters: [{ path: "/fr.jpg", lang: null, w: 680, h: 1000 }],
    backdrops: [{ path: "/fr-bd.jpg", lang: null, w: 1920, h: 1080 }],
    cast: [{ id: 14405, name: "Courteney Cox", character: "Monica Geller" }],
    creators: [
      { id: 1218034, name: "David Crane" },
      { id: 1218035, name: "Marta Kauffman" },
    ],
    seasons: { 0: 2, 1: 4, 2: 12 },
    episodeNames: {
      en: { "1x1": "The Pilot", "1x2": "The One with the Sonogram at the End", "0x1": "The Stuff You've Never Seen" },
      it: { "1x1": "Il primo appuntamento" },
    },
  },
  {
    id: 70001,
    name: "Long Anime",
    original: "Long Anime",
    originalLanguage: "ja",
    date: "2010-01-01",
    genres: [16],
    popularity: 5,
    imdb: null,
    tvdb: null,
    text: { en: { name: "Long Anime" } },
    ratings: {},
    posters: [],
    backdrops: [],
    cast: [],
    seasons: { 1: 10, 2: 10, 3: 5 },
  },
  // Two shows with one name, told apart only by the year (title matching must not join them).
  ...[
    { id: 121, date: "1963-11-23", popularity: 20 },
    { id: 57243, date: "2005-03-26", popularity: 60 },
  ].map((x) => ({
    ...x,
    name: "Doctor Who",
    original: "Doctor Who",
    originalLanguage: "en" as Lang,
    genres: [10765],
    imdb: null,
    tvdb: null,
    text: { en: { name: "Doctor Who" } },
    ratings: {},
    posters: [],
    backdrops: [],
    cast: [],
    seasons: { 1: 3 },
  })),
];

/** AniList entries: Hex Academy's two TV seasons linked by SEQUEL; Grand Voyage is one long entry. */
export const ANIME: FakeAnime[] = [
  { id: 900201, title: "GRAND VOYAGE", format: "TV", episodes: null },
  { id: 900202, title: "Hex Academy", format: "TV", episodes: 24, sequel: 900203 },
  { id: 900203, title: "Hex Academy 0", format: "MOVIE", episodes: 1, sequel: 900204 },
  { id: 900204, title: "Hex Academy Season 2", format: "TV", episodes: 23 },
];

const norm = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const img = (i: Img, n: number) => ({
  aspect_ratio: i.w / i.h,
  file_path: i.path,
  width: i.w,
  height: i.h,
  iso_639_1: i.lang,
  vote_average: i.votes ?? 5,
  vote_count: 10 - n,
});

const translations = (text: Record<Lang, Text>, key: "title" | "name") =>
  Object.entries(text).map(([lang, t]) => ({
    iso_3166_1: lang === "en" ? "US" : lang.toUpperCase(),
    iso_639_1: lang,
    name: lang,
    english_name: lang,
    data: { [key]: t.name, overview: t.overview ?? "", tagline: t.tagline ?? "", homepage: "" },
  }));

const filterImages = (list: Img[], langs: string | null) => {
  if (!langs) return list;
  const allowed = langs.split(",").map((l) => (l === "null" ? null : l));
  return list.filter((i) => allowed.includes(i.lang));
};

const episodeId = (show: number, season: number, n: number) => show * 10_000 + season * 1000 + n;

export function createFakeTmdb(
  opts: { movies?: FakeMovie[]; shows?: FakeShow[]; anime?: FakeAnime[]; people?: FakePerson[] } = {},
) {
  const movies = opts.movies ?? MOVIES;
  const people = opts.people ?? PEOPLE;
  const shows = opts.shows ?? SHOWS;
  const anime = opts.anime ?? ANIME;
  const calls: string[] = [];
  let fail: { status: number; retryAfter?: number } | null = null;
  const changed = { movie: [] as number[], tv: [] as number[] };

  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const notFound = () => json({ success: false, status_code: 34, status_message: "Not found." }, 404);
  const text = (t: Record<Lang, Text>, lang: string | null) => t[(lang ?? "en").split("-")[0] ?? "en"] ?? t.en;

  /** Episodes of a season, numbered as TMDB does for the show. */
  function episodes(s: FakeShow, season: number, lang: string | null) {
    const count = s.seasons[season] ?? 0;
    let start = 1;
    if (s.continuous && season > 0) for (let k = 1; k < season; k++) start += s.seasons[k] ?? 0;
    const l = (lang ?? "en").split("-")[0] ?? "en";
    return Array.from({ length: count }, (_, i) => {
      const n = start + i;
      const name = s.episodeNames?.[l]?.[`${season}x${n}`];
      return {
        id: episodeId(s.id, season, n),
        season_number: season,
        episode_number: n,
        name: name ?? (l === "de" ? `Folge ${n}` : `Episode ${n}`),
        overview: name ? `${name}.` : "",
        air_date: s.date,
        runtime: 24,
        still_path: `/still-${s.id}-${season}-${n}.jpg`,
      };
    });
  }

  function movie(m: FakeMovie, q: URLSearchParams) {
    const append = new Set((q.get("append_to_response") ?? "").split(","));
    const t = text(m.text, q.get("language"));
    const il = q.get("include_image_language");
    return {
      id: m.id,
      title: t?.name ?? m.title,
      original_title: m.original,
      original_language: m.originalLanguage,
      overview: t?.overview ?? "",
      tagline: t?.tagline ?? "",
      release_date: m.date,
      runtime: m.runtime,
      genres: m.genres.map((id) => ({ id, name: GENRES.movie[id]?.en ?? "" })),
      popularity: m.popularity,
      poster_path: m.posters[0]?.path ?? null,
      backdrop_path: m.backdrops[0]?.path ?? null,
      imdb_id: m.imdb,
      belongs_to_collection: m.collection
        ? { id: m.collection.id, name: m.collection.name, poster_path: null, backdrop_path: null }
        : null,
      ...(append.has("translations") && { translations: { translations: translations(m.text, "title") } }),
      ...(append.has("alternative_titles") && {
        alternative_titles: {
          titles: (m.alternatives ?? []).map((a) => ({ iso_3166_1: a.country, title: a.title, type: "" })),
        },
      }),
      ...(append.has("images") && {
        images: {
          posters: filterImages(m.posters, il).map(img),
          backdrops: filterImages(m.backdrops, il).map(img),
          logos: filterImages(m.logos ?? [], il).map(img),
        },
      }),
      ...(append.has("credits") && {
        credits: {
          cast: m.cast.map((c, order) => ({
            id: c.id,
            name: c.name,
            character: c.character,
            order,
            profile_path: c.photo ?? null,
          })),
          crew: [
            ...(m.directors ?? []).map((d) => ({ ...d, job: "Director", department: "Directing" })),
            ...(m.writers ?? []).map((d) => ({ ...d, job: "Screenplay", department: "Writing" })),
            { id: 9999, name: "Somebody Else", job: "Producer", department: "Production" },
          ].map((c) => ({ ...c, profile_path: null })),
        },
      }),
      ...(append.has("external_ids") && {
        external_ids: { imdb_id: m.imdb, wikidata_id: null, facebook_id: null, instagram_id: null, twitter_id: null },
      }),
      ...(append.has("release_dates") && {
        release_dates: {
          results: Object.entries(releasesOf(m)).map(([country, list]) => ({
            iso_3166_1: country,
            release_dates: list.map(({ type, date }) => ({
              certification: m.ratings[country] ?? "",
              type,
              release_date: `${date}T00:00:00.000Z`,
              iso_639_1: "",
              note: "",
            })),
          })),
        },
      }),
      ...detailFields(m, q, [...movies, ...DETAILED_MOVIES]),
    };
  }

  function show(s: FakeShow, q: URLSearchParams) {
    const append = new Set((q.get("append_to_response") ?? "").split(","));
    const t = text(s.text, q.get("language"));
    const il = q.get("include_image_language");
    const regular = Object.keys(s.seasons)
      .map(Number)
      .filter((n) => n > 0);
    return {
      id: s.id,
      name: t?.name ?? s.name,
      original_name: s.original,
      original_language: s.originalLanguage,
      overview: t?.overview ?? "",
      tagline: t?.tagline ?? "",
      first_air_date: s.date,
      created_by: (s.creators ?? []).map((c) => ({ ...c, credit_id: `c${c.id}`, gender: 0, profile_path: null })),
      genres: s.genres.map((id) => ({ id, name: GENRES.tv[id]?.en ?? "" })),
      popularity: s.popularity,
      poster_path: s.posters[0]?.path ?? null,
      backdrop_path: s.backdrops[0]?.path ?? null,
      number_of_seasons: regular.length,
      number_of_episodes: regular.reduce((a, n) => a + (s.seasons[n] ?? 0), 0),
      seasons: Object.entries(s.seasons).map(([n, count]) => ({
        id: s.id * 100 + Number(n),
        season_number: Number(n),
        episode_count: count,
        air_date: s.date,
        name: Number(n) === 0 ? "Specials" : `Season ${n}`,
        overview: "",
        poster_path: `/season-${s.id}-${n}.jpg`,
      })),
      ...(append.has("translations") && { translations: { translations: translations(s.text, "name") } }),
      ...(append.has("alternative_titles") && {
        alternative_titles: {
          results: (s.alternatives ?? []).map((a) => ({ iso_3166_1: a.country, title: a.title, type: "" })),
        },
      }),
      ...(append.has("images") && {
        images: { posters: filterImages(s.posters, il).map(img), backdrops: filterImages(s.backdrops, il).map(img) },
      }),
      ...(append.has("credits") && {
        credits: {
          cast: s.cast.map((c, order) => ({
            id: c.id,
            name: c.name,
            character: c.character,
            order,
            profile_path: c.photo ?? null,
          })),
          crew: [],
        },
      }),
      ...(append.has("aggregate_credits") && {
        aggregate_credits: {
          cast: s.cast.map((c, order) => ({
            id: c.id,
            name: c.name,
            order,
            profile_path: c.photo ?? null,
            roles: [{ character: c.character, episode_count: 1 }],
          })),
        },
      }),
      ...(append.has("external_ids") && { external_ids: { imdb_id: s.imdb, tvdb_id: s.tvdb } }),
      ...(append.has("content_ratings") && {
        content_ratings: {
          results: Object.entries(s.ratings).map(([country, rating]) => ({
            iso_3166_1: country,
            rating,
            descriptors: [],
          })),
        },
      }),
      ...(append.has("episode_groups") && {
        episode_groups: {
          results: s.absoluteGroup
            ? [
                {
                  id: `abs-${s.id}`,
                  name: "Absolute (No Specials)",
                  type: 2,
                  group_count: 1,
                  episode_count: regular.reduce((a, n) => a + (s.seasons[n] ?? 0), 0),
                  description: "",
                },
              ]
            : [],
        },
      }),
      ...detailFields(s, q, [...shows, ...DETAILED_SHOWS]),
    };
  }

  function search(kind: "movie" | "tv", q: URLSearchParams) {
    const query = norm(q.get("query") ?? "");
    const year = Number(q.get(kind === "movie" ? "year" : "first_air_date_year")) || null;
    const list = kind === "movie" ? movies : shows;
    const results = list
      .filter((x) => {
        const names = [
          x.original,
          "title" in x ? x.title : x.name,
          ...Object.values(x.text).map((t) => t.name),
          ...(x.alternatives ?? []).map((a) => a.title),
        ];
        // Like TMDB: every word of the query in the name, in any order (`grand voyage strong world` finds "Film: …").
        const words = query.split(" ").filter(Boolean);
        const has = (n: string) => {
          const w = ` ${norm(n)} `;
          return norm(n).includes(query) || words.every((q) => w.includes(` ${q}`));
        };
        return names.some(has) && (!year || x.date.startsWith(String(year)));
      })
      .map((x) => hitOf(x, q));
    // TMDB answers 20 results a page; the matcher reads the first page only.
    return {
      page: 1,
      results: results.slice(0, 20),
      total_pages: Math.ceil(results.length / 20),
      total_results: results.length,
    };
  }

  /** A person's details and combined credits: their credits in this fake's titles plus PEOPLE's `other`. */
  function person(id: number, q: URLSearchParams) {
    const append = new Set((q.get("append_to_response") ?? "").split(","));
    const p = people.find((x) => x.id === id);
    const cast: Record<string, unknown>[] = [];
    const crew: Record<string, unknown>[] = [];
    let name: string | undefined;
    const base = (x: FakeMovie | FakeShow) =>
      "title" in x
        ? { media_type: "movie", id: x.id, title: x.title, original_title: x.original, release_date: x.date }
        : { media_type: "tv", id: x.id, name: x.name, original_name: x.original, first_air_date: x.date };
    for (const x of [...movies, ...shows, ...DETAILED_MOVIES, ...DETAILED_SHOWS]) {
      const more = {
        poster_path: x.posters[0]?.path ?? null,
        popularity: x.popularity,
        adult: false,
        ...("seasons" in x && { episode_count: 3 }),
      };
      for (const c of x.cast.filter((y) => y.id === id)) {
        name = c.name;
        cast.push({ ...base(x), ...more, character: c.character });
      }
      const jobs: [string, { id: number; name: string }[] | undefined][] =
        "title" in x
          ? [
              ["Director", x.directors],
              ["Screenplay", x.writers],
            ]
          : [["Creator", x.creators]];
      for (const [job, list] of jobs)
        for (const c of (list ?? []).filter((y) => y.id === id)) {
          name = c.name;
          crew.push({ ...base(x), ...more, job });
        }
    }
    for (const o of p?.other ?? []) {
      const b =
        o.kind === "movie"
          ? { media_type: "movie", id: o.id, title: o.name, original_title: o.name, release_date: o.date }
          : { media_type: "tv", id: o.id, name: o.name, original_name: o.name, first_air_date: o.date };
      const more = { ...b, poster_path: o.poster ?? null, popularity: o.popularity ?? 1, adult: false };
      if (o.character !== undefined) cast.push({ ...more, character: o.character, episode_count: o.episodes });
      if (o.job) crew.push({ ...more, job: o.job });
    }
    if (!name) return null;
    return {
      id,
      name,
      biography: p?.bio.en ?? "",
      birthday: p?.birthday ?? null,
      deathday: p?.deathday ?? null,
      place_of_birth: p?.place ?? null,
      known_for_department: p?.department ?? "Acting",
      profile_path: p?.photo ?? null,
      gender: 0,
      ...(append.has("combined_credits") && { combined_credits: { cast, crew } }),
      ...(append.has("translations") && {
        translations: {
          translations: Object.entries(p?.bio ?? {}).map(([l, biography]) => ({
            iso_639_1: l,
            iso_3166_1: l === "en" ? "US" : l.toUpperCase(),
            name: l,
            english_name: l,
            data: { biography },
          })),
        },
      }),
    };
  }

  function anilist(body: { variables?: { id?: number; search?: string } }) {
    const v = body.variables ?? {};
    const hit = v.id
      ? anime.find((a) => a.id === v.id)
      : (anime.find((a) => norm(a.title) === norm(v.search ?? "")) ??
        anime.find((a) => norm(a.title).includes(norm(v.search ?? ""))));
    if (!hit) return json({ data: { Media: null }, errors: [{ message: "Not Found.", status: 404 }] }, 404);
    const sequel = hit.sequel ? anime.find((a) => a.id === hit.sequel) : undefined;
    return json({
      data: {
        Media: {
          id: hit.id,
          format: hit.format,
          episodes: hit.episodes,
          title: { romaji: hit.title, english: hit.title },
          relations: {
            edges: sequel
              ? [{ relationType: "SEQUEL", node: { id: sequel.id, format: sequel.format, episodes: sequel.episodes } }]
              : [],
          },
        },
      },
    });
  }

  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    calls.push(`${req.method} ${p}${url.search}`);
    if (p === "/anilist" && req.method === "POST")
      return anilist((await req.json()) as { variables?: { id?: number; search?: string } });
    if (p.startsWith("/t/p/")) {
      const [, , , size, file] = p.split("/");
      return new Response(`fake-image ${size} ${file}`, { headers: { "content-type": "image/jpeg" } });
    }
    if (req.headers.get("authorization") !== `Bearer ${FAKE_TMDB_TOKEN}`)
      return json({ success: false, status_code: 7, status_message: "Invalid API key." }, 401);
    if (fail) {
      const f = fail;
      fail = null;
      return new Response(JSON.stringify({ status_code: 25 }), {
        status: f.status,
        headers: f.retryAfter !== undefined ? { "retry-after": String(f.retryAfter) } : {},
      });
    }
    const q = url.searchParams;
    let m: RegExpMatchArray | null;
    if (p === "/3/movie/changes" || p === "/3/tv/changes") {
      const ids = p.includes("movie") ? changed.movie : changed.tv;
      return json({
        results: ids.map((id) => ({ id, adult: false })),
        page: 1,
        total_pages: 1,
        total_results: ids.length,
      });
    }
    m = p.match(/^\/3\/genre\/(movie|tv)\/list$/);
    if (m) {
      const l = (q.get("language") ?? "en").split("-")[0] ?? "en";
      return json({
        genres: Object.entries(GENRES[m[1] as "movie" | "tv"]).map(([id, n]) => ({
          id: Number(id),
          name: n[l] ?? n.en,
        })),
      });
    }
    // Every title, by popularity (the fake knows no charts).
    m = p.match(/^\/3\/trending\/(movie|tv)\/week$/);
    if (m) {
      const language = q.get("language");
      return json(search(m[1] as "movie" | "tv", new URLSearchParams(language ? { language } : {})));
    }
    m = p.match(/^\/3\/discover\/(movie|tv)$/);
    if (m) return json(discoverList(m[1] === "movie" ? movies : shows, q));
    if (p === "/3/search/keyword") return json(keywordList([...movies, ...shows], q.get("query") ?? ""));
    m = p.match(/^\/3\/search\/(movie|tv)$/);
    if (m) return json(search(m[1] as "movie" | "tv", q));
    m = p.match(/^\/3\/find\/([^/]+)$/);
    if (m) {
      const id = decodeURIComponent(m[1] ?? "");
      const src = q.get("external_source");
      const mv = src === "imdb_id" ? movies.filter((x) => x.imdb === id) : [];
      const tv = shows.filter((x) => (src === "imdb_id" ? x.imdb === id : String(x.tvdb) === id));
      return json({
        movie_results: mv.map((x) => ({ id: x.id, title: x.title, original_title: x.original, release_date: x.date })),
        tv_results: tv.map((x) => ({ id: x.id, name: x.name, original_name: x.original, first_air_date: x.date })),
        person_results: [],
        tv_episode_results: [],
        tv_season_results: [],
      });
    }
    m = p.match(/^\/3\/collection\/(\d+)$/);
    if (m) {
      const own = movies.filter((y) => y.collection?.id === Number(m?.[1]));
      const c = own[0]?.collection;
      return c
        ? json({
            id: c.id,
            name: c.name,
            parts: [
              ...own.map((y) => ({ id: y.id, title: y.title, release_date: y.date })),
              ...(c.also ?? []).map((a) => ({ id: a.id, title: a.title, release_date: a.date })),
            ],
          })
        : notFound();
    }
    m = p.match(/^\/3\/movie\/(\d+)$/);
    if (m) {
      const x = [...movies, ...DETAILED_MOVIES].find((y) => y.id === Number(m?.[1]));
      return x ? json(movie(x, q)) : notFound();
    }
    m = p.match(/^\/3\/person\/(\d+)$/);
    if (m) {
      const x = person(Number(m[1]), q);
      return x ? json(x) : notFound();
    }
    m = p.match(/^\/3\/tv\/episode_group\/abs-(\d+)$/);
    if (m) {
      const s = shows.find((y) => y.id === Number(m?.[1]));
      if (!s?.absoluteGroup) return notFound();
      const eps = Object.keys(s.seasons)
        .map(Number)
        .filter((n) => n > 0)
        .sort((a, b) => a - b)
        .flatMap((n) => episodes(s, n, null));
      return json({
        id: `abs-${s.id}`,
        name: "Absolute (No Specials)",
        type: 2,
        groups: [
          { id: `g-${s.id}`, name: s.name, order: 1, locked: true, episodes: eps.map((e, order) => ({ ...e, order })) },
        ],
      });
    }
    m = p.match(/^\/3\/tv\/(\d+)\/season\/(\d+)$/);
    if (m) {
      const s = [...shows, ...DETAILED_SHOWS].find((y) => y.id === Number(m?.[1]));
      const n = Number(m[2]);
      if (!s || s.seasons[n] === undefined) return notFound();
      return json({
        _id: `s${s.id}-${n}`,
        id: s.id * 100 + n,
        season_number: n,
        name: n === 0 ? "Specials" : `Season ${n}`,
        overview: "",
        air_date: s.date,
        poster_path: `/season-${s.id}-${n}.jpg`,
        episodes: episodes(s, n, q.get("language")),
      });
    }
    m = p.match(/^\/3\/tv\/(\d+)$/);
    if (m) {
      const x = [...shows, ...DETAILED_SHOWS].find((y) => y.id === Number(m?.[1]));
      return x ? json(show(x, q)) : notFound();
    }
    return notFound();
  }

  return {
    calls,
    handle,
    fetch: (input: string | URL | Request, init?: RequestInit) =>
      handle(input instanceof Request ? input : new Request(String(input), init)),
    failNext(status: number, retryAfter?: number) {
      fail = { status, retryAfter };
    },
    /** What /3/{kind}/changes answers next. */
    change(kind: "movie" | "tv", ids: number[]) {
      changed[kind] = ids;
    },
    episodeId,
  };
}

export type FakeTmdb = ReturnType<typeof createFakeTmdb>;
