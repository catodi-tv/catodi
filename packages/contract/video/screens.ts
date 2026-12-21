// video.screens (products/video/screens/spec.md): pre-resolved, compact, ETagged screens for weak TVs and the first
// paint of every client. At most 30 KB gzipped each; composed only from the other modules' handles.
import { createRoute, z } from "@hono/zod-openapi";
import { body, cid, json, lang, noContent, time } from "../core/common.ts";
import { Copy, Item, SeasonSummary, Title } from "./catalog.ts";
import { Card, Image, langList, sortTitles, TitleKind } from "./common.ts";
import { NextUp, PlayState } from "./playback.ts";

const tags = ["screens"];

/** 304 when If-None-Match matches; every screen sends an ETag. */
const notModified = { 304: { description: "Not modified (If-None-Match matched the ETag)." } };

export const Chips = z
  .object({
    langs: z.array(lang()).max(8).openapi({ description: "The chips to offer (packages/lang chip rule)." }),
    selected: z.array(lang()).openapi({ description: "On for this profile; all on means no filter." }),
  })
  .openapi("Chips");

export const PickReason = z.enum(["new", "rated", "unwatched", "continue"]).openapi("PickReason", {
  description:
    'Why the hero or spotlight shows this title, for its kicker: new "Neu" (added in the last 30 days), rated "Gut ' +
    'bewertet · noch nicht gesehen" (IMDb 7 or more), unwatched "Noch nicht gesehen", continue "Weiterschauen" ' +
    "(the newest continue-watching entry: hero slot 1 when watched in the last 3 days with a backdrop, else the " +
    "hero's last fallback).",
});

export const ContinueCard = NextUp.extend({
  art: Image.nullable().openapi({
    description: "The 16:9 art: the episode's still, else the title's backdrop, else the poster.",
  }),
  nobd: z.boolean().openapi({
    description:
      "No backdrop or still: art is the poster (or null), drawn inside the 16:9 frame (`nobd` + `inposter`).",
  }),
}).openapi("ContinueCard", { description: "Continue watching on Home; one per title, overview cut to 200." });

export const Hero = Card.extend({
  backdrop: Image.nullable(),
  logo: Image.nullable(),
  overview: z.string().max(300).nullable().openapi({ description: "Cut at a word boundary." }),
  reason: PickReason,
  /** Only with reason continue: the entry to resume ("Fortsetzen ab …") as a continue card; it leaves the row. */
  resume: z.union([ContinueCard, z.null()]),
}).openapi("Hero", {
  description:
    'resume: only with reason continue, the entry to resume ("Fortsetzen ab …") as a continue card (its art, for ' +
    "the TV's Continue row); else null.",
});

export const AddedCard = Card.extend({ addedAt: time() }).openapi("AddedCard", {
  description: "Recently added: the client groups by day (today, this week, earlier) in its own time zone.",
});

export const GenreTile = z
  .object({
    id: z.string().openapi({ description: "The genre filter of the browse screen." }),
    name: z.string().openapi({ description: "In the caller's text language." }),
    titles: z.int().min(1),
    unwatched: z.int().min(0).openapi({ description: "Titles the profile has not watched in full." }),
    /** The newest title's poster that has one. */
    poster: Image.nullable(),
  })
  .openapi("GenreTile");

export const GenrePanel = GenreTile.omit({ poster: true })
  .extend({
    cards: z.array(Card).max(20).openapi({ description: "Newest first, without the titles Home already shows above." }),
  })
  .openapi("GenrePanel", { description: "One genre in depth: its label block and a poster row." });

export const BoxSet = z
  .object({
    id: cid("co"),
    name: z.string(),
    titles: z.int().min(2).openapi({ description: "Titles of the collection the viewer may see." }),
    watched: z.int().min(0).openapi({ description: '"1 of 3 watched": titles the profile has watched in full.' }),
    yearFrom: z.int().nullable(),
    yearTo: z.int().nullable(),
    posters: z.array(Image).max(3).openapi({ description: "The first posters in collection order, for the fan." }),
  })
  .openapi("BoxSet", { description: "A collection as one card." });

/** The Home rows a person may switch off or move (SettingsHome); Weiterschauen, the hero and the genre panels stay. */
export const HomeRowKey = z
  .enum(["arrivals", "recent", "because", "genres", "collections", "trending", "tonight", "top"])
  .openapi("HomeRowKey");

export const HomeRows = z
  .object({
    rows: z
      .array(z.object({ key: HomeRowKey, on: z.boolean() }))
      .max(8)
      .openapi({ description: "Every row once, in the person's order; the server fills in rows a stored list lacks." }),
  })
  .openapi("HomeRows", {
    description: 'The active profile\'s rows; "Gerade beliebt" (trending) is off until switched on.',
  });

export const HomeScreen = z
  .object({
    chips: Chips,
    rows: z.array(HomeRowKey).openapi({
      description:
        "The rows the profile switched on, in its order. The client shows only these; `trending` is fetched by the new screen.",
    }),
    because: z
      .object({ of: z.object({ id: cid("ti"), name: z.string() }), cards: z.array(Card).max(20) })
      .nullable()
      .openapi({
        description:
          '"Weil du …  geschaut hast": the profile\'s latest watched title (one of the last five, a new one each day) and unwatched titles that share its genres, best rated first; null when nothing fits.',
      }),
    continue: z
      .array(ContinueCard)
      .max(20)
      .openapi({ description: "Weiterschauen: started, then next episodes, newest first (video.state next up)." }),
    hero: z
      .array(Hero)
      .max(3)
      .openapi({
        description:
          "The day's pick (stable per day and profile): unwatched, with a backdrop, in the viewer's languages, not in " +
          "continue, new or well rated; else unwatched in the viewer's languages; else in any language; else the " +
          "newest continue entry; else empty.",
      }),
    arrivals: z
      .array(Card)
      .max(10)
      .openapi({ description: "Titles the caller's requests brought in the last 14 days, newest first." }),
    recent: z.array(AddedCard).max(20).openapi({ description: "Recently added, newest first." }),
    landing: z
      .union([z.object({ id: cid("ti"), backdrop: Image.nullable(), overview: z.string().nullable() }), z.null()])
      .openapi({
        description:
          "With nothing to continue: the first recently added title's backdrop and overview (cut to 200), so the TV's stage for the card focus lands on is complete in the first frame; else null.",
      }),
    /** Für heute Abend: the best-rated unwatched title in the viewer's languages with a backdrop; resume null. */
    tonight: z.union([Hero, z.null()]),
    genres: z.array(GenreTile).max(24).openapi({ description: "Biggest first." }),
    top: z.array(Card).max(10).openapi({
      description:
        "Top 10 by IMDb rating in the selected chips, else the profile's audio languages, of the day's `topMode`.",
    }),
    topMode: z.object({ mode: z.enum(["all", "year", "season"]), year: z.number().int().nullable() }).openapi({
      description:
        "What `top` covers today (the same for everyone all day): all time, one release year (the last ten years drawn " +
        "more often) or this season (released in the last four months); a show counts by its last aired episode; " +
        "all time when fewer than 4 of the viewer's titles are left in it. " +
        "Clients title the row `homeTop.<mode>` with `year`.",
    }),
    genrePanels: z
      .array(GenrePanel)
      .max(2)
      .openapi({ description: "Two of the eight biggest genres, a different pair each day." }),
    collections: z.array(BoxSet).max(20).openapi({ description: "Two or more visible titles each, biggest first." }),
  })
  .openapi("HomeScreen", {
    description:
      "Home in sections; every list is in the chips' languages except continue, arrivals and collections. tonight " +
      "(Für heute Abend) is the best-rated unwatched title left in the viewer's languages, with a backdrop. Each " +
      "title shows once, filled in this order: continue, hero, arrivals, recent, tonight, top, genre panels " +
      "(genre tiles and box sets are exempt).",
  });

export const BrowseScreen = z
  .object({
    chips: Chips,
    genres: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        titles: z.int().min(1).openapi({ description: "Titles of the kind in the genre, in the chips' languages." }),
      }),
    ),
    total: z.int().min(0).openapi({ description: "Titles of the kind in the chips' languages, every genre." }),
    matches: z
      .int()
      .min(0)
      .openapi({ description: 'Titles that match the filters ("38 von 412"); equals total without filters.' }),
    items: z.array(Card),
    nextCursor: z.string().nullable(),
  })
  .openapi("BrowseScreen");

export const LanguageCoverage = z
  .object({
    lang: lang(),
    items: z.int().min(0).openapi({ description: "Items with this audio language (episodes for a series)." }),
    of: z.int().min(0),
  })
  .openapi("LanguageCoverage", { description: '"8 of 24 episodes in German"; a missing language has items 0.' });

export const TitleScreen = z
  .object({
    title: Title.omit({ seasons: true }),
    languages: z.array(LanguageCoverage).openapi({ description: "The copy switcher: DE · IT · EN." }),
    copies: z.array(Copy).openapi({ description: "Movies: the main item's copies, best first. Series: empty." }),
    seasons: z.array(
      SeasonSummary.extend({
        watched: z.int().min(0).openapi({ description: "Episodes of the season the profile watched in full." }),
      }),
    ),
    /** The biggest collection the title belongs to with two or more visible titles. */
    collection: z.union([BoxSet, z.null()]),
    season: z
      .object({
        number: z.int(),
        total: z
          .int()
          .openapi({ description: "Episodes in the season; above items' length, listSeasonItems has all." }),
        items: z.array(Item).openapi({ description: "The first 60 episodes, overviews cut to 200 characters." }),
        played: z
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
          }),
      })
      .nullable()
      .openapi({ description: "Series: the asked season, else the first regular one." }),
    defaults: z
      .object({
        copyId: cid("cp").nullable().openapi({ description: "Movies: the copy Play starts. Series: null." }),
        lang: lang()
          .nullable()
          .openapi({ description: "The language Play starts in (its row is the one shown picked)." }),
        versionId: cid("mf").nullable().openapi({
          description:
            "Movies: the version the profile picked for this title (`pickTitleVersion`), when a copy still has it; Play sends it as `versionId`. null: Automatic.",
        }),
      })
      .openapi({
        description:
          'What Play starts for the profile while no language row is tapped (video.state "Track memory" 1.): the remembered language\'s copy or, for a series, language, else the first one.',
      }),
    playState: z.union([PlayState, z.null()]).openapi({
      description: "Movies: the profile's play state of the main item (resume point, watched). Series: null.",
    }),
    nextUp: z.union([NextUp, z.null()]).openapi({
      description: "Series: the profile's next-up entry for this title (resume, else the next episode), else null.",
    }),
    onList: z.boolean().openapi({ description: "Whether the title is on the profile's watchlist (My list)." }),
  })
  .openapi("TitleScreen");

export const home = createRoute({
  method: "get",
  path: "/api/v1/screens/home",
  operationId: "getHomeScreen",
  tags,
  summary: "Home in sections for the active profile",
  request: { query: z.object({ lang: langList() }) },
  responses: { 200: json(HomeScreen, "The screen."), ...notModified },
});

export const browse = createRoute({
  method: "get",
  path: "/api/v1/screens/browse",
  operationId: "getBrowseScreen",
  tags,
  summary: "Browse movies or shows with chips and a genre filter",
  request: {
    query: z.object({
      kind: TitleKind,
      lang: langList(),
      genre: z.string().max(60).optional(),
      sort: sortTitles,
      decade: z
        .string()
        .regex(/^(2020|2010|2000|1990|older)(,(2020|2010|2000|1990|older))*$/)
        .optional()
        .openapi({ example: "2000,2010", description: "Any of these decades; older: before 1990." }),
      rating: z.coerce.number().int().min(6).max(8).optional().openapi({ description: "IMDb at least this." }),
      picture: z
        .string()
        .regex(/^(4k|hdr|dv)(,(4k|hdr|dv))*$/)
        .optional()
        .openapi({ example: "4k,hdr", description: "All of these: 4k, hdr, dv (Dolby Vision)." }),
      seen: z.enum(["unwatched", "watched"]).optional().openapi({ description: "By the active profile." }),
      cursor: z.string().optional(),
    }),
  },
  responses: { 200: json(BrowseScreen, "One page, 60 cards."), ...notModified },
});

export const titleScreen = createRoute({
  method: "get",
  path: "/api/v1/screens/title/{ti}",
  operationId: "getTitleScreen",
  tags,
  summary: "A title page: text, art, copies, seasons and one season's episodes",
  request: {
    params: z.object({ ti: cid("ti") }),
    query: z.object({ season: z.coerce.number().int().min(0).optional() }),
  },
  responses: { 200: json(TitleScreen, "The screen."), ...notModified },
});

export const homeRows = createRoute({
  method: "get",
  path: "/api/v1/me/home-rows",
  operationId: "getHomeRows",
  tags,
  summary: "The active profile's Home rows, shown or hidden, in order",
  responses: { 200: json(HomeRows, "Defaults until the person changed them.") },
});

export const putHomeRows = createRoute({
  method: "put",
  path: "/api/v1/me/home-rows",
  operationId: "putHomeRows",
  tags,
  summary: "Save the active profile's Home rows (every device and the TV read them)",
  request: { body: body(HomeRows) },
  responses: { 200: json(HomeRows, "As saved.") },
});

// --- "Neu und bald" (DeskNew) --------------------------------------------------------------------------------------

export const NewTab = z.enum(["episodes", "added", "trending", "cinema", "upcoming"]).openapi("NewTab");

export const NewEntry = z
  .object({
    kind: TitleKind,
    name: z.string(),
    year: z.int().nullable(),
    poster: Image.nullable().openapi({ description: "A title in the library." }),
    posterUrl: z.string().nullable().openapi({ description: "TMDB's poster for one the library lacks." }),
    subject: z.string().nullable().openapi({ description: "The request subject; null for library-only entries." }),
    titleId: cid("ti").nullable().openapi({ description: "In the library already: play it, never request it." }),
    date: z.string().nullable().openapi({ description: "Release date (YYYY-MM-DD) for the cinema and upcoming tabs." }),
    missingLang: lang().nullable().openapi({
      description: 'In the library, but not in the viewer\'s first language: "Auf Deutsch wünschen".',
    }),
    newEpisodes: z.int().min(0).openapi({ description: "Episodes tab: how many are new." }),
  })
  .openapi("NewEntry");

export const NewScreen = z
  .object({
    tab: NewTab,
    items: z.array(NewEntry).max(40),
    wish: z.array(z.enum(["movie", "series"])).openapi({
      description:
        "The kinds an enabled request target takes; trending, cinema and upcoming list only these (empty without them).",
    }),
  })
  .openapi("NewScreen", {
    description: "Kids profiles and servers without TMDB get no entries for trending, cinema or upcoming.",
  });

export const newScreen = createRoute({
  method: "get",
  path: "/api/v1/screens/new",
  operationId: "getNewScreen",
  tags,
  summary: '"Neu und bald": new episodes, new in Catodi, trending, in cinemas, upcoming',
  request: { query: z.object({ tab: NewTab }) },
  responses: { 200: json(NewScreen, "One tab.") },
});

// --- Watch history (SettingsHistory) ---------------------------------------------------------------------------------

export const HistoryEntry = z
  .object({
    itemId: cid("it"),
    title: Card,
    season: z.int().nullable(),
    episode: z.int().nullable().openapi({ description: "Episodes: its number in the season." }),
    at: time().openapi({ description: "The last finished play." }),
    plays: z.int().min(1),
  })
  .openapi("HistoryEntry");

export const history = createRoute({
  method: "get",
  path: "/api/v1/me/history",
  operationId: "listHistory",
  tags,
  summary: "What the active profile finished watching, newest first",
  request: { query: z.object({ cursor: z.string().optional() }) },
  responses: {
    200: json(z.object({ items: z.array(HistoryEntry).max(50), nextCursor: z.string().nullable() }), "A page of 50."),
  },
});

export const removeHistory = createRoute({
  method: "delete",
  path: "/api/v1/me/history/{it}",
  operationId: "removeHistory",
  tags,
  summary: "Take an item out of the history (its watched mark and resume point stay)",
  request: { params: z.object({ it: cid("it") }) },
  responses: noContent("Removed."),
});
