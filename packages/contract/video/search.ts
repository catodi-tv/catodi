// video.search (products/video/search/spec.md): one search box over every alias and overview.
import { createRoute, z } from "@hono/zod-openapi";
import { json, lang } from "../core/common.ts";
import { Card, langList, TitleKind } from "./common.ts";
import { PersonSummary } from "./people.ts";
import { Chips } from "./screens.ts";

export const SearchHit = Card.extend({
  why: z
    .object({
      kind: z.enum(["title", "overview", "person"]),
      text: z.string().max(200).openapi({
        description:
          'title: the name that matched ("Deutscher Titel: Der Nachtzug"); overview: a snippet of the plot; person: the person the query names, who made or plays in it.',
      }),
    })
    .nullable()
    .openapi({ description: "Why it matched, when the card's own name does not say so." }),
}).openapi("SearchHit");

export const SearchResult = z
  .object({
    items: z.array(SearchHit).max(50).openapi({ description: "Titles in the selected languages, best first." }),
    otherLanguages: z
      .object({ count: z.int().min(0), langs: z.array(lang()) })
      .openapi({ description: 'Hits outside the chips: "3 results in other languages". Send no lang to see them.' }),
    people: z.array(PersonSummary).max(10).openapi({
      description: "People credited in the library whose name matches, best first: in the same answer as the titles.",
    }),
  })
  .openapi("SearchResult");

export const search = createRoute({
  method: "get",
  path: "/api/v1/search",
  operationId: "search",
  tags: ["search"],
  summary: "Search the library by any title in any language and by overview words",
  request: {
    query: z.object({
      q: z.string().trim().min(1).max(200),
      kind: TitleKind.optional(),
      lang: langList(),
      limit: z.coerce.number().int().min(1).max(50).default(20),
    }),
  },
  responses: { 200: json(SearchResult, "Grouped by title.") },
});

export const suggestions = createRoute({
  method: "get",
  path: "/api/v1/search/suggestions",
  operationId: "searchSuggestions",
  tags: ["search"],
  summary: "The search screen before typing: well-rated titles in the library and the language chips",
  description: "Without lang the profile's selected chips apply (as on Home); with lang, those languages.",
  request: { query: z.object({ lang: langList() }) },
  responses: {
    200: json(
      z.object({
        popular: z.array(z.string()).max(8).openapi({ description: "Names, best first." }),
        chips: Chips,
      }),
      "The empty search screen.",
    ),
  },
});
