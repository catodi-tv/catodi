// video.lists (spec.md): the module. Watchlist, playlist and smart-list routes for the active profile, and the MCP
// tool `lists` (the token owner's first profile). Smart lists run through smartlists/smartlists.ts.
import { accessModule } from "@catodi/access";
import { lists as routes } from "@catodi/contract";
import { identityModule, type Me } from "@catodi/identity";
import { idPattern } from "@catodi/ids";
import { defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { eventsModule } from "@catodi/kernel/events";
import { profilesModule } from "@catodi/profiles";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { catalogModule } from "../catalog/index.ts";
import { smartErrors } from "../smartlists/smartlists.ts";
import { createLists, type Lists, listErrors, type Who } from "./lists.ts";
import * as schema from "./schema.ts";

export * from "./lists.ts";
export * from "./position.ts";
export * from "./schema.ts";

let core: (Lists & { agent(personId: string): Promise<Who> }) | undefined;
const started = () => {
  if (!core) throw new Error("video.lists has not started");
  return core;
};

const ListId = z.string().regex(idPattern("ls"));
const ListsInput = z.object({
  action: z
    .enum(["lists", "entries", "add", "remove", "move", "create", "rename", "delete"])
    .describe(
      "lists: every list; entries: a list's entries (smart lists: what matches now); add / remove / move: an entry; create: a playlist or a smart list; rename: a name or a smart list's filter; delete: a playlist or smart list.",
    ),
  list: ListId.optional().describe("The list (`ls_…` from lists). add, remove and entries without it use My list."),
  ref: z
    .string()
    .max(80)
    .optional()
    .describe(
      "add / remove / move: a title `ti_…` or `tmdb:movie:<n>` / `tmdb:tv:<n>` (My list), an item `it_…` (playlists).",
    ),
  before: z.string().max(80).nullable().optional().describe("move: the entry to put it before; null: the end."),
  kind: z.enum(["playlist", "smart"]).optional().describe("create: which kind."),
  name: z.string().trim().min(1).max(60).optional().describe("create, rename."),
  filter: routes.SmartFilter.optional().describe("create (smart), rename (smart): every field narrows."),
  cursor: z.string().optional(),
  limit: z.int().min(1).max(200).default(50),
});
type ListsInput = z.infer<typeof ListsInput>;

async function tool(input: ListsInput, personId: string) {
  const s = started();
  const who = await s.agent(personId);
  const need = <T>(v: T | undefined, field: string): T => {
    if (v === undefined) throw new Problem(kernelErrors.invalidInput, { field });
    return v;
  };
  const ls = async () => input.list ?? (await s.watchlist(who)).id;
  switch (input.action) {
    case "lists":
      return { items: await s.all(who) };
    case "entries":
      return s.entries(who, await ls(), { cursor: input.cursor, limit: input.limit });
    case "add":
      return (await s.add(who, await ls(), need(input.ref, "ref"))).entry;
    case "remove":
      await s.removeEntry(who, await ls(), need(input.ref, "ref"));
      return { removed: true };
    case "move":
      await s.move(who, need(input.list, "list"), need(input.ref, "ref"), input.before ?? null);
      return { moved: true };
    case "create":
      return s.create(who, { kind: need(input.kind, "kind"), name: need(input.name, "name"), filter: input.filter });
    case "rename":
      return s.update(who, need(input.list, "list"), { name: input.name, filter: input.filter });
    case "delete":
      await s.remove(who, need(input.list, "list"));
      return { deleted: true };
  }
}

export const listsModule = defineModule<OpenAPIHono, Lists>({
  id: "video.lists",
  needs: ["core.db", "core.events", "core.identity", "core.access", "core.profiles", "video.catalog", "video.state"],
  schema,
  errors: [...Object.values(listErrors), ...Object.values(smartErrors)],
  start: (ctx) => {
    const catalog = ctx.need(catalogModule);
    const profiles = ctx.need(profilesModule);
    const identity = ctx.need(identityModule);
    const access = ctx.need(accessModule);
    const lists = createLists({ db: ctx.need(dbModule), events: ctx.need(eventsModule), catalog });
    // An agent token's owner as a session-less Me: their libraries and first profile (as watch_state).
    const agent = async (personId: string): Promise<Who> => {
      const [person, row, all] = await Promise.all([
        identity.person(personId),
        access.get(personId),
        profiles.list(personId),
      ]);
      const first = all[0];
      if (!person || !first) throw new Problem(kernelErrors.notFound);
      const me = { ...row, person, profile: { id: first.id, kidsMaxAge: first.kidsMaxAge }, deviceId: "" };
      return { viewer: await catalog.viewer(me as unknown as Me), profileId: first.id };
    };
    core = { ...lists, agent };
    return lists;
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    const catalog = ctx.need(catalogModule);
    const profiles = ctx.need(profilesModule);
    const who = async (req: Request): Promise<Who> => {
      const me = await identity.requireMe(req);
      const [viewer, profile] = await Promise.all([catalog.viewer(me), profiles.active(me)]);
      return { viewer, profileId: profile.id };
    };
    app.openapi(routes.listLists, async (c) => c.json({ items: await started().all(await who(c.req.raw)) }, 200));
    app.openapi(routes.createList, async (c) =>
      c.json(await started().create(await who(c.req.raw), c.req.valid("json")), 201),
    );
    app.openapi(routes.updateList, async (c) =>
      c.json(await started().update(await who(c.req.raw), c.req.valid("param").ls, c.req.valid("json")), 200),
    );
    app.openapi(routes.deleteList, async (c) => {
      await started().remove(await who(c.req.raw), c.req.valid("param").ls);
      return c.body(null, 204);
    });
    app.openapi(routes.listListEntries, async (c) =>
      c.json(await started().entries(await who(c.req.raw), c.req.valid("param").ls, c.req.valid("query")), 200),
    );
    app.openapi(routes.addListEntry, async (c) => {
      const r = await started().add(await who(c.req.raw), c.req.valid("param").ls, c.req.valid("json").ref);
      return r.created ? c.json(r.entry, 201) : c.json(r.entry, 200);
    });
    app.openapi(routes.removeListEntry, async (c) => {
      const { ls, ref } = c.req.valid("param");
      await started().removeEntry(await who(c.req.raw), ls, ref);
      return c.body(null, 204);
    });
    app.openapi(routes.moveListEntry, async (c) => {
      const { ls, ref } = c.req.valid("param");
      await started().move(await who(c.req.raw), ls, ref, c.req.valid("json").before);
      return c.body(null, 204);
    });
    app.openapi(routes.getWatchlistEntry, async (c) =>
      c.json({ on: await started().onWatchlist(await who(c.req.raw), c.req.valid("param").ref) }, 200),
    );
    app.openapi(routes.putWatchlistEntry, async (c) => {
      const w = await who(c.req.raw);
      await started().add(w, (await started().watchlist(w)).id, c.req.valid("param").ref);
      return c.body(null, 204);
    });
    app.openapi(routes.deleteWatchlistEntry, async (c) => {
      const w = await who(c.req.raw);
      await started().removeEntry(w, (await started().watchlist(w)).id, c.req.valid("param").ref);
      return c.body(null, 204);
    });
  },
  mcpTools: [
    {
      name: "lists",
      description:
        "The token owner's lists (first profile): My list (titles, or tmdb:movie:<n> / tmdb:tv:<n> not in the library yet), playlists (films and episodes in order) and smart lists (a saved filter). List, read entries, add, remove, move, create, rename (or change a smart filter), delete. IDs from search_library.",
      scope: "watch",
      input: ListsInput,
      run: async (input: ListsInput, tctx) => tool(input, tctx.person),
    },
  ],
});
