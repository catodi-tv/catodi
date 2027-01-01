// video.search (spec.md): trigram over every alias plus full-text over overviews, merged by reciprocal rank fusion
// and grouped by title.
import { accessModule } from "@catodi/access";
import { search as routes } from "@catodi/contract";
import { identityModule, type Me } from "@catodi/identity";
import { defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { z } from "zod";
import { catalogModule, type Viewer } from "../catalog/index.ts";
import { chipFilter } from "../screens/screens.ts";
import { createSearch } from "./search.ts";

export { createSearch, fold, RRF_K, rrf } from "./search.ts";

export type SearchResult = z.infer<typeof routes.SearchResult>;

export type Search = {
  search(
    viewer: Viewer,
    q: string,
    opts: { kind?: "movie" | "series"; langs: string[]; limit: number },
  ): Promise<SearchResult>;
};

type Query = { q: string; kind?: "movie" | "series"; lang?: string; limit: number };
const opts = (q: Query) => ({ kind: q.kind, langs: q.lang ? q.lang.split(",") : [], limit: q.limit });

let core: (Search & { agentViewer(personId: string): Promise<Viewer> }) | undefined;
const started = () => {
  if (!core) throw new Error("video.search has not started");
  return core;
};

export const searchModule = defineModule<OpenAPIHono, Search>({
  id: "video.search",
  needs: ["core.db", "core.identity", "core.access", "video.catalog"],
  start: (ctx) => {
    const catalog = ctx.need(catalogModule);
    const identity = ctx.need(identityModule);
    const access = ctx.need(accessModule);
    core = {
      ...createSearch({ db: ctx.need(dbModule), catalog }),
      // An agent token's owner as a session-less Me: their libraries and first profile (catalog.viewer reads both).
      async agentViewer(personId) {
        const [person, row] = await Promise.all([identity.person(personId), access.get(personId)]);
        if (!person) throw new Problem(kernelErrors.notFound);
        return catalog.viewer({ ...row, person, profile: null, deviceId: "" } as unknown as Me);
      },
    };
    return core;
  },
  routes: (app, ctx) => {
    app.openapi(routes.suggestions, async (c) => {
      const viewer = await ctx.need(catalogModule).viewer(await ctx.need(identityModule).requireMe(c.req.raw));
      // The chips come with it, so the search screen needs no Home answer for them.
      const { chips, langs } = chipFilter(await ctx.need(catalogModule).chips(viewer), c.req.valid("query").lang);
      const best = await ctx.need(catalogModule).cards(viewer, {
        langs,
        sort: "rating",
        minRating: 0,
        limit: 8,
      });
      return c.json({ popular: best.items.map((x) => x.name), chips }, 200);
    });
    app.openapi(routes.search, async (c) => {
      const viewer = await ctx.need(catalogModule).viewer(await ctx.need(identityModule).requireMe(c.req.raw));
      const q = c.req.valid("query");
      return c.json(await started().search(viewer, q.q, opts(q)), 200);
    });
  },
  mcpTools: [
    {
      name: "search_library",
      description:
        "Search the library by title and by words of the overview. Titles count in the original language, the languages of this household and as file names; in any other language only the whole title does. Returns cards grouped by title, plus how many hits are in languages outside the chosen ones. Sees what the token's owner sees (their libraries, their first profile). title_get gives a title's items and copies.",
      scope: "read",
      input: routes.search.request.query.pick({ q: true, kind: true, lang: true, limit: true }),
      run: async (input: Query, ctx) => started().search(await started().agentViewer(ctx.person), input.q, opts(input)),
    },
  ],
});
