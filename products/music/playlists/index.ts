// music.playlists (spec.md): plain and smart playlists per profile, shared with the household or collaborative,
// and the MCP tool `music_playlists`.
import { personal as routes } from "@catodi/contract/music";
import { identityModule } from "@catodi/identity";
import { jobsModule } from "@catodi/jobs";
import { defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { profilesModule } from "@catodi/profiles";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { libraryModule, queueIds } from "../library/index.ts";
import { compact } from "../library/mcp.ts";
import { scanModule } from "../scan/index.ts";
import { tasteModule } from "../taste/index.ts";
import { viewers } from "../taste/viewer.ts";
import { createImporter } from "./m3u.ts";
import { createPlaylists, type Playlists, playlistErrors } from "./playlists.ts";
import * as schema from "./schema.ts";

export * from "./edit.ts";
export { createImporter, decode, parseM3u } from "./m3u.ts";
export * from "./playlists.ts";
export * from "./rules.ts";
export * from "./schema.ts";

export const IMPORT = "music.playlist-import";
/** After a place run: one walk for playlist files per library at most this often, however many place runs come. */
const IMPORT_AFTER_MS = 30_000;

let core: Playlists | undefined;
let importer: ReturnType<typeof createImporter> | undefined;
let agent: ((personId: string) => ReturnType<ReturnType<typeof viewers>["agent"]>) | undefined;
const started = () => {
  if (!core || !agent) throw new Error("music.playlists has not started");
  return { core, agent };
};

const Input = z.object({
  action: z
    .enum(["list", "get", "items", "create", "update", "delete", "edit", "preview"])
    .describe(
      "list: own, shared and imported (.m3u files in the library, read-only) playlists; get / items: one playlist and its tracks; create; update: name, description, sharing, rules (owner); delete (owner); edit: add, remove or move items; preview: what smart rules match now.",
    ),
  playlist: z.string().optional().describe("The playlist (`ls_…` from list)."),
  create: routes.PlaylistCreate.optional(),
  update: routes.PlaylistUpdate.optional(),
  edit: routes.PlaylistEdit.optional(),
  rules: routes.SmartRules.optional().describe("preview."),
  cursor: z.string().optional(),
  limit: z.int().min(1).max(200).default(50),
});
type Input = z.infer<typeof Input>;

async function tool(input: Input, personId: string) {
  const { core: s, agent: of } = started();
  const v = await of(personId);
  const need = <T>(x: T | undefined, field: string): T => {
    if (x === undefined) throw new Problem(kernelErrors.invalidInput, { field });
    return x;
  };
  switch (input.action) {
    case "list":
      return { items: await s.list(v) };
    case "get":
      return s.get(v, need(input.playlist, "playlist"));
    case "items":
      return s.items(v, need(input.playlist, "playlist"), input);
    case "create":
      return s.create(v, need(input.create, "create"));
    case "update":
      return s.update(v, need(input.playlist, "playlist"), need(input.update, "update"));
    case "delete":
      await s.remove(v, need(input.playlist, "playlist"));
      return { deleted: true };
    case "edit":
      return s.edit(v, need(input.playlist, "playlist"), need(input.edit, "edit"));
    case "preview":
      return s.preview(v, need(input.rules, "rules"));
  }
}

export const playlistsModule = defineModule<OpenAPIHono, Playlists>({
  id: "music.playlists",
  needs: ["core.db", "core.identity", "core.jobs", "core.profiles", "music.library", "music.scan", "music.taste"],
  schema,
  errors: Object.values(playlistErrors),
  jobs: {
    [IMPORT]: {
      run: async (payload, ctx) => {
        if (!importer) throw new Error("music.playlists has not started");
        const r = await importer.run((payload as { libraryId: string }).libraryId);
        ctx.log("info", "music.playlist-import", r);
        return r;
      },
    },
  },
  start: (ctx) => {
    const db = ctx.need(dbModule);
    const library = ctx.need(libraryModule);
    const jobs = ctx.need(jobsModule);
    core = createPlaylists({
      db,
      taste: ctx.need(tasteModule),
      librariesOf: async (personId) => (await library.agentViewer(personId)).libraries,
    });
    importer = createImporter({ db, log: ctx.log });
    ctx.need(scanModule).onPlaced(async (libraryId) => {
      // ponytail: a place run that ends while an import runs waits for the next one (the hourly scan at the latest).
      await jobs.enqueue(
        IMPORT,
        { libraryId },
        { dedupeKey: libraryId, runAt: new Date(Date.now() + IMPORT_AFTER_MS) },
      );
    });
    agent = viewers(ctx.need(identityModule), ctx.need(profilesModule)).agent;
    return core;
  },
  routes: (app, ctx) => {
    const who = viewers(ctx.need(identityModule), ctx.need(profilesModule));
    const s = () => started().core;
    app.openapi(routes.listPlaylists, async (c) => c.json({ items: await s().list(await who.of(c.req.raw)) }, 200));
    app.openapi(routes.createPlaylist, async (c) =>
      c.json(await s().create(await who.of(c.req.raw), c.req.valid("json")), 201),
    );
    app.openapi(routes.previewPlaylist, async (c) =>
      c.json(await s().preview(await who.of(c.req.raw), c.req.valid("json")), 200),
    );
    app.openapi(routes.getPlaylist, async (c) =>
      c.json(await s().get(await who.of(c.req.raw), c.req.valid("param").ls), 200),
    );
    app.openapi(routes.updatePlaylist, async (c) =>
      c.json(await s().update(await who.of(c.req.raw), c.req.valid("param").ls, c.req.valid("json")), 200),
    );
    app.openapi(routes.deletePlaylist, async (c) => {
      await s().remove(await who.of(c.req.raw), c.req.valid("param").ls);
      return c.body(null, 204);
    });
    app.openapi(routes.listPlaylistItems, async (c) =>
      c.json(await s().items(await who.of(c.req.raw), c.req.valid("param").ls, c.req.valid("query")), 200),
    );
    app.openapi(routes.listPlaylistTrackIds, async (c) =>
      c.json(queueIds(await s().trackIds(await who.of(c.req.raw), c.req.valid("param").ls), c.req.valid("query")), 200),
    );
    app.openapi(routes.editPlaylist, async (c) =>
      c.json(await s().edit(await who.of(c.req.raw), c.req.valid("param").ls, c.req.valid("json")), 200),
    );
  },
  mcpTools: [
    {
      name: "music_playlists",
      description:
        "The token owner's music playlists (their first profile), the household's shared ones and those imported from .m3u / .m3u8 files in the libraries they may see (kind imported: read-only, update / delete / edit refused with playlist.read-only; create with from duplicates one): list, read, create plain or smart ones (rules on genre, year, plays, rating, added, favourite), update, delete, add / remove / move items (item IDs are made by the caller; afterId null puts them first), and preview smart rules. Track IDs come from the library tools.",
      scope: "watch",
      input: Input,
      run: async (input: Input, tctx) => compact(await tool(input, tctx.person)),
    },
  ],
});
