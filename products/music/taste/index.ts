// music.taste (spec.md): favourites, ratings, dislikes and the autoplay rule, per profile. Its handle also holds the
// library port (sources.ts) every personal module reads through.
import { personal as routes } from "@catodi/contract/music";
import { identityModule } from "@catodi/identity";
import { defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { profilesModule } from "@catodi/profiles";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { libraryModule, queueIds } from "../library/index.ts";
import { compact } from "../library/mcp.ts";
import { scanModule } from "../scan/index.ts";
import { syncModule } from "../sync/index.ts";
import { createFollow, type Follow, followErrors } from "./follow.ts";
import { librarySources } from "./library.ts";
import * as schema from "./schema.ts";
import { createTaste, type TasteCore, tasteErrors } from "./taste.ts";
import { viewers } from "./viewer.ts";

export * from "./follow.ts";
export * from "./library.ts";
export * from "./schema.ts";
export * from "./sources.ts";
export * from "./taste.ts";
export * from "./viewer.ts";

type Core = TasteCore & { follow: Follow; agent(personId: string): ReturnType<ReturnType<typeof viewers>["agent"]> };
let core: Core | undefined;
const started = () => {
  if (!core) throw new Error("music.taste has not started");
  return core;
};

const TasteInput = z.object({
  action: z
    .enum(["get", "set", "favourites", "follow", "unfollow", "follows", "newFromFollowed"])
    .describe(
      "get / set: one opinion; favourites: the list of a kind; follow / unfollow: an artist (`id`); follows: the followed artists; newFromFollowed: recent albums of followed artists.",
    ),
  kind: routes.CardKind.default("artist"),
  id: z.string().min(1).max(64).optional().describe("get, set: the track, album or artist ID from the library."),
  favourite: z.boolean().optional(),
  disliked: z.boolean().optional(),
  rating: z.int().min(0).max(5).nullable().optional(),
  sort: routes.FavouriteSort.default("liked").describe("favourites: the order."),
  cursor: z.string().optional(),
  limit: z.int().min(1).max(200).default(50),
});
type TasteInput = z.infer<typeof TasteInput>;

export const tasteModule = defineModule<OpenAPIHono, TasteCore & { follow: Follow }>({
  id: "music.taste",
  needs: ["core.db", "core.identity", "core.profiles", "music.library", "music.queue", "music.scan", "music.sync"],
  schema,
  errors: [...Object.values(tasteErrors), ...Object.values(followErrors)],
  start: (ctx) => {
    const db = ctx.need(dbModule);
    const taste = createTaste({ db });
    const library = ctx.need(libraryModule);
    // What a person may see of the library: core.access' restriction, read through music.library.
    const sources = librarySources(db, library.q, async (id) => (await library.agentViewer(id)).libraries);
    taste.useSources(sources);
    ctx.need(scanModule).onChanged(sources.forget);
    // Read before anyone asks, without holding up the start: the day's first mixes and radio waited for it.
    sources.tracks().catch(() => {});
    const follow = createFollow({ db, sources: taste.sources });
    // Offline changes (music.sync's outbox) land on the session's active profile, the newer change per part winning.
    const profiles = ctx.need(profilesModule);
    ctx.need(syncModule).useTaste(async (me, item) => {
      const p = await profiles.active(me);
      const v = { personId: me.person.id, profileId: p.id, kids: p.kidsMaxAge !== null };
      try {
        const write = await taste.offline(v, item.ref.kind, item.ref.id, item.change, new Date(item.at));
        return async (tx) => ({ status: await write(tx), code: null });
      } catch (e) {
        if (!(e instanceof Problem)) throw e;
        const { code } = e.def;
        return async () => ({ status: "rejected", code });
      }
    });
    core = { ...taste, follow, agent: viewers(ctx.need(identityModule), ctx.need(profilesModule)).agent };
    return { ...taste, follow };
  },
  routes: (app, ctx) => {
    const who = viewers(ctx.need(identityModule), ctx.need(profilesModule));
    app.openapi(routes.setTaste, async (c) => {
      const { kind, id } = c.req.valid("param");
      return c.json(await started().set(await who.of(c.req.raw), kind, id, c.req.valid("json")), 200);
    });
    app.openapi(routes.lookupTaste, async (c) =>
      c.json({ items: await started().lookup(await who.of(c.req.raw), c.req.valid("json").refs) }, 200),
    );
    app.openapi(routes.listFavourites, async (c) =>
      c.json(await started().favourites(await who.of(c.req.raw), c.req.valid("param").kind, c.req.valid("query")), 200),
    );
    app.openapi(routes.listFavouriteTrackIds, async (c) => {
      const p = c.req.valid("query");
      return c.json(queueIds(await started().favouriteTrackIds(await who.of(c.req.raw), p.sort), p), 200);
    });
    app.openapi(routes.autoplay, async (c) =>
      c.json({ trackIds: await started().autoplay(await who.of(c.req.raw), c.req.valid("json").trackIds) }, 200),
    );
    app.openapi(routes.followArtist, async (c) =>
      c.json(await started().follow.follow(await who.of(c.req.raw), c.req.valid("param").id), 200),
    );
    app.openapi(routes.unfollowArtist, async (c) =>
      c.json(await started().follow.unfollow(await who.of(c.req.raw), c.req.valid("param").id), 200),
    );
    app.openapi(routes.listFollows, async (c) =>
      c.json(await started().follow.list(await who.of(c.req.raw), c.req.valid("query")), 200),
    );
    app.openapi(routes.newFromFollowed, async (c) =>
      c.json(await started().follow.newFrom(await who.of(c.req.raw), c.req.valid("query").limit), 200),
    );
  },
  mcpTools: [
    {
      name: "music_taste",
      description:
        "The token owner's music taste (their first profile): follow or unfollow artists, list who they follow and the recent albums of those artists, read or set favourite, dislike and a 0-5 rating of a track, album or artist (favourite and disliked exclude each other), or list their favourites of a kind (newest liked, most played, newest release or A–Z). A dislike keeps it out of shuffle, radio and mixes. IDs come from the library tools.",
      scope: "watch",
      input: TasteInput,
      run: async (input: TasteInput, tctx) => {
        const s = started();
        const v = await s.agent(tctx.person);
        if (input.action === "follows") return s.follow.list(v, input);
        if (input.action === "newFromFollowed") return compact(await s.follow.newFrom(v, Math.min(input.limit, 50)));
        if (input.action === "follow" || input.action === "unfollow") {
          if (!input.id) throw new Problem(kernelErrors.invalidInput, { field: "id" });
          return input.action === "follow" ? s.follow.follow(v, input.id) : s.follow.unfollow(v, input.id);
        }
        if (input.action === "favourites") return compact(await s.favourites(v, input.kind, input));
        if (!input.id) throw new Problem(kernelErrors.invalidInput, { field: "id" });
        if (input.action === "get") return s.read(v, input.kind, input.id);
        const { favourite, disliked, rating } = input;
        return s.set(v, input.kind, input.id, { favourite, disliked, rating });
      },
    },
  ],
});
