// video.catalog and video.match (products/video/catalog/spec.md, products/video/match/spec.md): titles, seasons,
// items, copies and versions for viewers; identify, fix and refresh for admins.
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, cid, id, json, lang, page, pageQuery, time } from "../core/common.ts";
import { MediaVersion } from "../core/files.ts";
import { Card, Image, langList, Rating, sortTitles, TitleKind } from "./common.ts";
import { CrewMember } from "./people.ts";

const tags = ["titles"];

export const ExternalIds = z
  .object({ tmdb: z.int().nullable(), imdb: z.string().nullable(), tvdb: z.int().nullable() })
  .openapi("ExternalIds");

export const SeasonSummary = z
  .object({
    id: cid("se"),
    number: z.int().min(0).openapi({ description: "0 holds the specials." }),
    name: z.string(),
    poster: Image.nullable(),
    episodes: z.int().min(0).openapi({ description: "Episodes with a file." }),
    totalEpisodes: z.int().min(0).nullable().openapi({ description: "Known from TMDB; null when unmatched." }),
    airDate: z.iso
      .date()
      .nullable()
      .openapi({ description: "When TMDB says the season starts; a future date: announced." }),
    langs: z.array(lang()),
  })
  .openapi("SeasonSummary");

export const CastMember = z
  .object({ id: cid("pe"), name: z.string(), character: z.string().nullable(), photo: Image.nullable() })
  .openapi("CastMember");

export const Title = z
  .object({
    id: cid("ti"),
    kind: TitleKind,
    name: z.string(),
    originalName: z.string().nullable(),
    textLanguage: lang().nullable().openapi({ description: "The language name, overview and tagline are in." }),
    originalLanguage: lang().nullable(),
    year: z.int().nullable(),
    overview: z.string().nullable(),
    tagline: z.string().nullable(),
    genres: z.array(z.string()),
    certification: z.string().nullable().openapi({ description: "For the server's country, e.g. FSK 12." }),
    runtimeMs: z.int().nullable().openapi({ description: "Movies: the main item's runtime." }),
    poster: Image.nullable(),
    backdrop: Image.nullable(),
    logo: Image.nullable(),
    langs: z.array(lang()).openapi({ description: "Every audio language the title has, the caller's first." }),
    externalIds: ExternalIds,
    matched: z.boolean().openapi({ description: "false: known by its file name only (no TMDB match)." }),
    seasons: z.array(SeasonSummary).openapi({ description: "Series only; empty for a movie." }),
    cast: z.array(CastMember).max(20),
    crew: z.array(CrewMember).max(20),
    imdbRating: Rating.nullable().openapi({ description: "video.ratings; null: none or under 10 votes." }),
    addedAt: time(),
  })
  .openapi("Title");

export const Item = z
  .object({
    id: cid("it"),
    kind: z.enum(["movie", "episode", "extra"]),
    titleId: cid("ti"),
    season: z.int().nullable(),
    number: z.int().nullable().openapi({ description: "Episode number within the season." }),
    name: z.string(),
    overview: z.string().nullable(),
    airDate: z.iso.date().nullable(),
    runtimeMs: z.int().nullable(),
    still: Image.nullable(),
    langs: z.array(lang()),
    joinedTo: cid("it")
      .nullable()
      .openapi({ description: "Part of a multi-episode file: the episode whose versions also hold this one." }),
    available: z.boolean().openapi({ description: "Has at least one file on disk." }),
  })
  .openapi("Item");

/** A file as the title pages see it (C1-8): its file system details (`path`, `folder`) for admins only. */
export const CopyVersion = MediaVersion.extend({
  path: z.string().nullable().openapi({ description: "Relative to its library folder; null for a non-admin." }),
  folder: z.string().nullable().openapi({
    description:
      "Its library folder relative to the media root (`movies/it`); null for a non-admin, or when no folder holds it any more.",
  }),
}).openapi("CopyVersion");

export const Copy = z
  .object({
    id: cid("cp"),
    itemId: cid("it"),
    edition: z.string().nullable(),
    audioLanguage: lang().nullable().openapi({ description: "null: untagged audio in a library without a language." }),
    subtitleLanguages: z.array(lang()),
    versions: z.array(CopyVersion).openapi({ description: "Every file that holds this copy, best first." }),
  })
  .openapi("Copy");

/** The active profile's play state per episode, on the title screen and with a whole season. */
export const EpisodesPlayed = z
  .array(
    z.object({
      itemId: cid("it"),
      watched: z.boolean(),
      positionMs: z.int().min(0),
      durationMs: z.int().min(0).nullable(),
    }),
  )
  .openapi({
    description: "The profile's play state of those episodes it started or watched; the others are unplayed.",
  });

const ti = z.object({ ti: cid("ti") });

export const listTitles = createRoute({
  method: "get",
  path: "/api/v1/titles",
  operationId: "listTitles",
  tags,
  summary: "Titles the caller may see, as cards",
  request: {
    query: pageQuery.extend({
      kind: TitleKind.optional(),
      lang: langList(),
      library: id("lb").optional(),
      genre: z.string().max(60).optional(),
      sort: sortTitles,
    }),
  },
  responses: { 200: json(page(Card), "One page of cards.") },
});

export const getTitle = createRoute({
  method: "get",
  path: "/api/v1/titles/{ti}",
  operationId: "getTitle",
  tags,
  summary: "A title with its text resolved for the caller",
  request: { params: ti },
  responses: { 200: json(Title, "The title.") },
});

export const listSeasonItems = createRoute({
  method: "get",
  path: "/api/v1/titles/{ti}/seasons/{n}/items",
  operationId: "listSeasonItems",
  tags,
  summary: "The episodes of one season, by number, with the ones TMDB knows but no file holds",
  request: { params: ti.extend({ n: z.coerce.number().int().min(0).max(9999) }) },
  responses: { 200: json(z.object({ items: z.array(Item), played: EpisodesPlayed }), "The episodes.") },
});

export const listCopies = createRoute({
  method: "get",
  path: "/api/v1/items/{it}/copies",
  operationId: "listCopies",
  tags,
  summary: "The item's copies (edition × audio language) with their versions",
  request: { params: z.object({ it: cid("it") }) },
  responses: { 200: json(z.object({ items: z.array(Copy) }), "The copies, the caller's best first.") },
});

export const getVersion = createRoute({
  method: "get",
  path: "/api/v1/versions/{mf}",
  operationId: "getMediaVersion",
  tags,
  summary: "One file: codecs, HDR, streams",
  request: { params: z.object({ mf: cid("mf") }) },
  responses: { 200: json(CopyVersion, "The version.") },
});

// --- Admin: identify, fix, refresh (video.match) ---------------------------------------------------------------

export const Unmatched = z
  .object({
    title: Card,
    libraryId: id("lb"),
    path: z.string().openapi({ description: "One of its files, relative to the library folder." }),
    files: z.int().min(1),
    parsedName: z.string().nullable(),
    parsedYear: z.int().nullable(),
  })
  .openapi("Unmatched");

export const Candidate = z
  .object({
    tmdb: z.object({ kind: z.enum(["movie", "tv"]), id: z.int().min(1) }),
    name: z.string(),
    originalName: z.string().nullable(),
    year: z.int().nullable(),
    overview: z.string().nullable(),
    posterUrl: z.string().nullable().openapi({ description: "TMDB's own image URL (admins only)." }),
    score: z.number().min(0).max(1),
    inLibrary: cid("ti").nullable().openapi({ description: "A title that already has this match." }),
  })
  .openapi("Candidate");

export const TextField = z.enum(["name", "sortName", "overview", "tagline"]).openapi("TextField");

export const TitleEdit = z
  .object({
    language: lang().openapi({ description: "The language the text is in." }),
    name: z.string().trim().min(1).max(300).optional(),
    sortName: z.string().trim().min(1).max(300).optional(),
    overview: z.string().trim().max(5000).optional(),
    tagline: z.string().trim().max(300).optional(),
    unlock: z
      .array(TextField)
      .optional()
      .openapi({ description: "Fields to give back to TMDB; the next refresh fills them again." }),
  })
  .openapi("TitleEdit");

export const listUnmatchedTitles = createRoute({
  method: "get",
  path: "/api/v1/unmatched-titles",
  operationId: "listUnmatchedTitles",
  tags,
  summary: "Titles known by their file names only, for identify",
  request: { query: pageQuery.extend({ library: id("lb").optional() }) },
  responses: { 200: json(page(Unmatched), "Newest first.") },
  ...admin,
});

export const findMatchCandidates = createRoute({
  method: "get",
  path: "/api/v1/titles/{ti}/candidates",
  operationId: "findMatchCandidates",
  tags,
  summary: "TMDB titles this one could be; the parsed name and year unless q and year are given",
  request: {
    params: ti,
    query: z.object({ q: z.string().trim().min(1).max(200).optional(), year: z.coerce.number().int().optional() }),
  },
  responses: { 200: json(z.object({ items: z.array(Candidate).max(20) }), "Best first.") },
  ...admin,
});

export const identifyTitle = createRoute({
  method: "post",
  path: "/api/v1/titles/{ti}/identify",
  operationId: "identifyTitle",
  tags,
  summary: "Match a title to a TMDB movie or show by hand; locks the match against later automatic changes",
  request: { params: ti, body: body(z.object({ tmdb: Candidate.shape.tmdb })) },
  responses: {
    200: json(Title, "The title after the match; another title's ID when that one already had the match."),
  },
  ...admin,
});

export const editTitle = createRoute({
  method: "patch",
  path: "/api/v1/titles/{ti}",
  operationId: "editTitle",
  tags,
  summary: "Fix a title's text in one language; changed fields are locked against refreshes",
  request: { params: ti, body: body(TitleEdit) },
  responses: { 200: json(Title, "The title after the change.") },
  ...admin,
});

export const fixEpisode = createRoute({
  method: "put",
  path: "/api/v1/versions/{mf}/episode",
  operationId: "fixEpisode",
  tags,
  summary: "Put one file of a series on another season and episode of its title (a file on the wrong number)",
  request: {
    params: z.object({ mf: cid("mf") }),
    body: body(z.object({ season: z.int().min(0).max(9999), episode: z.int().min(1).max(99999) })),
  },
  responses: { 200: json(z.object({ titleId: cid("ti"), itemId: cid("it") }), "Where the file is now.") },
  ...admin,
});

export const refreshTitle = createRoute({
  method: "post",
  path: "/api/v1/titles/{ti}/refresh",
  operationId: "refreshTitle",
  tags,
  summary: "Fetch a title's metadata and images again (a job); locked fields stay",
  request: { params: ti },
  responses: { 202: json(z.object({ jobId: id("jb") }), "The queued refresh.") },
  ...admin,
});
