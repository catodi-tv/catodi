// Catodi Music contract, personal (W7.3): routes and zod schemas of taste, playlists, discover, podcasts and the
// music side of requests. Everything is per active profile. Library cards (tracks, albums, artists) are
// music.library's own shapes, passed through as `Card`.
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, id, json, noContent, page, pageQuery, time } from "../core/common.ts";
import { Art, Artist, ArtistDetail, Genre, mid } from "./library.ts";
import { MAX_QUEUE_ITEMS, TrackIds, TrackIdsQuery } from "./playback.ts";

const tags = ["music"];

/** A library card (track, album or artist) as music.library makes it; always has `id`. */
export const Card = z.looseObject({ id: z.string() }).openapi("MusicCard");
export const CardKind = z.enum(["track", "album", "artist"]).openapi("MusicCardKind");
const LibraryId = z.string().min(1).max(64);

// --- Taste --------------------------------------------------------------------------------------------------------

export const Taste = z
  .object({ favourite: z.boolean(), disliked: z.boolean(), rating: z.int().min(0).max(5).nullable() })
  .openapi("MusicTaste");
export const TasteUpdate = z
  .object({
    favourite: z.boolean().optional(),
    disliked: z.boolean().optional(),
    rating: z.int().min(0).max(5).nullable().optional(),
  })
  .openapi("MusicTasteUpdate", { description: "Favourite and disliked exclude each other: the one set wins." });
const TasteRef = z.object({ kind: CardKind, id: LibraryId });

export const setTaste = createRoute({
  method: "put",
  path: "/api/v1/me/taste/{kind}/{id}",
  operationId: "setMusicTaste",
  tags,
  summary: "Favourite, dislike or rate a track, album or artist",
  request: { params: z.object({ kind: CardKind, id: LibraryId }), body: body(TasteUpdate) },
  responses: { 200: json(Taste, "The opinion now.") },
});

export const lookupTaste = createRoute({
  method: "post",
  path: "/api/v1/me/taste/lookup",
  operationId: "lookupMusicTaste",
  tags,
  summary: "The profile's opinion of up to 500 things at once (rows without one are left out)",
  request: { body: body(z.object({ refs: z.array(TasteRef).max(500) })) },
  responses: { 200: json(z.object({ items: z.array(TasteRef.extend(Taste.shape)) }), "Opinions.") },
});

export const FavouriteSort = z.enum(["liked", "played", "popular", "released", "title"]).openapi("MusicFavouriteSort", {
  description:
    "liked: newest liked first; played: most played by this profile; popular: most listeners at ListenBrainz (unknown last); released: newest release year (unknown last); title: A–Z. Ties go newest liked first.",
});

export const listFavourites = createRoute({
  method: "get",
  path: "/api/v1/me/favourites/{kind}",
  operationId: "listMusicFavourites",
  tags,
  summary: "Favourite tracks, albums or artists, newest liked first or by `sort`",
  request: { params: z.object({ kind: CardKind }), query: pageQuery.extend({ sort: FavouriteSort.default("liked") }) },
  responses: { 200: json(page(Card), "A page of cards.") },
});

export const listFavouriteTrackIds = createRoute({
  method: "get",
  path: "/api/v1/me/favourites/track/ids",
  operationId: "listMusicFavouriteTrackIds",
  tags,
  summary: "All favourite tracks by ID, in the order of `sort`, for the play queue",
  request: { query: TrackIdsQuery.extend({ sort: FavouriteSort.default("liked") }) },
  responses: { 200: json(TrackIds, "The IDs, in the list's order.") },
});

export const autoplay = createRoute({
  method: "post",
  path: "/api/v1/me/autoplay",
  operationId: "filterMusicAutoplay",
  tags,
  summary: "Which of these tracks may play without being picked (shuffle, autoplay): dislikes and kids filter out",
  request: { body: body(z.object({ trackIds: z.array(LibraryId).max(2000) })) },
  responses: { 200: json(z.object({ trackIds: z.array(z.string()) }), "The ones that may play, in order.") },
});

// --- Following artists --------------------------------------------------------------------------------------------

const Following = z.object({ following: z.boolean() }).openapi("MusicFollowing");
const artistParam = z.object({ id: LibraryId });

export const followArtist = createRoute({
  method: "put",
  path: "/api/v1/me/follows/{id}",
  operationId: "followMusicArtist",
  tags,
  summary: "Follow an artist (twice is fine)",
  request: { params: artistParam },
  responses: { 200: json(Following, "Following.") },
});
export const unfollowArtist = createRoute({
  method: "delete",
  path: "/api/v1/me/follows/{id}",
  operationId: "unfollowMusicArtist",
  tags,
  summary: "Stop following an artist",
  request: { params: artistParam },
  responses: { 200: json(Following, "Not following.") },
});
export const listFollows = createRoute({
  method: "get",
  path: "/api/v1/me/follows",
  operationId: "listMusicFollows",
  tags,
  summary: "The artists the profile follows, newest follow first",
  request: { query: pageQuery },
  responses: { 200: json(page(Card), "A page of artist cards.") },
});

// --- Playlists ----------------------------------------------------------------------------------------------------

const count = z.int().min(0).max(1_000_000);
const numberOp = z.enum(["eq", "gte", "lte"]);

/** One condition. Plays, rating and favourites are those of the profile that opens the playlist. */
export const SmartRule = z
  .discriminatedUnion("field", [
    z.object({ field: z.literal("genre"), op: z.enum(["is", "isNot"]), value: LibraryId }),
    z.object({ field: z.literal("year"), op: numberOp, value: count }),
    z.object({ field: z.literal("plays"), op: numberOp, value: count }),
    z.object({ field: z.literal("rating"), op: numberOp, value: z.int().min(0).max(5) }),
    z.object({ field: z.literal("addedAt"), op: z.enum(["inLast", "notInLast"]), value: count.min(1) }),
    z.object({ field: z.literal("favourite"), op: z.literal("is"), value: z.boolean() }),
  ])
  .openapi("MusicSmartRule", { description: "rating: an unrated track only matches lte. addedAt: days." });

export const SmartRules = z
  .object({
    match: z.enum(["all", "any"]),
    rules: z.array(SmartRule).min(1).max(20),
    sort: z.enum(["random", "addedAt", "plays", "rating", "title", "year"]).default("addedAt"),
    order: z.enum(["asc", "desc"]).default("desc"),
    limit: z.int().min(1).max(1000).default(200),
  })
  .openapi("MusicSmartRules", {
    description: "Flat, no nesting; evaluated when opened, for that profile, without dislikes and the kids filter.",
  });

export const Playlist = z
  .object({
    id: id("ls"),
    name: z.string(),
    description: z.string().nullable(),
    kind: z.enum(["plain", "smart", "imported"]).openapi({
      description:
        "imported: an .m3u / .m3u8 file in a music library, read-only (playlist.read-only), seen by whoever may see that library.",
    }),
    rules: SmartRules.nullable(),
    owner: z
      .object({ id: id("pr"), name: z.string() })
      .nullable()
      .openapi({ description: "Null for an imported playlist." }),
    shared: z.boolean().openapi({ description: "Everyone in the household may see and play it." }),
    collaborative: z.boolean().openapi({ description: "Plain only, implies shared: everyone may change its tracks." }),
    canEdit: z.boolean(),
    isOwner: z.boolean(),
    trackCount: z.int().min(0),
    durationMs: z.int().min(0),
    albumIds: z.array(z.string()).max(4).openapi({ description: "The first albums, for the cover mosaic." }),
    covers: z.array(Art).max(4).openapi({ description: "The covers of `albumIds` that have one, for the mosaic." }),
    updatedAt: time(),
  })
  .openapi("MusicPlaylist");

/** Made by the client that adds it, so a track can be in a playlist twice and an edit sent twice changes nothing. */
const ItemId = z.string().min(1).max(64);
/** A whole list fits (a long playlist or an artist added to another playlist). */
const adds = z.array(z.object({ id: ItemId, trackId: LibraryId })).max(MAX_QUEUE_ITEMS);

export const PlaylistItem = z
  .object({
    id: ItemId,
    track: Card,
    addedBy: z.object({ id: z.string(), name: z.string() }).nullable(),
    addedAt: time(),
  })
  .openapi("MusicPlaylistItem");

const pname = z.string().trim().min(1).max(120);
const description = z.string().max(1000).nullable();

export const PlaylistCreate = z
  .object({
    name: pname,
    description: description.optional(),
    kind: z.enum(["plain", "smart"]).default("plain"),
    rules: SmartRules.optional(),
    shared: z.boolean().default(false),
    collaborative: z.boolean().default(false),
    items: adds.optional(),
    from: id("ls")
      .optional()
      .openapi({ description: "Plain only: starts with the tracks of this playlist (a duplicate), before items." }),
  })
  .openapi("MusicPlaylistCreate", { description: "rules: required for smart, refused for plain." });

export const PlaylistUpdate = z
  .object({ name: pname, description, rules: SmartRules, shared: z.boolean(), collaborative: z.boolean() })
  .partial()
  .openapi("MusicPlaylistUpdate");

export const PlaylistEdit = z
  .discriminatedUnion("type", [
    z.object({ type: z.literal("add"), items: adds.min(1), afterId: ItemId.nullable().optional() }),
    z.object({ type: z.literal("remove"), ids: z.array(ItemId).min(1).max(1000) }),
    z.object({ type: z.literal("move"), id: ItemId, afterId: ItemId.nullable() }),
  ])
  .openapi("MusicPlaylistEdit", {
    description: "Ops name items by id. afterId null: at the start; absent or gone: at the end.",
  });

export const PlaylistEdited = Playlist.extend({
  repeats: z.int().min(0).openapi({ description: "Added items whose track the list already had (added again)." }),
}).openapi("MusicPlaylistEdited");

const pl = z.object({ ls: id("ls") });

export const listPlaylists = createRoute({
  method: "get",
  path: "/api/v1/me/playlists",
  operationId: "listMusicPlaylists",
  tags,
  summary: "The profile's own playlists and the household's shared ones, newest change first",
  responses: { 200: json(z.object({ items: z.array(Playlist) }), "Playlists.") },
});
export const createPlaylist = createRoute({
  method: "post",
  path: "/api/v1/me/playlists",
  operationId: "createMusicPlaylist",
  tags,
  summary: "Make a plain or smart playlist",
  request: { body: body(PlaylistCreate) },
  responses: { 201: json(Playlist, "The new playlist.") },
});
export const previewPlaylist = createRoute({
  method: "post",
  path: "/api/v1/me/playlists/preview",
  operationId: "previewMusicSmartPlaylist",
  tags,
  summary: "What smart rules match right now, before saving",
  request: { body: body(SmartRules) },
  responses: { 200: json(z.object({ total: z.int(), tracks: z.array(Card).max(50) }), "The first matches.") },
});
export const getPlaylist = createRoute({
  method: "get",
  path: "/api/v1/me/playlists/{ls}",
  operationId: "getMusicPlaylist",
  tags,
  summary: "One playlist",
  request: { params: pl },
  responses: { 200: json(Playlist, "The playlist.") },
});
export const updatePlaylist = createRoute({
  method: "patch",
  path: "/api/v1/me/playlists/{ls}",
  operationId: "updateMusicPlaylist",
  tags,
  summary: "Rename, describe, share or change the rules (owner only)",
  request: { params: pl, body: body(PlaylistUpdate) },
  responses: { 200: json(Playlist, "The playlist.") },
});
export const deletePlaylist = createRoute({
  method: "delete",
  path: "/api/v1/me/playlists/{ls}",
  operationId: "deleteMusicPlaylist",
  tags,
  summary: "Delete a playlist (owner only)",
  request: { params: pl },
  responses: noContent("Deleted."),
});
export const listPlaylistItems = createRoute({
  method: "get",
  path: "/api/v1/me/playlists/{ls}/items",
  operationId: "listMusicPlaylistItems",
  tags,
  summary: "The tracks in order; a smart playlist answers its current matches",
  request: { params: pl, query: pageQuery },
  responses: { 200: json(page(PlaylistItem), "A page of items.") },
});
export const listPlaylistTrackIds = createRoute({
  method: "get",
  path: "/api/v1/me/playlists/{ls}/ids",
  operationId: "listMusicPlaylistTrackIds",
  tags,
  summary: "All tracks of a playlist by ID, in order, for the play queue",
  request: { params: pl, query: TrackIdsQuery },
  responses: { 200: json(TrackIds, "The IDs, in the list's order.") },
});
export const editPlaylist = createRoute({
  method: "post",
  path: "/api/v1/me/playlists/{ls}/edit",
  operationId: "editMusicPlaylist",
  tags,
  summary: "Add, remove or move items (owner, or anyone when collaborative)",
  request: { params: pl, body: body(PlaylistEdit) },
  responses: { 200: json(PlaylistEdited, "The playlist after the edit.") },
});

// --- Discover: history, radio, mixes, Wrapped, charts, created for you ------------------------------------------

export const HistoryEntry = z
  .object({ track: Card, startedAt: time(), playedMs: z.int().min(0) })
  .openapi("MusicHistoryEntry");

export const listHistory = createRoute({
  method: "get",
  path: "/api/v1/me/history",
  operationId: "listMusicHistory",
  tags,
  summary: "What the profile played, newest first",
  request: { query: pageQuery },
  responses: { 200: json(page(HistoryEntry), "A page of plays.") },
});

export const listHistoryTrackIds = createRoute({
  method: "get",
  path: "/api/v1/me/history/ids",
  operationId: "listMusicHistoryTrackIds",
  tags,
  summary: "The track of every play by ID, newest first, for the play queue",
  request: { query: TrackIdsQuery },
  responses: { 200: json(TrackIds, "The IDs, in the list's order.") },
});

export const RadioSeed = z
  .union([
    z.object({ kind: z.enum(["track", "album", "artist", "genre"]), id: LibraryId }),
    z.object({ kind: z.literal("decade"), year: z.int().min(1900).max(2100).multipleOf(10) }),
    z.object({ kind: z.literal("deepCuts"), id: LibraryId.optional() }),
  ])
  .openapi("MusicRadioSeed", { description: "deepCuts: of one artist, or of the artists the profile plays." });

export const startRadio = createRoute({
  method: "post",
  path: "/api/v1/me/radio",
  operationId: "nextMusicRadio",
  tags,
  summary: "The next tracks of a radio; it never repeats inside its last 100",
  request: { body: body(z.object({ seed: RadioSeed, count: z.int().min(1).max(50).default(25) })) },
  responses: {
    200: json(
      z.object({
        seed: RadioSeed,
        name: z
          .string()
          .nullable()
          .openapi({ description: "The seed's name; null for a decade. Clients make the title." }),
        trackIds: z.array(z.string()),
        tracks: z.array(Card),
      }),
      "The next batch, in play order (fewer when the library has no more).",
    ),
  },
});

export const Mix = z
  .object({
    id: id("mx"),
    kind: z.enum(["daily", "genre", "rediscover", "new"]),
    titleParts: z
      .object({ artists: z.array(z.string()).optional(), genre: z.string().optional(), n: z.int().optional() })
      .openapi({ description: "What the client makes the title from: Daily mix n, a genre, the artists in it." }),
    albumIds: z.array(z.string()).max(4),
    trackCount: z.int().min(0),
    generatedAt: time(),
  })
  .openapi("MusicMix");

export const listMixes = createRoute({
  method: "get",
  path: "/api/v1/me/mixes",
  operationId: "listMusicMixes",
  tags,
  summary: "The profile's mixes, made anew once a day (none before 10 listens)",
  responses: { 200: json(z.object({ items: z.array(Mix) }), "Mixes.") },
});
export const getMix = createRoute({
  method: "get",
  path: "/api/v1/me/mixes/{mx}",
  operationId: "getMusicMix",
  tags,
  summary: "One mix with its tracks",
  request: { params: z.object({ mx: id("mx") }) },
  responses: { 200: json(Mix.extend({ tracks: z.array(Card) }), "The mix.") },
});

const Top = z.object({ card: Card, plays: z.int(), listenedMs: z.int() });
export const Wrapped = z
  .object({
    year: z.int(),
    listenedMs: z.int(),
    plays: z.int(),
    tracks: z.int(),
    artists: z.int(),
    albums: z.int(),
    topTracks: z
      .array(Top)
      .openapi({ description: "Up to 50, most played first: the top 5 and the full list, and the playlist." }),
    topArtists: z.array(Top).openapi({ description: "Most played first; the first is the number-one artist." }),
    newArtists: z.array(Top).openapi({
      description: "Artists first heard this year (no listen before January), most played first, up to 10.",
    }),
    peakMonth: z
      .int()
      .min(0)
      .max(11)
      .nullable()
      .openapi({ description: "Index into `months` of the month with the most listening; null without listens." }),
    topAlbums: z.array(Top),
    topGenres: z.array(z.object({ id: z.string(), name: z.string(), plays: z.int() })),
    months: z.array(z.int()).length(12).openapi({ description: "Listening time per month, January first." }),
    topDay: z.object({ date: z.string(), listenedMs: z.int() }).nullable(),
  })
  .openapi("MusicWrapped", { description: "Only plays that count as a listen count, listening time included." });

export const listWrapped = createRoute({
  method: "get",
  path: "/api/v1/me/wrapped",
  operationId: "listMusicWrappedYears",
  tags,
  summary: "The years with a Wrapped, newest first (the running year from December on)",
  responses: { 200: json(z.object({ years: z.array(z.int()) }), "Years.") },
});
export const getWrapped = createRoute({
  method: "get",
  path: "/api/v1/me/wrapped/{year}",
  operationId: "getMusicWrapped",
  tags,
  summary: "One year in numbers",
  request: { params: z.object({ year: z.coerce.number().int().min(1970).max(2100) }) },
  responses: { 200: json(Wrapped, "The year.") },
});

const Missing = z.object({ title: z.string(), artist: z.string(), recordingMbid: z.string().nullable() });
export const ChartRange = z.enum(["week", "month", "year", "all"]).openapi("MusicChartRange");

export const getChart = createRoute({
  method: "get",
  path: "/api/v1/charts",
  operationId: "getMusicChart",
  tags,
  summary: "ListenBrainz' community Top 100, with what the library has",
  request: { query: z.object({ range: ChartRange.default("week") }) },
  responses: {
    200: json(
      z.object({
        range: ChartRange,
        entries: z.array(
          z.object({
            rank: z.int(),
            title: z.string(),
            artist: z.string(),
            recordingMbid: z.string().nullable(),
            listens: z.int().nullable(),
            track: Card.nullable(),
          }),
        ),
        fetchedAt: time().nullable(),
        stale: z
          .boolean()
          .openapi({ description: "The last try to ask ListenBrainz failed; this is the kept answer." }),
      }),
      "The chart.",
    ),
  },
});
export const getArtistTop = createRoute({
  method: "get",
  path: "/api/v1/charts/artists/{id}",
  operationId: "getMusicArtistTop",
  tags,
  summary: "An artist's top tracks: the library's, by how many people listen to them, else the household's most played",
  request: {
    params: z.object({ id: LibraryId }),
    query: z.object({
      source: z
        .enum(["local"])
        .optional()
        .openapi({ description: "local: only what the household played here (the artist page's Beliebt)." }),
    }),
  },
  responses: {
    200: json(z.object({ tracks: z.array(Card), source: z.enum(["community", "local"]) }), "Top tracks."),
  },
});
export const getArtistScreen = createRoute({
  method: "get",
  path: "/api/v1/me/artists/{id}/screen",
  operationId: "getMusicArtistScreen",
  tags,
  summary: "The artist page in one answer: the artist with its discography, Beliebt and whether the profile follows",
  description: "Beliebt: the household's most played tracks of the artist (at most 5), as the profile may see them.",
  request: { params: z.object({ id: LibraryId }) },
  responses: {
    200: json(
      z.object({ artist: ArtistDetail, popular: z.array(Card), following: z.boolean() }),
      "Everything the artist page's first paint needs.",
    ),
  },
});
export const getSimilarArtists = createRoute({
  method: "get",
  path: "/api/v1/me/artists/{id}/similar",
  operationId: "getMusicSimilarArtists",
  tags,
  summary: "Artists like this one: those in the library, and those it lacks",
  description:
    "Who the same people listen to (ListenBrainz), closest first, at most 20 each. `missing` can be requested as `mbid:artist:<mbid>`; empty for a kids profile. Both empty when nobody knows the artist.",
  request: { params: z.object({ id: LibraryId }) },
  responses: {
    200: json(
      z.object({ artists: z.array(Card), missing: z.array(z.object({ mbid: z.string(), name: z.string() })) }),
      "Similar artists.",
    ),
  },
});
/** A release on a shelf of the Discover page. */
const DiscoverRelease = z
  .object({
    subject: z.string().nullable().openapi({ description: "What to request; null when `album` is the library's." }),
    name: z.string(),
    artist: z.string(),
    date: z
      .string()
      .openapi({ example: "2026-11-20", description: "A year, a month or a day; later than today: announced." }),
    posterUrl: z.string().nullable(),
    album: Card.nullable(),
  })
  .openapi("MusicDiscoverRelease");
export const DiscoverScreen = z
  .object({
    state: z.enum(["listen", "off", "ready"]).openapi({
      description: "listen: too little played or liked yet; off: the household looks nothing up (enrich.enabled).",
    }),
    releases: z.array(DiscoverRelease),
    artists: z.array(
      z.object({ mbid: z.string(), name: z.string(), artist: Card.nullable(), because: z.array(z.string()) }),
    ),
    missing: z.array(DiscoverRelease),
  })
  .openapi("MusicDiscoverScreen");
export const getDiscover = createRoute({
  method: "get",
  path: "/api/v1/me/discover",
  operationId: "getMusicDiscover",
  tags,
  summary: "The Discover page in one answer: new releases, artists the profile might like, missing albums",
  description:
    "From the artists the profile plays, likes and follows. `releases`: out in the last 90 days, newest first, then announced ones; `artists`: who the same people listen to, best first, with the artists they are like in `because` (`artist` null: the library lacks it); `missing`: studio albums the library lacks, a few of each artist. Read from what the server keeps, never from outside. A kids profile gets only what the library has.",
  responses: { 200: json(DiscoverScreen, "Everything the Discover page's first paint needs.") },
});
export const getGenreScreen = createRoute({
  method: "get",
  path: "/api/v1/me/genres/{ge}/screen",
  operationId: "getMusicGenreScreen",
  tags,
  summary: "The genre page in one answer: the genre, its most played tracks here and its artists",
  description:
    "popular: the household's most played tracks of the genre (at most 10), as the profile may see them; artists: up to 24, most albums first. Its albums: listAlbums with `genre`.",
  request: { params: z.object({ ge: mid("ge") }) },
  responses: {
    200: json(
      z.object({ genre: Genre, popular: z.array(Card), artists: z.array(Artist) }),
      "Everything the genre page's first paint needs.",
    ),
  },
});
export const playArtist = createRoute({
  method: "get",
  path: "/api/v1/me/artists/{id}/play",
  operationId: "getMusicArtistPlay",
  tags,
  summary: "What an artist's Abspielen plays: Beliebt (most played here), then the artist's radio",
  description:
    "Without local plays: the artist's discography in a random order. Dislikes and kids filtering apply; `popular` says how many leading tracks are Beliebt.",
  request: {
    params: z.object({ id: LibraryId }),
    query: z.object({ count: z.coerce.number().int().min(1).max(50).default(30) }),
  },
  responses: {
    200: json(z.object({ tracks: z.array(Card), popular: z.int().min(0) }), "Tracks in play order."),
  },
});
export const getForYou = createRoute({
  method: "get",
  path: "/api/v1/me/for-you",
  operationId: "getMusicForYou",
  tags,
  summary: "The playlists ListenBrainz made for the profile, matched to the library",
  responses: {
    200: json(
      z.object({
        connected: z.boolean(),
        playlists: z.array(
          z.object({
            id: z.string(),
            title: z.string(),
            description: z.string().nullable(),
            createdAt: time().nullable(),
            tracks: z.array(Card),
            missing: z.array(Missing),
          }),
        ),
        stale: z.boolean().optional(),
      }),
      "Created for you; connected false without a ListenBrainz account.",
    ),
  },
});

// --- Accounts (ListenBrainz, Last.fm) ----------------------------------------------------------------------------

export const Service = z.enum(["listenbrainz", "lastfm"]).openapi("MusicService");
export const Connection = z
  .object({
    service: Service,
    available: z.boolean().openapi({ description: "Last.fm needs the server's API account (LASTFM_API_KEY)." }),
    connected: z.boolean(),
    username: z.string().nullable(),
    scrobble: z.boolean(),
    pending: z.int().openapi({ description: "Listens waiting to be sent." }),
    lastSentAt: time().nullable(),
    lastError: z.string().nullable().openapi({ description: "invalid-token, unreachable or rejected." }),
  })
  .openapi("MusicConnection", { description: "The token is write-only: no answer carries it." });
const svc = z.object({ service: Service });

export const getAccount = createRoute({
  method: "get",
  path: "/api/v1/me/accounts/{service}",
  operationId: "getMusicAccount",
  tags,
  summary: "The profile's ListenBrainz or Last.fm account",
  request: { params: svc },
  responses: { 200: json(Connection, "The account.") },
});
export const connectListenBrainz = createRoute({
  method: "put",
  path: "/api/v1/me/accounts/listenbrainz",
  operationId: "connectMusicListenBrainz",
  tags,
  summary: "Connect ListenBrainz with the person's user token (checked with ListenBrainz first)",
  request: { body: body(z.object({ token: z.string().trim().min(8).max(200) })) },
  responses: { 200: json(Connection, "Connected.") },
});
export const startLastfm = createRoute({
  method: "post",
  path: "/api/v1/me/accounts/lastfm/start",
  operationId: "startMusicLastfm",
  tags,
  summary: "Where the person approves Catodi Music at Last.fm; it comes back to /settings?lastfm=<state>&token=…",
  responses: { 200: json(z.object({ url: z.url() }), "The Last.fm page.") },
});
export const finishLastfm = createRoute({
  method: "post",
  path: "/api/v1/me/accounts/lastfm/finish",
  operationId: "finishMusicLastfm",
  tags,
  summary: "Finish the Last.fm sign-in with the state and token it came back with",
  request: { body: body(z.object({ state: z.string().min(8).max(100), token: z.string().min(8).max(200) })) },
  responses: { 200: json(Connection, "Connected.") },
});
export const updateAccount = createRoute({
  method: "patch",
  path: "/api/v1/me/accounts/{service}",
  operationId: "updateMusicAccount",
  tags,
  summary: "Switch sending on or off (off drops what still waits)",
  request: { params: svc, body: body(z.object({ scrobble: z.boolean().optional() })) },
  responses: { 200: json(Connection, "The account.") },
});
export const disconnectAccount = createRoute({
  method: "delete",
  path: "/api/v1/me/accounts/{service}",
  operationId: "disconnectMusicAccount",
  tags,
  summary: "Disconnect: the token, what still waits and what was cached from it go",
  request: { params: svc },
  responses: noContent("Disconnected."),
});

export const ScrobbleStatus = z
  .object({
    services: z.array(
      z.object({
        service: Service,
        available: z.boolean(),
        profiles: z.int(),
        pending: z.int(),
        lastSentAt: time().nullable(),
        lastError: z.string().nullable().openapi({ description: "A code only, never whose." }),
      }),
    ),
  })
  .openapi("MusicScrobbleStatus");

export const getScrobbleStatus = createRoute({
  method: "get",
  path: "/api/v1/admin/scrobbling",
  operationId: "getMusicScrobbleStatus",
  tags,
  summary: "For admins: per service, how many profiles are connected, what waits, the last send",
  ...admin,
  responses: { 200: json(ScrobbleStatus, "Both services.") },
});

// --- Podcasts -----------------------------------------------------------------------------------------------------

export const Podcast = z
  .object({
    id: id("pc"),
    title: z.string(),
    author: z.string().nullable(),
    description: z.string().nullable(),
    hasArt: z.boolean(),
    artUrl: z
      .string()
      .nullable()
      .openapi({ description: "A signed `/s/…/pcart/<pc>` cover URL; null without a cover." }),
    feedUrl: z.string(),
    lastRefreshAt: time().nullable(),
    lastError: z
      .string()
      .nullable()
      .openapi({ description: "A code from the last refresh (unreachable, not_a_feed, …)." }),
    episodes: z.int(),
    unplayed: z.int(),
  })
  .openapi("MusicPodcast");

const EpisodeProgress = z.object({ positionMs: z.int().min(0), completed: z.boolean(), updatedAt: time().nullable() });
export const Episode = z
  .object({
    id: id("ep"),
    podcastId: id("pc"),
    title: z.string(),
    description: z.string().nullable(),
    publishedAt: time().nullable(),
    durationMs: z.int().nullable(),
    explicit: z.boolean(),
    state: z.enum(["remote", "queued", "downloading", "stored", "failed", "evicted"]),
    bytes: z.int().nullable(),
    progress: EpisodeProgress.nullable(),
  })
  .openapi("MusicEpisode", { description: "An episode plays only once stored: the server fetches everything." });

const pc = z.object({ pc: id("pc") });
const ep = z.object({ ep: id("ep") });

export const listPodcasts = createRoute({
  method: "get",
  path: "/api/v1/me/podcasts",
  operationId: "listMusicPodcasts",
  tags,
  summary: "The profile's podcasts by title",
  responses: {
    200: json(
      z.object({
        items: z.array(Podcast),
        enabled: z.boolean().openapi({
          description: "The setting podcasts.enabled: off, the app hides Podcasts and subscribing is refused.",
        }),
      }),
      "Podcasts.",
    ),
  },
});
export const subscribePodcast = createRoute({
  method: "post",
  path: "/api/v1/me/podcasts",
  operationId: "subscribeMusicPodcast",
  tags,
  summary: "Subscribe by feed URL; the newest episode is downloaded",
  request: { body: body(z.object({ feedUrl: z.url({ protocol: /^https?$/ }).max(2000) })) },
  responses: { 201: json(Podcast, "Subscribed.") },
});
export const getPodcast = createRoute({
  method: "get",
  path: "/api/v1/me/podcasts/{pc}",
  operationId: "getMusicPodcast",
  tags,
  summary: "One podcast",
  request: { params: pc },
  responses: { 200: json(Podcast, "The podcast.") },
});
export const unsubscribePodcast = createRoute({
  method: "delete",
  path: "/api/v1/me/podcasts/{pc}",
  operationId: "unsubscribeMusicPodcast",
  tags,
  summary: "Unsubscribe; the last one out removes the feed and its files",
  request: { params: pc },
  responses: noContent("Unsubscribed."),
});
export const refreshPodcast = createRoute({
  method: "post",
  path: "/api/v1/me/podcasts/{pc}/refresh",
  operationId: "refreshMusicPodcast",
  tags,
  summary: "Fetch the feed again now (a job)",
  request: { params: pc },
  responses: { 202: { description: "Queued." } },
});
export const listEpisodes = createRoute({
  method: "get",
  path: "/api/v1/me/podcasts/{pc}/episodes",
  operationId: "listMusicEpisodes",
  tags,
  summary: "A podcast's episodes, newest first",
  request: {
    params: pc,
    query: pageQuery.extend({
      unplayed: z
        .enum(["true", "false"])
        .optional()
        .transform((x) => x === "true"),
    }),
  },
  responses: { 200: json(page(Episode), "A page of episodes.") },
});
export const getEpisodeProgress = createRoute({
  method: "get",
  path: "/api/v1/me/episodes/{ep}/progress",
  operationId: "getMusicEpisodeProgress",
  tags,
  summary: "The profile's place in an episode (updatedAt null: none yet)",
  request: { params: ep },
  responses: { 200: json(EpisodeProgress, "The place.") },
});
export const putEpisodeProgress = createRoute({
  method: "put",
  path: "/api/v1/me/episodes/{ep}/progress",
  operationId: "putMusicEpisodeProgress",
  tags,
  summary: "Store the place; the later updatedAt wins (offline phones)",
  request: {
    params: ep,
    body: body(z.object({ positionMs: z.int().min(0), completed: z.boolean(), updatedAt: time() })),
  },
  responses: { 200: json(EpisodeProgress, "The place now.") },
});
export const downloadEpisode = createRoute({
  method: "post",
  path: "/api/v1/me/episodes/{ep}/download",
  operationId: "downloadMusicEpisode",
  tags,
  summary: "Fetch an episode onto the server (a job)",
  request: { params: ep },
  responses: { 202: { description: "Queued." } },
});
/** What an episode outside its show's page says about the show. */
const EpisodeShow = { podcast: z.string(), author: z.string().nullable(), artUrl: z.string().nullable() };
export const LatestEpisode = Episode.extend(EpisodeShow).openapi("MusicLatestEpisode");
export const latestEpisodes = createRoute({
  method: "get",
  path: "/api/v1/me/episodes",
  operationId: "listMusicLatestEpisodes",
  tags,
  summary: "Every podcast in one list: the started episodes, last heard first, then the unplayed ones, newest first",
  request: { query: pageQuery },
  responses: { 200: json(page(LatestEpisode), "A page of episodes.") },
});
export const EpisodeTrack = z
  .object({
    id: id("ep"),
    podcastId: id("pc"),
    title: z.string(),
    durationMs: z.int(),
    explicit: z.boolean(),
    ...EpisodeShow,
  })
  .openapi("MusicEpisodeTrack", { description: "An episode as a queue item: what the player shows." });
export const lookupEpisodes = createRoute({
  method: "post",
  path: "/api/v1/me/episodes/lookup",
  operationId: "lookupMusicEpisodes",
  tags,
  summary: "Queue items of episode IDs (those of the profile's podcasts, stored or not; none is fetched)",
  request: { body: body(z.object({ ids: z.array(id("ep")).max(200) })) },
  responses: { 200: json(z.object({ items: z.array(EpisodeTrack) }), "The episodes found.") },
});
export const getPodcastStorage = createRoute({
  method: "get",
  path: "/api/v1/admin/podcasts",
  operationId: "getMusicPodcastStorage",
  tags,
  summary: "For admins: the podcast storage cap, what is stored, how many feeds",
  ...admin,
  responses: {
    200: json(
      z
        .object({ capBytes: z.int(), usedBytes: z.int(), episodes: z.int(), feeds: z.int() })
        .openapi("MusicPodcastStorage"),
      "Storage.",
    ),
  },
});

// --- Requests (music side; the request routes themselves are core's) ------------------------------------------

const ReleaseGroups = z.array(
  z.object({
    subject: z.string(),
    kind: z.literal("album"),
    name: z.string(),
    year: z.int().nullable(),
    posterUrl: z.string().nullable(),
    titleId: z.string().nullable(),
  }),
);

export const artistAlbums = createRoute({
  method: "get",
  path: "/api/v1/music/artists/{artist}/albums",
  operationId: "listMusicArtistAlbums",
  tags,
  summary: "An artist's studio albums (MusicBrainz), oldest first, and how many the library lacks",
  description:
    'Behind "Alle fehlenden Alben (n)": request the artist with `releases: all`, or `new` for new albums only.',
  request: {
    params: z.object({
      artist: z.union([z.uuid(), LibraryId]).openapi({ description: "A MusicBrainz artist ID, or a library artist." }),
    }),
  },
  responses: {
    200: json(
      z.object({ items: ReleaseGroups, missing: z.int().min(0) }),
      "Albums; titleId when the library has one, `missing` counts those without. Empty for an artist MusicBrainz does not know.",
    ),
  },
});

export const recordingGroups = createRoute({
  method: "get",
  path: "/api/v1/music/recordings/{mbid}/release-groups",
  operationId: "listMusicRecordingReleaseGroups",
  tags,
  summary: "The albums a recording is on (MusicBrainz), best first, to request a missing track's album",
  request: { params: z.object({ mbid: z.uuid() }) },
  responses: {
    200: json(
      z.object({
        items: z.array(
          z.object({
            subject: z.string(),
            kind: z.literal("album"),
            name: z.string(),
            year: z.int().nullable(),
            posterUrl: z.string().nullable(),
            titleId: z.string().nullable(),
          }),
        ),
      }),
      "Release groups; titleId when the library has the album.",
    ),
  },
});

export const albumMissingTracks = createRoute({
  method: "get",
  path: "/api/v1/music/albums/{al}/missing-tracks",
  operationId: "listMusicAlbumMissingTracks",
  tags,
  summary: "The tracks MusicBrainz lists for a library album that the library lacks, to request one by one",
  description: "Empty when the album has no MusicBrainz match. music-request.musicbrainz-unreachable.",
  request: { params: z.object({ al: LibraryId }) },
  responses: {
    200: json(
      z.object({
        items: z.array(
          z.object({
            subject: z.string().openapi({ description: "For `POST /api/v1/requests` as a track." }),
            disc: z.int(),
            number: z.int(),
            name: z.string(),
            durationMs: z.int().nullable(),
          }),
        ),
      }),
      "The missing tracks, in album order.",
    ),
  },
});
