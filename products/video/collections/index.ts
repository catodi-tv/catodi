// video.collections (spec.md): the module. Collection routes for every viewer, manual-collection routes for people
// with the manage-collections flag, and the MCP tools `collections` and `collection_manage`.
import { accessModule, type Subject } from "@catodi/access";
import { auditModule } from "@catodi/audit";
import { lists as routes } from "@catodi/contract";
import { filesModule } from "@catodi/files";
import { identityModule, type Me } from "@catodi/identity";
import { idPattern } from "@catodi/ids";
import { defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { eventsModule } from "@catodi/kernel/events";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { catalogModule, type Viewer } from "../catalog/index.ts";
import { type Collections, collectionErrors, createCollections } from "./collections.ts";

export * from "./collections.ts";

type Caller = { viewer: Viewer; manager: boolean };
let core: (Collections & { agent(personId: string): Promise<Caller> }) | undefined;
const started = () => {
  if (!core) throw new Error("video.collections has not started");
  return core;
};

const co = z.string().regex(idPattern("co"));
const ti = z.string().regex(idPattern("ti"));

const ReadInput = z.object({
  action: z.enum(["list", "get"]).describe("list: collections by name; get: one with its titles in order."),
  collection: co.optional().describe("get: the collection (`co_…` from list)."),
  cursor: z.string().optional(),
  limit: z.int().min(1).max(200).default(50),
});
type ReadInput = z.infer<typeof ReadInput>;

const ManageInput = z.object({
  action: z.enum(["create", "rename", "delete", "add", "remove", "move"]),
  collection: co.optional().describe("Every action but create: a manual collection (`co_…`)."),
  name: z.string().trim().min(1).max(80).optional().describe("create, rename."),
  title: ti.optional().describe("add, remove, move: a title (`ti_…` from search_library)."),
  before: ti.nullable().optional().describe("move: the title to put it before; null: the end."),
});
type ManageInput = z.infer<typeof ManageInput>;

const need = <T>(v: T | undefined, field: string): T => {
  if (v === undefined) throw new Problem(kernelErrors.invalidInput, { field });
  return v;
};

async function manage(input: ManageInput, person: string, actor: string) {
  const s = started();
  const { viewer, manager } = await s.agent(person);
  const by = { actor, manager };
  if (input.action === "create") return s.create(viewer, by, need(input.name, "name"));
  const c = need(input.collection, "collection");
  switch (input.action) {
    case "rename":
      return s.rename(viewer, by, c, need(input.name, "name"));
    case "delete":
      await s.remove(by, c);
      return { deleted: true };
    case "add":
      await s.add(viewer, by, c, need(input.title, "title"));
      break;
    case "remove":
      await s.removeTitle(by, c, need(input.title, "title"));
      break;
    case "move":
      await s.move(by, c, need(input.title, "title"), input.before ?? null);
      break;
  }
  return s.get(viewer, c);
}

export const collectionsModule = defineModule<OpenAPIHono, Collections>({
  id: "video.collections",
  needs: ["core.db", "core.events", "core.audit", "core.identity", "core.access", "core.files", "video.catalog"],
  errors: Object.values(collectionErrors),
  start: (ctx) => {
    const catalog = ctx.need(catalogModule);
    const identity = ctx.need(identityModule);
    const access = ctx.need(accessModule);
    const collections = createCollections({
      db: ctx.need(dbModule),
      events: ctx.need(eventsModule),
      audit: ctx.need(auditModule),
      files: ctx.need(filesModule),
      catalog,
    });
    // An agent token's owner as a session-less Me (as search_library): their libraries, flags and first profile.
    const agent = async (personId: string): Promise<Caller> => {
      const [person, row] = await Promise.all([identity.person(personId), access.get(personId)]);
      if (!person) throw new Problem(kernelErrors.notFound);
      const me = { ...row, person, profile: null, deviceId: "" };
      return {
        viewer: await catalog.viewer(me as unknown as Me),
        manager: access.can(me as Subject, "collections.manage"),
      };
    };
    core = { ...collections, agent };
    return collections;
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    const catalog = ctx.need(catalogModule);
    const access = ctx.need(accessModule);
    const caller = async (req: Request) => {
      const me = await identity.requireMe(req);
      return { me, viewer: await catalog.viewer(me), manager: access.can(me, "collections.manage") };
    };
    const manager = async (req: Request) => {
      const c = await caller(req);
      return { viewer: c.viewer, by: { actor: c.me.person.id, manager: c.manager } };
    };
    app.openapi(routes.listCollections, async (c) => {
      const { me, viewer, manager: m } = await caller(c.req.raw);
      return c.json(await started().list(viewer, m, c.req.valid("query"), me.profile?.id ?? null), 200);
    });
    app.openapi(routes.getCollection, async (c) => {
      const { me, viewer } = await caller(c.req.raw);
      return c.json(await started().get(viewer, c.req.valid("param").co, me.profile?.id ?? null), 200);
    });
    app.openapi(routes.createCollection, async (c) => {
      const m = await manager(c.req.raw);
      return c.json(await started().create(m.viewer, m.by, c.req.valid("json").name), 201);
    });
    app.openapi(routes.updateCollection, async (c) => {
      const m = await manager(c.req.raw);
      return c.json(await started().rename(m.viewer, m.by, c.req.valid("param").co, c.req.valid("json").name), 200);
    });
    app.openapi(routes.deleteCollection, async (c) => {
      const m = await manager(c.req.raw);
      await started().remove(m.by, c.req.valid("param").co);
      return c.body(null, 204);
    });
    app.openapi(routes.addCollectionTitle, async (c) => {
      const m = await manager(c.req.raw);
      await started().add(m.viewer, m.by, c.req.valid("param").co, c.req.valid("json").titleId);
      return c.body(null, 204);
    });
    app.openapi(routes.removeCollectionTitle, async (c) => {
      const m = await manager(c.req.raw);
      const p = c.req.valid("param");
      await started().removeTitle(m.by, p.co, p.ti);
      return c.body(null, 204);
    });
    app.openapi(routes.moveCollectionTitle, async (c) => {
      const m = await manager(c.req.raw);
      const p = c.req.valid("param");
      await started().move(m.by, p.co, p.ti, c.req.valid("json").before);
      return c.body(null, 204);
    });
  },
  mcpTools: [
    {
      name: "collections",
      description:
        "The household's collections the token's owner may see: TMDB ones (film series, made by the matcher) and manual ones. list: by name, with how many titles each; get: one collection with its title cards, TMDB ones by year, manual ones in their order.",
      scope: "read",
      input: ReadInput,
      run: async (input: ReadInput, tctx) => {
        const s = started();
        const { viewer, manager } = await s.agent(tctx.person);
        if (input.action === "get") return s.get(viewer, need(input.collection, "collection"));
        // Agents get no posters and no overview in the list: get has both.
        const page = await s.list(viewer, manager, { cursor: input.cursor, limit: input.limit }, null, {
          posters: false,
        });
        return { ...page, items: page.items.map(({ overview: _, poster: _p, posters: _ps, ...c }) => c) };
      },
    },
    {
      name: "collection_manage",
      description:
        "Make and edit manual collections (the owner needs the manage-collections flag; admins have it): create, rename, delete (asks the person first; the titles stay), add or remove a title, move a title before another. TMDB collections are read-only. Title IDs come from search_library.",
      scope: "watch",
      input: ManageInput,
      tier: (input: ManageInput) =>
        input.action === "delete" && input.collection
          ? {
              tier: 1,
              summary: "Delete a manual collection; its titles stay.",
              preview: { collection: input.collection },
            }
          : null,
      run: async (input: ManageInput, tctx) => manage(input, tctx.person, tctx.agent),
    },
  ],
});
