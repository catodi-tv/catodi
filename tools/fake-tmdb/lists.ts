// TMDB's lists as Discover asks them: /3/discover/{movie|tv} with the filters Catodi sends, and /3/search/keyword.
// `inventedTitles` are 40 films and series that exist nowhere, dated around a day, for screenshots and tests of these
// screens: every row has some, with long names, untranslated Japanese ones, missing posters and missing votes.
import type { FakeMovie, FakeShow } from "./index.ts";

/** What the lists read beyond a title's own fields. */
export type FakeDetails = {
  /** Release dates per country by TMDB type: 1 premiere, 2 limited, 3 cinema, 4 digital, 5 disc, 6 TV. */
  releases?: Record<string, { type: number; date: string }[]>;
  keywords?: { id: number; name: string }[];
  score?: { average: number; votes: number };
  /** Series: the days between which episodes air; absent: the first air date only. */
  airs?: [from: string, to: string];
};

/** A film's releases per country; without `details.releases` it opened in cinemas on its date where it has a rating. */
export const releasesOf = (m: FakeMovie): Record<string, { type: number; date: string }[]> =>
  m.details?.releases ?? Object.fromEntries(Object.keys(m.ratings).map((c) => [c, [{ type: 3, date: m.date }]]));

const PAGE = 20;
const numbers = (s: string | null) => (s ? s.split(/[,|]/).map(Number) : []);

/** One entry of a list. TMDB answers the original name when it has none in the language asked for. */
export function hitOf(x: FakeMovie | FakeShow, q: URLSearchParams, date = x.date) {
  const t = x.text[(q.get("language") ?? "en").split("-")[0] ?? "en"];
  const both = {
    id: x.id,
    original_language: x.originalLanguage,
    overview: t?.overview ?? "",
    genre_ids: x.genres,
    poster_path: x.posters[0]?.path ?? null,
    popularity: x.popularity,
    vote_average: x.details?.score?.average ?? 0,
    vote_count: x.details?.score?.votes ?? 0,
    adult: false,
  };
  const name = t?.name ?? x.original;
  return "title" in x
    ? { ...both, title: name, original_title: x.original, release_date: date }
    : { ...both, name, original_name: x.original, first_air_date: date };
}

/** /3/discover: TMDB's filters as its reference names them (developer.themoviedb.org/reference/discover-movie). */
export function discoverList(titles: (FakeMovie | FakeShow)[], q: URLSearchParams) {
  const within = (day: string, name: string) =>
    day >= (q.get(`${name}.gte`) ?? "") && day <= (q.get(`${name}.lte`) ?? "9999");
  const types = numbers(q.get("with_release_type"));
  const region = q.get("region");
  const all = titles.flatMap((x): { x: FakeMovie | FakeShow; date: string }[] => {
    const score = x.details?.score ?? { average: 0, votes: 0 };
    const tags = (x.details?.keywords ?? []).map((k) => k.id);
    const without = numbers(q.get("without_genres"));
    const language = q.get("with_original_language");
    if (
      !numbers(q.get("with_genres")).every((g) => x.genres.includes(g)) ||
      without.some((g) => x.genres.includes(g)) ||
      !numbers(q.get("with_keywords")).every((k) => tags.includes(k)) ||
      (language && language !== x.originalLanguage) ||
      score.average < Number(q.get("vote_average.gte") ?? 0) ||
      score.votes < Number(q.get("vote_count.gte") ?? 0)
    )
      return [];
    if (!("title" in x)) {
      const [from, to] = x.details?.airs ?? [x.date, x.date];
      const airs = to >= (q.get("air_date.gte") ?? "") && from <= (q.get("air_date.lte") ?? "9999");
      return airs && within(x.date, "first_air_date") ? [{ x, date: x.date }] : [];
    }
    if (!within(x.date, "primary_release_date")) return [];
    if (!types.length) return [{ x, date: x.date }];
    // With a region: any release of these types there in the span; the date answered is that country's first of them.
    const days = Object.entries(releasesOf(x))
      .filter(([c]) => !region || c === region)
      .flatMap(([, r]) => r.filter((d) => types.includes(d.type)).map((d) => d.date))
      .sort();
    return days.some((d) => within(d, "release_date")) ? [{ x, date: days[0] as string }] : [];
  });
  const [by = "popularity", dir] = (q.get("sort_by") ?? "popularity.desc").split(".");
  const value = (e: (typeof all)[number]): number =>
    by === "vote_average"
      ? (e.x.details?.score?.average ?? 0)
      : by === "popularity"
        ? e.x.popularity
        : Date.parse(by === "release_date" ? e.date : e.x.date);
  const sorted = all.toSorted((a, b) => (dir === "asc" ? value(a) - value(b) : value(b) - value(a)));
  const page = Number(q.get("page") ?? 1);
  return {
    page,
    results: sorted.slice((page - 1) * PAGE, page * PAGE).map((e) => hitOf(e.x, q, e.date)),
    total_pages: Math.ceil(sorted.length / PAGE),
    total_results: sorted.length,
  };
}

/** /3/search/keyword over the titles' keywords. */
export function keywordList(titles: (FakeMovie | FakeShow)[], query: string) {
  const all = new Map(titles.flatMap((x) => x.details?.keywords ?? []).map((k) => [k.id, k.name]));
  const results = [...all]
    .filter(([, name]) => name.includes(query.toLowerCase()))
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.length - b.name.length);
  return { page: 1, results, total_pages: 1, total_results: results.length };
}

const TAGS = {
  heist: { id: 10051, name: "heist" },
  time: { id: 4379, name: "time travel" },
  sea: { id: 270, name: "ocean" },
  lighthouse: { id: 10617, name: "lighthouse" },
  small: { id: 1525, name: "small town" },
};

/** [English name, German name or null, genres, votes' average and count, popularity] */
type Basics = [en: string, de: string | null, genres: number[], average: number, votes: number, popularity: number];

export function inventedTitles(today: string): { movies: FakeMovie[]; shows: FakeShow[] } {
  const day = (n: number) => new Date(Date.parse(today) + n * 24 * 3600_000).toISOString().slice(0, 10);
  const long = "The Remarkably Patient Cartographer and the Island That Moved a Little Further Away Each Night";
  const overview = (name: string) => `${name}: an invented title for Catodi's own screenshots and tests.`;
  const tags = Object.values(TAGS);
  const base = (id: number, [en, de, genres, , votes, popularity]: Basics, original = en, poster = true) => ({
    id,
    original,
    originalLanguage: original === en ? "en" : "ja",
    genres,
    popularity,
    imdb: votes >= 100 ? `tt${id}` : null,
    text: {
      en: { name: en, overview: overview(en) },
      ...(de && { de: { name: de, overview: `${de}: ein erfundener Titel für Catodis eigene Bilder und Tests.` } }),
    },
    ratings: { US: "PG-13", DE: "12" },
    posters: poster ? [{ path: `/poster-${id}.jpg`, lang: null, w: 1000, h: 1500 }] : [],
    backdrops: poster ? [{ path: `/backdrop-${id}.jpg`, lang: null, w: 1920, h: 1080 }] : [],
    cast: [],
  });
  /** `cinema` and `home`: days from today, home null: no date known. In the US everything comes a week earlier. */
  const film = (id: number, b: Basics, cinema: number, home: number | null, poster = true): FakeMovie => {
    const releases = (shift: number) => [
      { type: 3, date: day(cinema + shift) },
      ...(home === null ? [] : [{ type: 4, date: day(home + shift) }]),
    ];
    return {
      ...base(id, b, b[0], poster),
      title: b[0],
      date: day(cinema - 7),
      runtime: 95 + (id % 50),
      details: {
        releases: { US: releases(-7), DE: releases(0) },
        keywords: [tags[id % tags.length] as (typeof tags)[number]],
        ...(b[4] && { score: { average: b[3], votes: b[4] } }),
      },
    };
  };
  const show = (id: number, b: Basics, first: number, original?: string, poster = true): FakeShow => ({
    ...base(id, b, original, poster),
    name: b[0],
    date: day(first),
    tvdb: null,
    seasons: { 1: 12 },
    details: {
      airs: [day(first), day(Math.max(first, 0) + 60)],
      keywords: [tags[id % tags.length] as (typeof tags)[number]],
      ...(b[4] && { score: { average: b[3], votes: b[4] } }),
    },
  });
  return {
    movies: [
      // Out at home.
      film(9700001, ["Paper Lanterns", "Papierlaternen", [18, 35], 7.4, 812, 96], -110, -12),
      film(9700002, ["Iron Orchard", "Der eiserne Obstgarten", [18, 80], 8.2, 2210, 91], -95, -20),
      film(9700003, [long, null, [12, 14], 6.9, 540, 88], -120, -31),
      film(9700004, ["Salt", "Salz", [53], 5.8, 330, 72], -88, -5),
      film(9700005, ["The Quiet Harbour", "Der stille Hafen", [18, 9648], 8.6, 4120, 85], -130, -40),
      film(9700006, ["Nine Clocks", "Neun Uhren", [878, 53], 7.1, 95, 66], -70, -3, false),
      film(9700007, ["Grandmother Drives North", "Oma fährt nach Norden", [35, 10751], 7.9, 640, 61], -100, -26),
      film(9700008, ["A Fox in the Attic", "Ein Fuchs auf dem Dachboden", [16, 10751], 7.6, 1210, 58], -98, -17),
      // In cinemas.
      film(9700011, ["Winter Signal", "Wintersignal", [878, 12], 7.8, 1530, 99], -6, 74),
      film(9700012, ["The Last Ferry to Morrow", "Die letzte Fähre nach Morrow", [53, 9648], 7.2, 410, 83], -13, null),
      film(9700013, ["Cloudbreakers", "Wolkenbrecher", [28, 12], 6.4, 980, 80], -20, 40),
      film(9700014, ["Two Left Shoes", "Zwei linke Schuhe", [35, 10749], 6.6, 12, 47], -9, null, false),
      film(9700015, ["The Beekeeper's Arithmetic", "Die Arithmetik der Imkerin", [18], 8.1, 260, 44], -27, 60),
      film(9700016, ["Midnight at the Observatory", "Mitternacht im Observatorium", [27], 6.1, 150, 41], -34, 33),
      // To come.
      film(9700021, ["Harbour of Glass", "Hafen aus Glas", [18, 14], 0, 0, 78], 12, null),
      film(9700022, ["Iron Orchard: The Second Harvest", "Der eiserne Obstgarten 2", [18, 80], 0, 0, 90], 49, null),
      film(9700023, ["Seven Thousand Kilometres of Rain", null, [12], 0, 0, 52], 26, null, false),
      film(9700024, ["Moth", "Motte", [27, 53], 7.0, 4, 39], 5, null),
      film(9700025, ["The Understudy's Revenge", "Die Rache der Zweitbesetzung", [35], 0, 0, 36], 80, null),
      film(9700026, ["Granite", "Granit", [28], 0, 0, 33], 140, null),
      // Older, for the filters by year and score.
      film(9700031, ["The Copper Year", "Das Kupferjahr", [18, 36], 8.4, 5210, 30], -3200, -3000),
      film(9700032, ["Night Train, Slow Train", "Nachtzug, Bummelzug", [35], 6.8, 720, 22], -8100, -7900),
      film(9700033, ["Postcards from the Moon", "Postkarten vom Mond", [878], 7.7, 1890, 25], -11200, -9000),
      film(9700034, ["The Lamplighter", "Der Laternenanzünder", [18], 8.0, 2400, 18], -16000, -9000),
    ],
    shows: [
      show(9700051, ["Hollow Bay", "Hollow Bay", [18, 9648], 8.7, 1420, 95], -40),
      show(9700052, ["The Night Archivists", "Die Nachtarchivare", [10765, 18], 8.4, 890, 87], -400),
      show(9700053, ["Kitchen Republic", "Republik Küche", [35], 7.9, 430, 60], -25),
      show(
        9700054,
        ["Every Stop to the End of the Line and Back Again Before Breakfast", null, [35, 18], 7.5, 210, 55],
        -61,
      ),
      show(9700055, ["Tidewater County", "Tidewater County", [80, 18], 7.1, 380, 71], -900),
      show(9700056, ["Slow Thunder", "Langsamer Donner", [37], 9.8, 6, 20], -10, undefined, false),
      show(9700057, ["Orbit Nine", "Orbit Neun", [10765], 6.9, 160, 49], -33, undefined, false),
      show(9700058, ["The Glassmakers", "Die Glasbläser", [18], 0, 0, 42], 21),
      show(9700061, ["Tea House of the Seventh Wind", null, [16, 10765], 8.8, 610, 93], -75, "七番目の風の茶屋"),
      show(9700062, ["Clockwork Shrine", "Der Uhrwerkschrein", [16, 10759], 8.5, 240, 76], -80, "からくり神社"),
      show(
        9700063,
        ["My Neighbour Is a Retired Dragon", null, [16, 35], 8.1, 88, 64],
        -70,
        "お隣さんは引退したドラゴン",
      ),
      show(9700064, ["Rail Alchemist", "Rail Alchemist", [16, 10759], 7.7, 1900, 82], -1500, "鉄道の錬金術師"),
      show(9700065, ["Summer of Paper Boats", null, [16, 18], 7.4, 45, 38], -66, "紙の舟の夏", false),
      show(9700066, ["Goalkeeper Zero", "Torwart Null", [16, 35], 9.9, 3, 12], -64, "ゴールキーパー・ゼロ"),
      show(9700067, ["The Lamplight Exam", null, [16, 14], 0, 0, 35], 14, "提灯試験"),
      show(9700068, ["Moonlit Delivery Club", "Mondschein-Lieferclub", [16, 35], 6.8, 130, 31], -72, "月夜の配達部"),
    ],
  };
}

/** IMDb's ratings file (title.ratings.tsv) for these titles: their TMDB average, from ten times the voters. */
export const ratingsFile = (t: { movies: FakeMovie[]; shows: FakeShow[] }) =>
  [
    "tconst\taverageRating\tnumVotes",
    ...[...t.movies, ...t.shows].flatMap(({ imdb, details }) =>
      imdb && details?.score ? [`${imdb}\t${details.score.average.toFixed(1)}\t${details.score.votes * 10}`] : [],
    ),
  ].join("\n");
