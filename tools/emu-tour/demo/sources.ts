// The demo library for store and website screenshots: famous films that are public domain in the US and in
// Switzerland/EU, period posters from Wikimedia Commons and Musopen's public-domain recordings, plus Blender's open
// movies under Creative Commons Attribution (modern pictures, clear everywhere). Every file comes from here: fetch.ts
// downloads it into .local/demo-library and writes CREDITS.md from the same data. Media never goes into git.
//
// The PD rule we apply (stricter than CH, which counts only the director, URG Art. 30 Abs. 3): published before 1931
// (US: the term of a 1930 work ended on 1 Jan 2026) and every principal director, screenwriter and composer of music
// written for the film died before 1956 (EU Term Directive Art. 2(2): 70 years after the last of them).
// PD files keep no audio track: nothing from a modern score reaches them. CC films stay whole, soundtrack included,
// and every place that shows them carries their `cc.credit` line.

export type Author = { role: "director" | "screenwriter" | "composer" | "story"; name: string; died?: number };
/** Where a file comes from: its public page, the file itself (a `.zip` holds one file) and the licence stated there. */
export type Source = { page: string; url: string; licence: string };
export type Poster = { file: string; url: string; licence: string; author: string };
export type Film = {
  slug: string;
  /** The folder and file name (the scanner reads title and year from it). */
  name: string;
  year: number;
  tmdb: number;
  authors: Author[];
  source: Source;
  /** Creative Commons Attribution: the licence, its deed and the attribution line the licensor asks for. */
  cc?: { licence: string; deed: string; credit: string };
  /** An excerpt: start in the source and length, in seconds. Without it the whole film. */
  start?: number;
  seconds?: number;
  /** The backdrop: a frame of the file, seconds from its start. */
  backdropAt: number;
  /** A Commons file page, or null: the poster is a frame of the file (`posterAt`). */
  poster: Poster | null;
  posterAt?: number;
  /** An ffmpeg crop (`w:h:x:y`) for the frames when the source has black borders. */
  crop?: string;
  /** A 2160p version beside the 1080p file (`<name> - 2160p.mp4`), for codec and version tests. */
  uhd?: string;
  note?: string;
};
/** A series, laid out as the scanner reads shows: `<Name> (<year>)/Season 01/<Name> (<year>) - S01E01 - <title>`. */
export type Series = Omit<Film, "source" | "cc" | "start" | "seconds" | "uhd" | "posterAt"> & {
  page: string;
  licence: string;
  episodes: { url: string; title: string }[];
};

const commons = (file: string) => `https://commons.wikimedia.org/wiki/${encodeURIComponent(file.replaceAll(" ", "_"))}`;
export const commonsPage = commons;
const iaFile = (item: string, file: string) =>
  `https://archive.org/download/${item}/${file.split("/").map(encodeURIComponent).join("/")}`;
/** An Internet Archive item's file. */
const ia = (item: string, file: string, licence: string): Source => ({
  page: `https://archive.org/details/${item}`,
  url: iaFile(item, file),
  licence,
});
const peertube = (uuid: string) => `https://video.blender.org/w/${uuid}`;
const BY3 = { licence: "CC BY 3.0", deed: "https://creativecommons.org/licenses/by/3.0/" };
const BY4 = { licence: "CC BY 4.0", deed: "https://creativecommons.org/licenses/by/4.0/" };

export const FILMS: Film[] = [
  {
    slug: "arrival",
    name: "The Arrival of a Train at La Ciotat",
    year: 1896,
    tmdb: 160,
    authors: [
      { role: "director", name: "Louis Lumière", died: 1948 },
      { role: "director", name: "Auguste Lumière", died: 1954 },
    ],
    source: ia(
      "11-arrival-of-a-train-at-la-ciotat",
      "11 Arrival of a train at La Ciotat.mp4",
      "none stated (1896 work)",
    ),
    start: 9,
    seconds: 43,
    backdropAt: 22,
    poster: {
      file: "File:Cinématographe Lumière (1896) poster, by Henri Brispot.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/7/74/Cin%C3%A9matographe_Lumi%C3%A8re_%281896%29_poster%2C_by_Henri_Brispot.jpg",
      licence: "PD-old-70 (Henri Brispot, d. 1928; published 1896)",
      author: "Henri Brispot",
    },
    note: "The whole film (50 s) after the archive's modern title card. The poster advertises the 1896 Cinématographe programme, not this film alone.",
  },
  {
    slug: "moon",
    name: "A Trip to the Moon",
    year: 1902,
    tmdb: 775,
    authors: [{ role: "director", name: "Georges Méliès", died: 1938 }],
    source: ia(
      "le-voyage-dans-la-lune-1902-georges-melies",
      "Le Voyage Dans La Lune - (1902) - Georges Méliès.ia.mp4",
      "Public Domain Mark 1.0",
    ),
    start: 450,
    seconds: 180,
    backdropAt: 108,
    poster: {
      file: "File:Voyage dans la Lune affiche.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/8/83/Voyage_dans_la_Lune_affiche.jpg",
      licence: "PD-old-70-1923 (Georges Méliès, d. 1938; published 1902)",
      author: "Georges Méliès (Star Film)",
    },
  },
  {
    slug: "train",
    name: "The Great Train Robbery",
    year: 1903,
    tmdb: 5698,
    authors: [{ role: "director", name: "Edwin S. Porter", died: 1941 }],
    source: ia("TheGreatTrainRobbery1903_201307", "The Great Train Robbery (1903).mp4", "Public Domain Mark 1.0"),
    start: 90,
    seconds: 180,
    backdropAt: 13,
    poster: {
      file: "File:Great Train Robbery Poster.jpeg",
      url: "https://upload.wikimedia.org/wikipedia/commons/6/62/Great_Train_Robbery_Poster.jpeg",
      licence: "PD-old-auto-expired (anonymous, 1903)",
      author: "unknown (Edison Manufacturing Co.)",
    },
  },
  {
    slug: "fantasmagorie",
    name: "Fantasmagorie",
    year: 1908,
    tmdb: 85221,
    authors: [{ role: "director", name: "Émile Cohl", died: 1938 }],
    source: ia("fantasmagorie_1908", "Fantasmagorie_(1908).mp4", "Public Domain Mark 1.0"),
    backdropAt: 40,
    poster: null,
    posterAt: 40,
    note: "The whole film (under 2 min), video only. No poster survives: the poster is a frame of the film.",
  },
  {
    slug: "frankenstein",
    name: "Frankenstein",
    year: 1910,
    tmdb: 2929,
    authors: [{ role: "director", name: "J. Searle Dawley", died: 1949 }],
    source: ia("Frankenstein_1910", "Frankenstein_1910_Silent_Movie.mp4", "Public Domain Mark 1.0"),
    start: 200,
    seconds: 180,
    backdropAt: 28,
    poster: {
      file: "File:Frankenstein (1910) poster.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/8/88/Frankenstein_%281910%29_poster.jpg",
      licence: "PD-old-auto-1923 (Edison Kinetogram, published 1910)",
      author: "Edison Manufacturing Co.",
    },
  },
  {
    slug: "nemo",
    name: "Little Nemo",
    year: 1911,
    tmdb: 100247,
    authors: [
      { role: "director", name: "Winsor McCay", died: 1934 },
      { role: "director", name: "J. Stuart Blackton", died: 1941 },
    ],
    source: ia("LittleNemo_548", "LittleNemo.mp4", "CC0 1.0"),
    backdropAt: 500,
    poster: null,
    posterAt: 500,
    crop: "368:250:60:56",
    note: "The whole film, video only (the archive copy's music is dropped). The poster is a frame of the film.",
  },
  {
    slug: "gertie",
    name: "Gertie the Dinosaur",
    year: 1914,
    tmdb: 100246,
    authors: [{ role: "director", name: "Winsor McCay", died: 1934 }],
    source: ia("Gertie", "GertietheDinosaur.mp4", "none stated (1914 work)"),
    backdropAt: 400,
    crop: "234:166:44:26",
    poster: {
      file: "File:Gertie the Dinosaur poster.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/9/9e/Gertie_the_Dinosaur_poster.jpg",
      licence: "PD-US-expired (Box Office Attraction Co., 1914; artist unknown: anonymous in CH/EU)",
      author: "unknown (Box Office Attraction Co.)",
    },
    note: "The whole film with its live-action prologue, video only.",
  },
  {
    slug: "blossoms",
    name: "Broken Blossoms",
    year: 1919,
    tmdb: 899,
    authors: [
      { role: "director", name: "D. W. Griffith", died: 1948 },
      { role: "story", name: "Thomas Burke", died: 1945 },
      { role: "composer", name: "Louis F. Gottschalk", died: 1934 },
    ],
    source: ia(
      "brokenblossoms1919",
      "Broken_Blossoms_512kb.mp4",
      "Public Domain (creativecommons.org/licenses/publicdomain)",
    ),
    start: 2380,
    seconds: 180,
    backdropAt: 18,
    poster: {
      file: "File:Broken blossoms poster.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/e/e7/Broken_blossoms_poster.jpg",
      licence:
        "PD-US-expired (the Swedish release poster, about 1920; artist unknown: anonymous, 70 years after publication in CH/EU)",
      author: "United Artists (artist unknown)",
    },
  },
  {
    slug: "east",
    name: "Way Down East",
    year: 1920,
    tmdb: 31509,
    authors: [
      { role: "director", name: "D. W. Griffith", died: 1948 },
      { role: "screenwriter", name: "Anthony Paul Kelly", died: 1932 },
      { role: "story", name: "Lottie Blair Parker", died: 1937 },
      { role: "composer", name: "Louis Silvers", died: 1954 },
    ],
    source: ia("WayDownEast_201312", "Way-Down-East-v2.mp4", "none stated (1920 work)"),
    start: 1320,
    seconds: 180,
    backdropAt: 11,
    poster: {
      file: "File:D. W. Griffith presents way down east LCCN2015645291.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/0/08/D._W._Griffith_presents_way_down_east_LCCN2015645291.jpg",
      licence: "PD-US-expired (Library of Congress, 1920; artist unknown: anonymous in CH/EU)",
      author: "unknown (Library of Congress, Prints and Photographs)",
    },
  },
  {
    slug: "horsemen",
    name: "The Four Horsemen of the Apocalypse",
    year: 1921,
    tmdb: 31432,
    authors: [
      { role: "director", name: "Rex Ingram", died: 1950 },
      { role: "screenwriter", name: "June Mathis", died: 1927 },
      { role: "story", name: "Vicente Blasco Ibáñez", died: 1928 },
      { role: "composer", name: "Louis F. Gottschalk", died: 1934 },
    ],
    source: ia(
      "the-four-horsemen-of-the-apocalypse-1921-1080p-bluray-opus-1-0-x-264-retro-peeps",
      "The Four Horsemen Of The Apocalypse 1921 1080p Bluray Opus 1 0 x264-RetroPeeps.mp4",
      "Public Domain Mark 1.0",
    ),
    start: 4800,
    seconds: 180,
    backdropAt: 15,
    poster: {
      file: "File:The Four Horsemen of the Apocalypse (1921) - 5.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/a/a6/The_Four_Horsemen_of_the_Apocalypse_%281921%29_-_5.jpg",
      licence: "PD-US-expired (Metro Pictures, 1921; artist unknown: anonymous in CH/EU)",
      author: "Metro Pictures Corporation (artist unknown)",
    },
    note: "The only archive copy is a Blu-ray transfer (a faithful scan of a 2D film frame: no new right in CH, URG Art. 2 Abs. 3bis covers 3D objects only, nor in the EU, DSM Art. 14); its score is dropped.",
  },
  {
    slug: "nosferatu",
    name: "Nosferatu",
    year: 1922,
    tmdb: 653,
    authors: [
      { role: "director", name: "F. W. Murnau", died: 1931 },
      { role: "screenwriter", name: "Henrik Galeen", died: 1949 },
      { role: "story", name: "Bram Stoker", died: 1912 },
      { role: "composer", name: "Hans Erdmann", died: 1942 },
    ],
    source: ia("Nosferatu1922", "Nosferatu.mp4", "CC0 1.0"),
    // Orlok on the ship's deck from about 9 s in: where the player screenshots land.
    start: 3538,
    seconds: 180,
    backdropAt: 12,
    poster: {
      file: "File:Film Nosferatu (van F, SFA008003709.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/8/81/Film_Nosferatu_%28van_F%2C_SFA008003709.jpg",
      licence: "PD-US + PD-anon-70-EU (anonymous Dutch poster, Spaarnestad Photo)",
      author: "unknown",
    },
    note: "The archive copy has English intertitles of a later edition; no screenshot shows one.",
  },
  {
    slug: "sunrise",
    name: "Sunrise: A Song of Two Humans",
    year: 1927,
    tmdb: 631,
    authors: [
      { role: "director", name: "F. W. Murnau", died: 1931 },
      { role: "screenwriter", name: "Carl Mayer", died: 1944 },
      { role: "story", name: "Hermann Sudermann", died: 1928 },
      { role: "composer", name: "Hugo Riesenfeld", died: 1939 },
    ],
    source: ia("sunrise-1927_202301", "Sunrise.ia.mp4", "Public Domain Mark 1.0"),
    start: 1690,
    seconds: 180,
    backdropAt: 19,
    poster: {
      file: "File:Sunrise - A Song of Two Humans.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/2/27/Sunrise_-_A_Song_of_Two_Humans.jpg",
      licence: "Licensed-PD-Art (US poster, 1927; artist unknown: anonymous in CH/EU)",
      author: "unknown (Fox Film; via Flickr 'Breve Storia del Cinema')",
    },
    note: "US: published 1927, public domain since 1 Jan 2023.",
  },
  {
    slug: "camera",
    name: "Man with a Movie Camera",
    year: 1929,
    tmdb: 26317,
    authors: [{ role: "director", name: "Dziga Vertov", died: 1954 }],
    source: ia(
      "ChelovekskinoapparatomManWithAMovieCamera",
      "Chelovek_s_kino-apparatom_512kb.mp4",
      "Public Domain (creativecommons.org/licenses/publicdomain)",
    ),
    start: 2300,
    seconds: 180,
    backdropAt: 40,
    poster: null,
    posterAt: 40,
    note: "US: published 1929, public domain since 1 Jan 2025. Vertov wrote it too; no score was written for it in 1929 (Nyman's is modern and not used). The famous poster is by the Stenberg brothers (Vladimir d. 1982): not PD in CH/EU, so the poster is a frame of the film.",
  },
  {
    slug: "bbb",
    name: "Big Buck Bunny",
    year: 2008,
    tmdb: 10378,
    authors: [
      { role: "director", name: "Sacha Goedegebure" },
      { role: "composer", name: "Jan Morgenstern" },
    ],
    source: {
      page: "https://peach.blender.org/about/",
      url: "https://download.blender.org/demo/movies/BBB/bbb_sunflower_1080p_30fps_normal.mp4.zip",
      licence: "CC BY 3.0 (peach.blender.org/about)",
    },
    cc: { ...BY3, credit: "(c) copyright 2008, Blender Foundation / www.bigbuckbunny.org" },
    backdropAt: 65,
    poster: {
      file: "File:Big buck bunny poster big.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/c/c5/Big_buck_bunny_poster_big.jpg",
      licence: "CC BY 3.0",
      author: "(c) copyright Blender Foundation | peach.blender.org",
    },
    note: 'The 2013 re-render ("sunflower", 1080p 30 fps).',
  },
  {
    slug: "sintel",
    name: "Sintel",
    year: 2010,
    tmdb: 45745,
    authors: [
      { role: "director", name: "Colin Levy" },
      { role: "composer", name: "Jan Morgenstern" },
    ],
    source: {
      page: "https://durian.blender.org/sharing/",
      url: "https://download.blender.org/durian/movies/Sintel.2010.1080p.mkv",
      licence: "CC BY 3.0 (durian.blender.org/sharing)",
    },
    cc: { ...BY3, credit: "© copyright Blender Foundation | durian.blender.org" },
    backdropAt: 340,
    poster: {
      file: "File:Sintel poster.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/8/8f/Sintel_poster.jpg",
      licence: "CC BY 3.0",
      author: "(c) copyright Blender Foundation | durian.blender.org",
    },
  },
  {
    slug: "tears",
    name: "Tears of Steel",
    year: 2012,
    tmdb: 133701,
    authors: [
      { role: "director", name: "Ian Hubert" },
      { role: "composer", name: "Joram Letwory" },
    ],
    source: {
      page: "https://mango.blender.org/sharing/",
      url: "https://download.blender.org/demo/movies/ToS/tears_of_steel_1080p.mov.zip",
      licence: "CC BY 3.0 (mango.blender.org/sharing)",
    },
    cc: { ...BY3, credit: "(CC) Blender Foundation | mango.blender.org" },
    backdropAt: 71,
    poster: {
      file: "File:Tos-poster.png",
      url: "https://upload.wikimedia.org/wikipedia/commons/7/70/Tos-poster.png",
      licence: "CC BY 3.0",
      author: "(CC) Blender Foundation | Project Mango",
    },
    note: "The soundtrack released on its own is CC BY-ND 3.0 ((C) Joram Letwory, download.blender.org/demo/movies/ToS/copyright.txt); the film with its score is CC BY 3.0, and we keep it unchanged.",
  },
  {
    slug: "spring",
    name: "Spring",
    year: 2019,
    tmdb: 593048,
    authors: [
      { role: "director", name: "Andy Goralczyk" },
      { role: "composer", name: "Torin Borrowdale" },
    ],
    source: {
      page: peertube("3d95fb3d-c866-42c8-9db1-fe82f48ccb95"),
      url: "https://video.blender.org/download/web-videos/3d95fb3d-c866-42c8-9db1-fe82f48ccb95-804.mp4",
      licence: "CC BY 4.0 (studio.blender.org/films/spring/pages/about)",
    },
    cc: { ...BY4, credit: "© Blender Foundation | cloud.blender.org/spring" },
    backdropAt: 238,
    poster: {
      file: "File:Spring2019AlphaPosterBlender.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/2/25/Spring2019AlphaPosterBlender.jpg",
      licence: "CC BY 4.0",
      author: "Blender Foundation",
    },
    note: "Blender's own PeerTube (video.blender.org) copy, 1920×804.",
  },
  {
    slug: "sprite",
    name: "Sprite Fright",
    year: 2021,
    tmdb: 891761,
    authors: [
      { role: "director", name: "Matthew Luhn" },
      { role: "director", name: "Hjalti Hjálmarsson" },
      { role: "composer", name: "Ben J. Lee" },
    ],
    source: {
      page: peertube("a69d68a5-a0e0-4a80-9d66-49f093c97aaf"),
      url: "https://video.blender.org/download/web-videos/a69d68a5-a0e0-4a80-9d66-49f093c97aaf-804.mp4",
      licence: "CC BY 1.0 (studio.blender.org/films/sprite-fright/pages/about)",
    },
    cc: {
      licence: "CC BY 1.0",
      deed: "https://creativecommons.org/licenses/by/1.0/",
      credit: "(CC) Blender Foundation | studio.blender.org",
    },
    backdropAt: 165,
    poster: {
      file: "File:Sprite Fright-movie poster.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/e/e5/Sprite_Fright-movie_poster.jpg",
      licence: "CC BY 4.0",
      author: "Blender Studio",
    },
    note: "The project page says CC BY 1.0 (the Studio's terms default to CC BY 4.0); either asks only for the credit line. Rated PG-13.",
  },
  {
    slug: "charge",
    name: "Charge",
    year: 2022,
    tmdb: 1062079,
    authors: [
      { role: "director", name: "Hjalti Hjálmarsson" },
      { role: "composer", name: "Torin Borrowdale" },
    ],
    source: {
      page: peertube("04da454b-9893-4184-98f3-248d00625efe"),
      url: "https://video.blender.org/download/web-videos/04da454b-9893-4184-98f3-248d00625efe-1080.mp4",
      licence: "CC BY 4.0 (studio.blender.org/terms-and-conditions: all video unless noted)",
    },
    cc: { ...BY4, credit: "© Blender Foundation | studio.blender.org" },
    backdropAt: 19,
    poster: {
      file: "File:Charge-movie poster.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/f/fd/Charge-movie_poster.jpg",
      licence: "CC BY 4.0",
      author: "Blender Studio",
    },
    uhd: "https://video.blender.org/download/web-videos/04da454b-9893-4184-98f3-248d00625efe-1608.mp4",
  },
];

export const SERIES: Series[] = [
  {
    slug: "vampires",
    name: "Les Vampires",
    year: 1915,
    tmdb: 327121,
    authors: [{ role: "director", name: "Louis Feuillade", died: 1925 }],
    page: "https://archive.org/details/LesVampires10",
    licence: "none stated (1915–16 work)",
    episodes: [
      "The Severed Head",
      "The Ring That Kills",
      "The Red Codebook",
      "The Spectre",
      "Dead Man's Escape",
      "Hypnotic Eyes",
      "Satanas",
      "The Thunder Master",
      "The Poisoner",
      "The Terrible Wedding",
    ].map((title, i) => ({
      title,
      url: iaFile("LesVampires10", `Les Vampires 1915/Les Vampires ${String(i + 1).padStart(2, "0")}.mp4`),
    })),
    backdropAt: 279,
    poster: {
      file: "File:Les Vampires - Tamagno.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/e/e7/Les_Vampires_-_Tamagno.jpg",
      licence: "PD-Art (Francisco Tamagno, d. 1933; published 1915)",
      author: "Francisco Tamagno",
    },
    note: "All ten episodes (1915–16), video only, as the archive has them (330×240). The backdrop is a frame of episode 1.",
  },
];

export type Track = { file: string; title: string; n: number; seconds: number };
export type Album = {
  folder: string;
  title: string;
  artist: string;
  performer: string;
  year: number;
  licence: string;
  tracks: Track[];
  cover: { file: string; url: string; licence: string; author: string };
};
const MUSOPEN = "musopen-dvd-in-lossless-flac-format";
export const musopenUrl = (file: string) =>
  `https://archive.org/download/${MUSOPEN}/${file.split("/").map(encodeURIComponent).join("/")}`;
export const MUSOPEN_PAGE = `https://archive.org/details/${MUSOPEN}`;

export const ALBUMS: Album[] = [
  {
    folder: "Edvard Grieg/Peer Gynt Suite No. 1",
    title: "Peer Gynt Suite No. 1",
    artist: "Edvard Grieg",
    performer: "Czech National Symphony Orchestra",
    year: 2012,
    licence: "Public Domain Mark 1.0 (Musopen Kickstarter recordings, released into the public domain)",
    tracks: [
      {
        file: "Grieg - Peer Gynt/Peer Gynt Suite No. 1, Op. 46 - I. Morning.flac",
        title: "Morning Mood",
        n: 1,
        seconds: 229,
      },
      {
        file: "Grieg - Peer Gynt/Peer Gynt Suite No. 1, Op. 46 - II. Aase's Death.flac",
        title: "Åse's Death",
        n: 2,
        seconds: 274,
      },
      {
        file: "Grieg - Peer Gynt/Peer Gynt Suite No. 1, Op. 46 - III. Anitra's Dream.flac",
        title: "Anitra's Dance",
        n: 3,
        seconds: 240,
      },
      {
        file: "Grieg - Peer Gynt/Peer Gynt Suite No. 1, Op. 46 - IV. In the Hall Of The Mountain King.flac",
        title: "In the Hall of the Mountain King",
        n: 4,
        seconds: 154,
      },
    ],
    cover: {
      file: "File:Edvard Grieg (1888) by Elliot and Fry - 02.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/c/c0/Edvard_Grieg_%281888%29_by_Elliot_and_Fry_-_02.jpg",
      licence: "PD-old-70-1923 (Elliott & Fry, 1888)",
      author: "Elliott & Fry",
    },
  },
  {
    folder: "Johann Sebastian Bach/Goldberg Variations",
    title: "Goldberg Variations",
    artist: "Johann Sebastian Bach",
    performer: "Kimiko Ishizaka",
    year: 2012,
    licence: "CC0 (Open Goldberg Variations, in Musopen's public-domain compilation)",
    tracks: [
      { file: "Goldberg Variations/Goldberg Variations, BWV 988 - Aria.flac", title: "Aria", n: 1, seconds: 292 },
      {
        file: "Goldberg Variations/Goldberg Variations, BWV. 988 - Variation 1.flac",
        title: "Variation 1",
        n: 2,
        seconds: 114,
      },
      {
        file: "Goldberg Variations/Goldberg Variations, BWV. 988 - Variation 2.flac",
        title: "Variation 2",
        n: 3,
        seconds: 88,
      },
      {
        file: "Goldberg Variations/Goldberg Variations, BWV. 988 - Variation 3. Canon on the unison.flac",
        title: "Variation 3. Canon on the Unison",
        n: 4,
        seconds: 113,
      },
    ],
    cover: {
      file: "File:Johann Sebastian Bach.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/6/6a/Johann_Sebastian_Bach.jpg",
      licence: "PD-Art (Elias Gottlob Haussmann, d. 1779)",
      author: "Elias Gottlob Haussmann",
    },
  },
  {
    folder: "Wolfgang Amadeus Mozart/Overtures",
    title: "Overtures",
    artist: "Wolfgang Amadeus Mozart",
    performer: "Czech National Symphony Orchestra",
    year: 2012,
    licence: "Public Domain Mark 1.0 (Musopen Kickstarter recordings, released into the public domain)",
    tracks: [
      {
        file: "Mozart - Magic Flute Overture/Magic Flute Overture.flac",
        title: "The Magic Flute: Overture",
        n: 1,
        seconds: 401,
      },
      {
        file: "Mozart - Marriage Of Figaro/Marriage of Figaro.flac",
        title: "The Marriage of Figaro: Overture",
        n: 2,
        seconds: 241,
      },
    ],
    cover: {
      file: "File:Wolfgang-amadeus-mozart 1.jpg",
      url: "https://upload.wikimedia.org/wikipedia/commons/1/1e/Wolfgang-amadeus-mozart_1.jpg",
      licence: "PD-art-old-100-expired (Barbara Krafft, 1819, d. 1825)",
      author: "Barbara Krafft",
    },
  },
];

/** Famous films left out, and why (CREDITS.md lists them). */
export const LEFT_OUT = [
  ["The Cabinet of Dr. Caligari (1920)", "composer Giuseppe Becce d. 1973"],
  ["Faust (1926)", "composer Werner R. Heymann d. 1961"],
  ["Battleship Potemkin (1925)", "screenwriters Nina Agadzhanova d. 1974, Grigori Aleksandrov d. 1983"],
  ["Nanook of the North (1922)", "Frances H. Flaherty (d. 1972) is credited as co-writer"],
  ["Intolerance (1916)", "writers Anita Loos d. 1981, Tod Browning d. 1962"],
  ["The Phantom of the Opera (1925)", "writers Bernard McConville and Tom Reed d. 1961"],
  ["Metropolis (1927)", "Fritz Lang d. 1976, Thea von Harbou d. 1954, composer Gottfried Huppertz d. 1937"],
  ["The Mark of Zorro (1920)", "based on Johnston McCulley's story (d. 1958)"],
  ["Chaplin, Keaton, Lloyd, Hitchcock films", "authors died after 1955"],
  ["The Birth of a Nation (1915)", "objectionable"],
] as const;
