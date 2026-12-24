// video.discover (products/video/discover/spec.md): films and series beyond the library: rows, a filtered list and the
// details page of a title the library may lack. TMDB's lists and details; IMDb's score where Catodi has it.
import { createRoute, z } from "@hono/zod-openapi";
import { cid, json, lang } from "../core/common.ts";
import { Subject } from "../core/requests.ts";
import { Image, Rating, TitleKind } from "./common.ts";
import { CrewJob } from "./people.ts";

const tags = ["discover"];
const day = () => z.iso.date();

/** What the lists are made of; anime: Japanese animated series. */
export const DiscoverType = z.enum(["movie", "series", "anime"]).openapi("DiscoverType");

export const Score = z.object({ value: z.number().min(0).max(10), source: z.enum(["imdb", "tmdb"]) }).openapi("Score", {
  description: "IMDb's average where Catodi has it, else TMDB's with enough votes. Clients name the source for tmdb.",
});

export const DiscoverCard = z
  .object({
    subject: Subject.nullable().openapi({ example: "tmdb:movie:603", description: "Null in the library's own rows." }),
    kind: TitleKind,
    name: z.string(),
    year: z.int().nullable(),
    poster: Image.nullable().openapi({ description: "A title in the library: its own poster." }),
    posterUrl: z.string().nullable().openapi({ description: "TMDB's poster, when the library lacks the title." }),
    titleId: cid("ti").nullable().openapi({ description: "In the viewer's library: open the title page." }),
    missingLang: lang().nullable().openapi({ description: "In the library, but not in the viewer's first language." }),
    date: day().nullable().openapi({ description: "The date its row or filter is about (cinema, home, first aired)." }),
    score: Score.nullable(),
    newEpisodes: z.int().min(0).openapi({ description: "Row episodes: how many are new; else 0." }),
  })
  .openapi("DiscoverCard");

export const DiscoverRowKey = z
  .enum(["episodes", "added", "home", "anime", "series", "trending", "cinema", "soon"])
  .openapi("DiscoverRowKey", {
    description:
      "episodes: new episodes of the profile's series; added: new in Catodi; home: films out to watch at home; anime " +
      "and series: this season's best scored; trending; cinema: films in cinemas and not at home yet; soon: films to come.",
  });

export const DiscoverScreen = z
  .object({
    rows: z
      .array(z.object({ key: DiscoverRowKey, items: z.array(DiscoverCard).min(1).max(20) }))
      .openapi({ description: "In display order; empty rows are left out." }),
    types: z.array(DiscoverType).openapi({
      description:
        "What can be explored: the kinds an enabled request target takes (series brings anime). Empty for a kids " +
        "profile or without TMDB or a target: only episodes and added show.",
    }),
  })
  .openapi("DiscoverScreen");

export const discoverScreen = createRoute({
  method: "get",
  path: "/api/v1/screens/discover",
  operationId: "getDiscoverScreen",
  tags,
  summary: "Discover: rows of what is new, at home, in cinemas and to come",
  responses: {
    200: json(DiscoverScreen, "The screen."),
    304: { description: "Not modified (If-None-Match matched the ETag)." },
  },
});

const ids = () =>
  z
    .string()
    .regex(/^\d{1,9}(,\d{1,9}){0,9}$/)
    .optional();

export const DiscoverFilter = z.object({
  type: DiscoverType,
  when: z.enum(["month", "season", "year", "2020", "2010", "2000", "1990", "older"]).optional().openapi({
    description: "Released (a series: first aired; season: on air) this month, season or year, or in a decade.",
  }),
  out: z.enum(["home", "cinema", "soon"]).optional().openapi({
    description:
      "home: out to watch at home in the viewer's country; cinema: films, not at home yet; soon: not out yet.",
  }),
  score: z.coerce.number().int().min(6).max(8).optional().openapi({
    description: "IMDb at least this. A title without an IMDb score is left out.",
  }),
  genre: ids().openapi({ description: "TMDB genre IDs of `genres`, comma separated: all of them." }),
  tag: ids().openapi({ description: "TMDB keyword IDs (`searchDiscoverTags`), comma separated: all of them." }),
  original: lang().optional().openapi({ description: "Original language." }),
  hideOwned: z.enum(["1"]).optional().openapi({ description: "Leaves out what the viewer's library has." }),
  sort: z.enum(["popular", "newest", "score"]).default("popular"),
  cursor: z.string().max(20).optional(),
});

export const Named = z.object({ id: z.int(), name: z.string() }).openapi("DiscoverNamed");

export const DiscoverList = z
  .object({
    items: z.array(DiscoverCard).max(40),
    nextCursor: z.string().nullable(),
    genres: z.array(Named).openapi({ description: "The type's genres in the viewer's language." }),
  })
  .openapi("DiscoverList");

export const listDiscover = createRoute({
  method: "get",
  path: "/api/v1/discover",
  operationId: "listDiscover",
  tags,
  summary: "Films, series or anime by release, availability, score, genre, tag and original language",
  request: { query: DiscoverFilter },
  responses: { 200: json(DiscoverList, "One page. A strict filter may answer few items and still a nextCursor.") },
});

export const searchTags = createRoute({
  method: "get",
  path: "/api/v1/discover/tags",
  operationId: "searchDiscoverTags",
  tags,
  summary: "Tags (TMDB keywords, English) by name",
  request: { query: z.object({ q: z.string().trim().min(1).max(80) }) },
  responses: { 200: json(z.object({ items: z.array(Named).max(20) }), "Best match first.") },
});

export const SubjectScreen = z
  .object({
    subject: Subject,
    kind: TitleKind,
    anime: z.boolean(),
    titleId: cid("ti")
      .nullable()
      .openapi({ description: "In the viewer's library: clients open the title page instead." }),
    name: z.string(),
    originalName: z.string().nullable().openapi({ description: "null: the same as name." }),
    year: z.int().nullable(),
    tagline: z.string().nullable(),
    overview: z.string().nullable(),
    posterUrl: z.string().nullable(),
    backdropUrl: z.string().nullable(),
    genres: z.array(Named),
    tags: z.array(Named).max(20),
    originalLang: lang().nullable(),
    runtimeMin: z.int().min(1).nullable().openapi({ description: "A film's length, or a series' usual episode." }),
    certification: z.string().nullable().openapi({ description: "In the viewer's country." }),
    imdb: Rating.nullable(),
    tmdb: Rating.nullable().openapi({ description: "TMDB's average and votes; clients name the source." }),
    dates: z.object({
      cinema: day().nullable(),
      home: day()
        .nullable()
        .openapi({ description: "Films: digital or disc, whichever is first, in the viewer's country." }),
      homeCountry: z
        .string()
        .length(2)
        .nullable()
        .openapi({ description: "Set when `home` is another country's date." }),
      firstAired: day().nullable(),
      lastAired: day().nullable(),
      next: z
        .object({ date: day(), season: z.int().min(0), episode: z.int().min(0) })
        .nullable()
        .openapi({ description: "Series: the next episode." }),
    }),
    status: z.enum(["released", "upcoming", "running", "ended"]).nullable(),
    seasons: z.int().min(0).nullable(),
    episodes: z.int().min(0).nullable(),
    trailerUrl: z.url().nullable().openapi({ description: "A YouTube page, opened outside the app." }),
    crew: z
      .array(z.object({ id: z.string(), name: z.string(), job: CrewJob, photoUrl: z.string().nullable() }))
      .max(12),
    cast: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          character: z.string().nullable(),
          photoUrl: z.string().nullable(),
        }),
      )
      .max(20)
      .openapi({ description: "`id` opens `getPerson`: pe_… for someone in the library, else tmdb-<number>." }),
    similar: z.array(DiscoverCard).max(20),
    requestable: z.boolean().openapi({ description: "An enabled request target takes this kind." }),
  })
  .openapi("SubjectScreen");

export const subjectScreen = createRoute({
  method: "get",
  path: "/api/v1/screens/subject",
  operationId: "getSubjectScreen",
  tags,
  summary: "The details page of a film or series the library may lack",
  request: { query: z.object({ subject: Subject }) },
  responses: {
    200: json(SubjectScreen, "The screen."),
    304: { description: "Not modified (If-None-Match matched the ETag)." },
  },
});
