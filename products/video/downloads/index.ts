// video.downloads (spec.md): the module. The person's own download routes, the daily prune, the cache hold on
// video.playback and the job hook that moves downloads along. No admin routes and no MCP tool (spec "Routes").
import { accessModule } from "@catodi/access";
import { downloads as routes } from "@catodi/contract";
import { filesModule } from "@catodi/files";
import { identityModule } from "@catodi/identity";
import { jobsModule } from "@catodi/jobs";
import { defineModule } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { eventsModule } from "@catodi/kernel/events";
import { profilesModule } from "@catodi/profiles";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { catalogModule } from "../catalog/index.ts";
import { playbackModule } from "../playback/index.ts";
import { stateModule } from "../state/index.ts";
import { type Caller, createDownloads, type Downloads, downloadErrors, PREPARE, PRUNE } from "./downloads.ts";
import * as schema from "./schema.ts";

export * from "./downloads.ts";
export * from "./schema.ts";

let core: Downloads | undefined;
const started = () => {
  if (!core) throw new Error("video.downloads has not started");
  return core;
};

export const downloadsModule = defineModule<OpenAPIHono, Downloads>({
  id: "video.downloads",
  needs: [
    "core.db",
    "core.events",
    "core.jobs",
    "core.identity",
    "core.access",
    "core.profiles",
    "core.files",
    "video.catalog",
    "video.state",
    "video.playback",
  ],
  schema,
  errors: Object.values(downloadErrors),
  jobs: { [PRUNE]: { everyMs: 24 * 3600_000, run: async () => started().prune() } },
  start: (ctx) => {
    const files = ctx.need(filesModule);
    const playback = ctx.need(playbackModule);
    core = createDownloads({
      db: ctx.need(dbModule),
      events: ctx.need(eventsModule),
      jobs: ctx.need(jobsModule),
      catalog: ctx.need(catalogModule),
      state: ctx.need(stateModule),
      version: (id) => files.version(id),
      libraryLanguage: async (id) => (await files.library(id))?.language ?? null,
      playback,
      cache: ctx.env.CATODI_CACHE ?? "/cache",
    });
    const dl = core;
    playback.hold(() => dl.held());
    ctx.need(eventsModule).onEvent((e) => {
      if (!e.subject.startsWith("jb_") || !/^job\.(started|progressed|finished|queued)$/.test(e.type)) return;
      // queued and started name the kind; progressed and finished do not, so the hook looks the job up.
      const kind = (e.data as { kind?: string } | null)?.kind;
      if (kind && kind !== PREPARE) return;
      void dl.jobChanged(e.subject).catch((err) => ctx.log("warn", "download job hook failed", { err }));
    });
    return core;
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    const access = ctx.need(accessModule);
    const catalog = ctx.need(catalogModule);
    const profiles = ctx.need(profilesModule);
    const caller = async (req: Request): Promise<Caller> => {
      const me = await identity.requireMe(req);
      const [viewer, profile] = await Promise.all([catalog.viewer(me), profiles.active(me)]);
      return { personId: me.person.id, profileId: profile.id, viewer, canDownload: access.can(me, "download") };
    };
    app.openapi(routes.createDownloads, async (c) =>
      c.json({ items: await started().create(await caller(c.req.raw), c.req.valid("json")) }, 201),
    );
    app.openapi(routes.downloadOptions, async (c) => {
      const q = c.req.valid("query");
      return c.json(await started().options(await caller(c.req.raw), q.items.split(","), q.copyId), 200);
    });
    app.openapi(routes.listDownloads, async (c) => {
      const me = await identity.requireMe(c.req.raw);
      return c.json({ items: await started().list({ personId: me.person.id }, c.req.valid("query").itemId) }, 200);
    });
    app.openapi(routes.getDownload, async (c) => {
      const me = await identity.requireMe(c.req.raw);
      return c.json(await started().get({ personId: me.person.id }, c.req.valid("param").dl), 200);
    });
    app.openapi(routes.downloadFile, async (c) =>
      started().file(await caller(c.req.raw), c.req.valid("param").dl, {
        range: c.req.header("range"),
        ifRange: c.req.header("if-range"),
      }),
    );
    app.openapi(routes.downloadSubtitle, async (c) => {
      const { dl, n } = c.req.valid("param");
      return started().subtitle(await caller(c.req.raw), dl, Number.parseInt(n, 10));
    });
    app.openapi(routes.deleteDownload, async (c) => {
      const me = await identity.requireMe(c.req.raw);
      await started().remove({ personId: me.person.id }, c.req.valid("param").dl);
      return c.body(null, 204);
    });
  },
});
