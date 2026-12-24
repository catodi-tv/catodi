// video.discover (spec.md): films and series beyond the library, from TMDB's lists and details.
import { accessModule } from "@catodi/access";
import { discover as routes } from "@catodi/contract";
import { identityModule, type Me } from "@catodi/identity";
import { defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { requestsModule } from "@catodi/requests";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { catalogModule, type Viewer } from "../catalog/index.ts";
import { deviceClass } from "../screens/index.ts";
import { seriesWithNewEpisodes } from "../state/counts.ts";
import { createDiscover, type Discover } from "./lists.ts";
import * as schema from "./schema.ts";
import { createSubjects } from "./subject.ts";

let core:
  | (Discover & { subject: ReturnType<typeof createSubjects>; agent(personId: string): Promise<Viewer> })
  | undefined;
const started = () => {
  if (!core) throw new Error("video.discover has not started");
  return core;
};

const ToolInput = routes.DiscoverFilter.extend({
  findTags: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe("English words: answers matching tags with the IDs `tag` takes, instead of titles."),
  details: routes.subjectScreen.request.query.shape.subject
    .optional()
    .describe("A subject from the list: answers its details page (dates, people, scores, trailer), instead of titles."),
});

export const discoverModule = defineModule<OpenAPIHono>({
  id: "video.discover",
  needs: ["core.db", "core.identity", "core.access", "core.requests", "video.catalog", "video.screens"],
  schema,
  start: (ctx) => {
    const catalog = ctx.need(catalogModule);
    const db = ctx.need(dbModule).db;
    const { wishKinds } = ctx.need(requestsModule);
    const discover = createDiscover({
      db,
      catalog,
      wishKinds,
      newEpisodes: (profileId) => seriesWithNewEpisodes(db, profileId),
    });
    core = {
      ...discover,
      subject: createSubjects({
        db,
        catalog,
        cards: discover.cards,
        wishKinds,
      }),
      // An agent token's owner as a session-less Me: their libraries and first profile (as search_library).
      async agent(personId) {
        const [person, row] = await Promise.all([
          ctx.need(identityModule).person(personId),
          ctx.need(accessModule).get(personId),
        ]);
        if (!person) throw new Problem(kernelErrors.notFound);
        return catalog.viewer({ ...row, person, profile: null, deviceId: "" } as unknown as Me);
      },
    };
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    const viewer = async (req: Request) =>
      ctx
        .need(catalogModule)
        .viewer(await identity.requireMe(req), deviceClass(req.headers.get("user-agent") ?? undefined));
    app.openapi(routes.discoverScreen, async (c) => c.json(await started().screen(await viewer(c.req.raw)), 200));
    app.openapi(routes.listDiscover, async (c) =>
      c.json(await started().list(await viewer(c.req.raw), c.req.valid("query")), 200),
    );
    app.openapi(routes.searchTags, async (c) =>
      c.json({ items: await started().tags(await viewer(c.req.raw), c.req.valid("query").q) }, 200),
    );
    app.openapi(routes.subjectScreen, async (c) =>
      c.json(await started().subject(await viewer(c.req.raw), c.req.valid("query").subject), 200),
    );
  },
  mcpTools: [
    {
      name: "discover",
      description:
        "Films, series or anime beyond the library, by release, availability, IMDb score, genre, tag and original language: name, year, date, score, titleId when the token's owner has it, and the subject request_find and request_create take. The answer's genres are the IDs `genre` takes; findTags looks up those of `tag`; details answers one title's page. nextCursor goes on, also after a short page. Empty for a kids profile and for kinds no request target takes.",
      scope: "read",
      input: ToolInput,
      run: async ({ findTags, details, ...q }: z.infer<typeof ToolInput>, tctx) => {
        const v = await started().agent(tctx.person);
        if (details) return started().subject(v, details);
        return findTags ? { tags: await started().tags(v, findTags) } : started().list(v, q);
      },
    },
  ],
});
