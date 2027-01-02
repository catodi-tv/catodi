// Catodi Music contract, library (W7.1): the library reads, credits, library health, lyrics and enrichment. Shapes
// follow Catodi's conventions (architecture §8): `/api/v1`, cursor pages, RFC 3339.
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, json, page, pageQuery, time } from "../core/common.ts";
import { FolderSpace } from "../core/files.ts";
import { TrackIds, TrackIdsQuery } from "./playback.ts";

/** A music ID (products/music/scan/spec.md "IDs"): `tr_` track, `al_` album, `ar_` artist, `ge_` genre. */
export const mid = (prefix: "tr" | "al" | "ar" | "ge") =>
  z
    .string()
    .regex(new RegExp(`^${prefix}_[a-z2-7]{16}$`))
    .openapi({ example: `${prefix}_juromkwhhqe6nhdx` });

export const ART_SIZES = [160, 320, 640, 1280] as const;

export const Art = z
  .object({
    /** A signed `/s/…/art/<al>` (or `<ar>`) URL; append `?w=` with one of ART_SIZES for a thumbnail. Stable all day. */
    url: z.string(),
    seedColor: z
      .string()
      .regex(/^#[0-9A-F]{6}$/)
      .nullable()
      .openapi({ description: "The cover's average colour, once it was read; null until then." }),
  })
  .openapi("MusicArt");

export const CreditRole = z.enum(["main", "featured", "remixer", "composer", "producer"]);
export const Credit = z.object({ artistId: mid("ar"), name: z.string(), role: CreditRole }).openapi("MusicCredit");
export const GenreRef = z.object({ id: mid("ge"), name: z.string() });
export const Genre = GenreRef.extend({ albumCount: z.int(), trackCount: z.int() }).openapi("MusicGenre");
export const ReleaseType = z.enum(["album", "single", "ep", "compilation", "soundtrack", "live", "other"]);

export const Artist = z
  .object({
    id: mid("ar"),
    name: z.string(),
    sortName: z.string(),
    albumCount: z.int(),
    trackCount: z.int(),
    art: Art.nullable(),
  })
  .openapi("MusicArtist");

export const Album = z
  .object({
    id: mid("al"),
    title: z.string(),
    artists: z.array(Credit).openapi({ description: "Album artists; empty for a various-artists compilation." }),
    year: z.int().nullable(),
    isCompilation: z.boolean(),
    explicit: z.boolean().openapi({ description: "Any visible track is explicit." }),
    trackCount: z.int(),
    durationMs: z.int(),
    genres: z.array(GenreRef),
    art: Art.nullable(),
    addedAt: time(),
    type: ReleaseType.nullable().openapi({ description: "From the tags first, then MusicBrainz; null when unknown." }),
    versions: z
      .int()
      .optional()
      .openapi({ description: "Editions of this release in the library, when more than one." }),
  })
  .openapi("MusicAlbum");

export const Track = z
  .object({
    id: mid("tr"),
    title: z.string(),
    albumId: mid("al"),
    albumTitle: z.string(),
    artists: z.array(Credit).openapi({ description: "Every performing credit; main artists first." }),
    albumArtists: z
      .array(Credit)
      .openapi({ description: "The album's artists, for a card of the album; empty for a compilation." }),
    discNumber: z.int(),
    trackNumber: z.int().nullable(),
    durationMs: z.int(),
    explicit: z.boolean(),
    genres: z.array(GenreRef),
    quality: z.object({
      codec: z.string(),
      lossless: z.boolean(),
      bitDepth: z.int().nullable(),
      sampleRate: z.int(),
      bitrateKbps: z.int().nullable(),
      channels: z.int(),
    }),
    art: Art.nullable(),
    replayGain: z
      .object({
        trackGainDb: z.number().nullable(),
        trackPeak: z.number().nullable(),
        albumGainDb: z.number().nullable(),
        albumPeak: z.number().nullable(),
      })
      .nullable()
      .openapi({ description: "From the tags; the player prefers it over `loudness`." }),
    loudness: z
      .object({ trackLufs: z.number(), albumLufs: z.number().nullable(), truePeakDb: z.number().nullable() })
      .nullable()
      .openapi({ description: "Measured (EBU R 128) for files without ReplayGain; null until then." }),
  })
  .openapi("MusicTrack");

export const AlbumDetail = Album.extend({ tracks: z.array(Track) }).openapi("MusicAlbumDetail");
/** Where the artist's own picture comes from; a Commons photo carries the credit its licence asks for. */
export const ArtistPhoto = z
  .object({
    source: z.enum(["local", "commons"]),
    credit: z
      .object({
        author: z.string().nullable(),
        license: z.string().nullable(),
        url: z.string().openapi({ description: "The file's page on Wikimedia Commons (author, licence, history)." }),
      })
      .nullable(),
  })
  .openapi("MusicArtistPhoto");

export const ArtistDetail = Artist.extend({
  albums: z.array(Album),
  appearsOn: z.array(Album),
  photo: ArtistPhoto.nullable().openapi({
    description:
      "The artist's own picture behind `art` (a file in its folder, or its Wikimedia Commons photo with the credit to show); null when `art` is an album cover.",
  }),
}).openapi("MusicArtistDetail");

const order = z.enum(["asc", "desc"]).default("asc");
const tags = ["music"];

export const listAlbums = createRoute({
  method: "get",
  path: "/api/v1/albums",
  operationId: "listAlbums",
  tags,
  summary: "Albums, one per release unless editions is set",
  request: {
    query: pageQuery.extend({
      sort: z.enum(["title", "artist", "year", "addedAt", "popularity"]).default("title"),
      order,
      artist: mid("ar").optional(),
      genre: mid("ge").optional(),
      editions: z.stringbool().optional(),
    }),
  },
  responses: { 200: json(page(Album), "A page of albums.") },
});

export const getAlbum = createRoute({
  method: "get",
  path: "/api/v1/albums/{al}",
  operationId: "getAlbum",
  tags,
  summary: "An album with its tracks in disc and track order",
  request: { params: z.object({ al: mid("al") }) },
  responses: { 200: json(AlbumDetail, "The album.") },
});

export const listArtists = createRoute({
  method: "get",
  path: "/api/v1/artists",
  operationId: "listArtists",
  tags,
  summary: "Album artists, or everyone with a credit (all)",
  request: {
    query: pageQuery.extend({
      sort: z.enum(["name", "albumCount", "popularity"]).default("name"),
      order,
      all: z.stringbool().optional(),
      genre: mid("ge").optional().openapi({ description: "Artists with a main credit on a track of this genre." }),
    }),
  },
  responses: { 200: json(page(Artist), "A page of artists.") },
});

export const getArtist = createRoute({
  method: "get",
  path: "/api/v1/artists/{ar}",
  operationId: "getArtist",
  tags,
  summary: "An artist, their albums (newest first) and the albums they appear on",
  request: { params: z.object({ ar: mid("ar") }) },
  responses: { 200: json(ArtistDetail, "The artist.") },
});

const trackList = {
  sort: z.enum(["title", "artist", "album", "duration", "popularity"]).default("title"),
  order,
  album: mid("al").optional(),
  artist: mid("ar").optional().openapi({ description: "The artist's own songs (a main credit)." }),
  genre: mid("ge").optional(),
};
export const listTracks = createRoute({
  method: "get",
  path: "/api/v1/tracks",
  operationId: "listTracks",
  tags,
  summary:
    "Tracks; sort album keeps disc and track order inside each album, popularity (how many people ListenBrainz has seen listen) has a song on several albums once",
  request: { query: pageQuery.extend(trackList) },
  responses: { 200: json(page(Track), "A page of tracks.") },
});

export const listTrackIds = createRoute({
  method: "get",
  path: "/api/v1/tracks/ids",
  operationId: "listTrackIds",
  tags,
  summary: "The whole of that list by ID, for the play queue",
  request: { query: TrackIdsQuery.extend(trackList) },
  responses: { 200: json(TrackIds, "The IDs, in the list's order.") },
});

/** Where a list of the library (`listAlbums`, `listArtists`, `listTracks`, `listGenres`) ends and each letter starts. */
export const getLibraryIndex = createRoute({
  method: "get",
  path: "/api/v1/library-index",
  operationId: "getLibraryIndex",
  tags,
  summary: "How long a list of the library is and at which row each letter starts, for a list that opens anywhere",
  request: {
    query: z.object({
      of: z.enum(["albums", "artists", "tracks", "genres"]),
      sort: z.enum(["title", "artist", "year", "addedAt", "popularity"]).default("title").openapi({
        description:
          "albums: their order, title and artist going up; artists and tracks: by name or, with popularity, by that.",
      }),
    }),
  },
  responses: {
    200: json(
      z
        .object({
          total: z.int(),
          letters: z.record(z.string(), z.int()).openapi({
            description:
              "Row (the list's `cursor`) of the first entry per letter, A to Z and # for the rest; none for a list not in a name's order.",
          }),
        })
        .openapi("MusicLibraryIndex"),
      "The list's length and letters.",
    ),
  },
});

export const TRACK_LOOKUP_BATCH = 200;
export const lookupTracks = createRoute({
  method: "post",
  path: "/api/v1/tracks/lookup",
  operationId: "lookupTracks",
  tags,
  summary: "The tracks behind a queue, history or favourites, in the order asked",
  request: { body: body(z.object({ ids: z.array(mid("tr")).max(TRACK_LOOKUP_BATCH) })) },
  responses: { 200: json(z.object({ items: z.array(Track) }), "Gone or hidden IDs are left out.") },
});

export const listGenres = createRoute({
  method: "get",
  path: "/api/v1/genres",
  operationId: "listGenres",
  tags,
  summary: "Genres by name",
  request: { query: pageQuery },
  responses: { 200: json(page(Genre), "A page of genres.") },
});

export const SearchKind = z.enum(["artists", "albums", "tracks"]);
export const SearchResult = z
  .object({
    artists: z.array(Artist),
    albums: z.array(Album),
    tracks: z.array(Track),
    nextCursor: z.string().nullable().openapi({ description: "With `kind`, when there is more of it." }),
  })
  .openapi("MusicSearchResult");

export const searchMusic = createRoute({
  method: "get",
  path: "/api/v1/search",
  operationId: "searchMusic",
  tags,
  summary: "The best artists, albums and tracks for some words; the last word may be cut short",
  request: {
    query: z.object({
      q: z.string().trim().min(1).max(200),
      limit: z.coerce.number().int().min(1).max(50).default(10),
      kind: SearchKind.optional().openapi({ description: "Only this kind, all of it: page on with `cursor`." }),
      cursor: z.string().optional(),
    }),
  },
  responses: { 200: json(SearchResult, "Best first, per kind.") },
});

export const searchTrackIds = createRoute({
  method: "get",
  path: "/api/v1/search/tracks/ids",
  operationId: "searchMusicTrackIds",
  tags,
  summary: "All tracks a search finds by ID, best first, for the play queue (none for look-alikes of a typo)",
  request: { query: TrackIdsQuery.extend({ q: z.string().trim().min(1).max(200) }) },
  responses: { 200: json(TrackIds, "The IDs, in the search's order.") },
});

// --- Credits ----------------------------------------------------------------------------------------------------

export const PersonRole = z.enum([
  "composer",
  "lyricist",
  "producer",
  "performer",
  "conductor",
  "arranger",
  "engineer",
  "mixer",
  "remixer",
]);
export const TrackCredit = z.object({
  artistId: mid("ar"),
  name: z.string(),
  role: PersonRole,
  detail: z.string().nullable().openapi({ description: 'Instrument or part ("cello"); null when the tag names none.' }),
});

export const getTrackCredits = createRoute({
  method: "get",
  path: "/api/v1/tracks/{tr}/credits",
  operationId: "getTrackCredits",
  tags,
  summary: "Every credit of a track with role and detail",
  request: { params: z.object({ tr: mid("tr") }) },
  responses: { 200: json(z.object({ trackId: mid("tr"), credits: z.array(TrackCredit) }), "The credits.") },
});

export const Person = z
  .object({ id: mid("ar"), name: z.string(), sortName: z.string(), roles: z.array(PersonRole), trackCount: z.int() })
  .openapi("MusicPerson");

export const listPeople = createRoute({
  method: "get",
  path: "/api/v1/people",
  operationId: "listPeople",
  tags,
  summary: "Composers, producers and everyone else with a credit, by name",
  request: { query: pageQuery.extend({ role: PersonRole.optional() }) },
  responses: { 200: json(page(Person), "A page of people.") },
});

export const listPersonTracks = createRoute({
  method: "get",
  path: "/api/v1/people/{ar}/tracks",
  operationId: "listPersonTracks",
  tags,
  summary: "The tracks a person has a credit on",
  request: { params: z.object({ ar: mid("ar") }), query: pageQuery.extend({ role: PersonRole.optional() }) },
  responses: { 200: json(page(Track), "A page of tracks.") },
});

export const listSoundtracks = createRoute({
  method: "get",
  path: "/api/v1/soundtracks",
  operationId: "listSoundtracks",
  tags,
  summary: "Soundtrack albums (tags first, then MusicBrainz), one per release",
  request: { query: pageQuery },
  responses: { 200: json(page(Album), "A page of albums.") },
});

// --- Library health (admin) -------------------------------------------------------------------------------------

export const HealthKind = z.enum(["untagged", "missing-art", "duplicate", "playlist-entry"]);
export const HealthIssue = z
  .object({
    id: z.string().openapi({ description: "Stable while the same files have the same issue." }),
    kind: HealthKind,
    albumId: mid("al").nullable(),
    detail: z.array(z.string()).openapi({
      description:
        "untagged: the tags missing (title, artist, album); duplicate: why the first file stays (sound, tags, folder, older), or how the files differ (length, explicit, version, library, edition); playlist-entry: the playlist file (relative to its library folder), then its entries that match no track, as written.",
    }),
    files: z.array(
      z.object({
        fileId: z.string(),
        trackId: mid("tr"),
        path: z.string().openapi({ description: "Relative to its library folder." }),
        size: z.int(),
        audio: z
          .object({
            codec: z.string(),
            lossless: z.boolean(),
            bitDepth: z.int().nullable(),
            sampleRate: z.int(),
            bitrateKbps: z.int().nullable(),
            durationMs: z.int(),
          })
          .optional()
          .openapi({ description: "duplicate: what tells the files apart." }),
      }),
    ),
    stays: z.string().nullable().openapi({
      description:
        "duplicate: the file that stays when the group is cleaned; null: the files differ, so a person picks one.",
    }),
    code: z.string().nullable().openapi({
      description: "duplicate: why no file of it can go to the trash now (files.read-only and the like).",
    }),
  })
  .openapi("MusicHealthIssue");

export const getMusicHealth = createRoute({
  method: "get",
  path: "/api/v1/music-health",
  operationId: "getMusicHealth",
  tags,
  summary:
    "How many untagged files, albums without a cover, duplicates and playlist entries without a track the library has, and each folder's free space",
  ...admin,
  responses: {
    200: json(z.object({ counts: z.record(HealthKind, z.int()), folders: FolderSpace }), "Counts per kind."),
  },
});

export const listMusicHealthIssues = createRoute({
  method: "get",
  path: "/api/v1/music-health/issues",
  operationId: "listMusicHealthIssues",
  tags,
  summary: "The issues behind a count",
  ...admin,
  request: { query: pageQuery.extend({ kind: HealthKind.optional() }) },
  responses: { 200: json(page(HealthIssue), "A page of issues.") },
});

// --- Lyrics -----------------------------------------------------------------------------------------------------

export const Lyrics = z
  .object({
    trackId: mid("tr"),
    source: z.enum(["sidecar", "embedded", "lrclib"]),
    synced: z.array(z.object({ ms: z.int().min(0), text: z.string() })).nullable(),
    plain: z.string().nullable(),
    instrumental: z.boolean(),
    language: z.string().nullable().openapi({ description: "BCP 47 when known." }),
  })
  .openapi("MusicLyrics");

export const getLyrics = createRoute({
  method: "get",
  path: "/api/v1/tracks/{tr}/lyrics",
  operationId: "getLyrics",
  tags,
  summary: "A track's lyrics: a sidecar .lrc, then the tags, then LRCLIB when the admin allows it",
  request: { params: z.object({ tr: mid("tr") }) },
  responses: { 200: json(Lyrics, "The lyrics; lyrics.not-found when there are none.") },
});

// --- Enrichment -------------------------------------------------------------------------------------------------

const PartialDate = z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/);
export const EnrichState = z.enum(["off", "pending", "done", "none"]);
export const ExternalLink = z.object({
  kind: z.enum(["official", "wikipedia", "wikidata", "musicbrainz", "discogs", "bandcamp", "social", "other"]),
  url: z.url(),
});

export const ArtistExtras = z
  .object({
    artistId: mid("ar"),
    state: EnrichState,
    mbid: z.string().nullable(),
    kind: z.enum(["person", "group", "other"]).nullable(),
    bio: z.object({ text: z.string(), language: z.string(), source: z.string(), url: z.url() }).nullable(),
    links: z.array(ExternalLink),
    begin: PartialDate.nullable(),
    end: PartialDate.nullable(),
    area: z.string().nullable(),
    discography: z.array(
      z.object({
        releaseGroupMbid: z.string(),
        title: z.string(),
        year: z.int().nullable(),
        type: ReleaseType,
        albumId: mid("al").nullable(),
      }),
    ),
  })
  .openapi("MusicArtistExtras");

export const AlbumExtras = z
  .object({
    albumId: mid("al"),
    state: EnrichState,
    mbid: z.string().nullable(),
    releaseGroupMbid: z.string().nullable(),
    date: PartialDate.nullable(),
    originalDate: PartialDate.nullable(),
    recordLabel: z.string().nullable(),
    type: ReleaseType.nullable(),
    versions: z.array(
      z.object({
        albumId: mid("al"),
        title: z.string(),
        label: z.string().nullable(),
        date: PartialDate.nullable(),
        trackCount: z.int(),
        primary: z.boolean(),
      }),
    ),
  })
  .openapi("MusicAlbumExtras");

export const getArtistExtras = createRoute({
  method: "get",
  path: "/api/v1/artists/{ar}/extras",
  operationId: "getArtistExtras",
  tags,
  summary: "Biography, links and discography from MusicBrainz and Wikipedia; also moves the artist up the queue",
  request: { params: z.object({ ar: mid("ar") }) },
  responses: { 200: json(ArtistExtras, "What enrichment knows.") },
});

export const getAlbumExtras = createRoute({
  method: "get",
  path: "/api/v1/albums/{al}/extras",
  operationId: "getAlbumExtras",
  tags,
  summary: "Release dates, label, type and the editions in the library; also moves the album up the queue",
  request: { params: z.object({ al: mid("al") }) },
  responses: { 200: json(AlbumExtras, "What enrichment knows.") },
});

export const EnrichStatus = z
  .object({
    enabled: z.boolean(),
    acoustid: z.boolean().openapi({ description: "AcoustID is on and its key is set." }),
    queued: z.int(),
    done: z.int(),
    notFound: z.int().openapi({ description: "Of `done`: what MusicBrainz or AcoustID does not know." }),
    failed: z.int(),
    songsWithoutGenre: z.int().openapi({
      description: "Songs with no genre in their file, nor one MusicBrainz gave their album or artist.",
    }),
    lastRunAt: time().nullable(),
    lastError: z.string().nullable(),
    musicbrainzRetryAt: time().nullable(),
  })
  .openapi("MusicEnrichStatus");

export const getEnrich = createRoute({
  method: "get",
  path: "/api/v1/enrich",
  operationId: "getEnrich",
  tags,
  summary: "Where the enrichment queue stands",
  ...admin,
  responses: { 200: json(EnrichStatus, "The queue.") },
});

export const startEnrich = createRoute({
  method: "post",
  path: "/api/v1/enrich",
  operationId: "startEnrich",
  tags,
  summary: "Run the enrichment queue now and retry what failed",
  ...admin,
  responses: { 202: json(EnrichStatus, "Queued.") },
});
