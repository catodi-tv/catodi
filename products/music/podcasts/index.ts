// music.podcasts (spec.md): feeds per profile, episodes on the data volume under `podcasts.capMb`, resume points,
// the refresh and download jobs, and the MCP tools `music_podcasts` (watch) and `music_podcast_storage` (admin.read).
import { requireCan } from "@catodi/access";
import { personal as routes } from "@catodi/contract/music";
import { identityModule } from "@catodi/identity";
import { jobsModule } from "@catodi/jobs";
import { defineModule, defineSetting, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { profilesModule } from "@catodi/profiles";
import { settingsModule } from "@catodi/settings";
import { createShare, shareKey } from "@catodi/share";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { z } from "zod";
import { streamModule } from "../stream/index.ts";
import type { Viewer } from "../taste/sources.ts";
import { viewers } from "../taste/viewer.ts";
import {
  createPodcasts,
  DOWNLOAD_JOB,
  type Podcasts,
  podcastErrors,
  REFRESH_EVERY_MS,
  REFRESH_JOB,
} from "./podcasts.ts";
import * as schema from "./schema.ts";

export * from "./feed.ts";
export { isRefusedAddress } from "./fetch.ts";
export * from "./podcasts.ts";
export * from "./schema.ts";

export const CAP_MB = defineSetting({
  key: "podcasts.capMb",
  schema: z.int().min(100).max(1_000_000),
  default: 5000,
  reason: "Podcast episodes are stored on the server's data volume, and how much room it has differs per household.",
  effect:
    "Over the cap the oldest played episodes are removed first, never one someone is in the middle of. Applies at the next download or refresh.",
});

export const PODCASTS_ENABLED = defineSetting({
  key: "podcasts.enabled",
  schema: z.boolean(),
  default: true,
  reason:
    "A server open to strangers (a public demo) must not fetch feeds and download episodes anyone asks for; a household that never listens to podcasts can hide them too.",
  effect:
    "Off: subscribing, refreshing and downloading are refused (podcast.off), the refresh and download jobs fetch nothing, and the Music app hides Podcasts. Stored episodes stay and still play. Applies at once.",
});

let core: (Podcasts & { agent(personId: string): Promise<Viewer> }) | undefined;
const started = () => {
  if (!core) throw new Error("music.podcasts has not started");
  return core;
};

const Input = z.object({
  action: z
    .enum(["list", "subscribe", "unsubscribe", "episodes", "progress", "download", "refresh"])
    .describe(
      "list: their podcasts; subscribe: by feed URL; unsubscribe; episodes: newest first; progress: the place in an episode; download: fetch an episode onto the server; refresh: fetch a feed again.",
    ),
  podcast: z.string().optional().describe("`pc_…` from list."),
  episode: z.string().optional().describe("`ep_…` from episodes."),
  feedUrl: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .optional(),
  unplayed: z.boolean().optional(),
  cursor: z.string().optional(),
  limit: z.int().min(1).max(200).default(50),
});
type Input = z.infer<typeof Input>;

async function tool(input: Input, personId: string) {
  const s = started();
  const v = await s.agent(personId);
  const need = <T>(x: T | undefined, field: string): T => {
    if (x === undefined) throw new Problem(kernelErrors.invalidInput, { field });
    return x;
  };
  switch (input.action) {
    case "list":
      return { items: await s.list(v) };
    case "subscribe":
      return s.subscribe(v, need(input.feedUrl, "feedUrl"));
    case "unsubscribe":
      await s.unsubscribe(v, need(input.podcast, "podcast"));
      return { unsubscribed: true };
    case "episodes":
      return s.episodes(v, need(input.podcast, "podcast"), input);
    case "progress":
      return s.progress(v, need(input.episode, "episode"));
    case "download":
      await s.requestDownload(v, need(input.episode, "episode"));
      return { queued: true };
    case "refresh":
      await s.refreshOne(v, need(input.podcast, "podcast"));
      return { queued: true };
  }
}

export const podcastsModule = defineModule<OpenAPIHono, Podcasts>({
  id: "music.podcasts",
  needs: ["core.db", "core.jobs", "core.identity", "core.profiles", "core.settings", "music.stream"],
  schema,
  settings: [CAP_MB, PODCASTS_ENABLED],
  errors: Object.values(podcastErrors),
  jobs: {
    [REFRESH_JOB]: {
      everyMs: REFRESH_EVERY_MS,
      run: async (payload, ctx) => {
        const id = (payload as { podcastId?: unknown } | null)?.podcastId;
        if (typeof id === "string") await started().refresh(id);
        else await started().refreshAll(ctx.signal);
      },
    },
    [DOWNLOAD_JOB]: {
      leaseMs: 120_000,
      run: async (payload, ctx) => {
        const id = (payload as { episodeId?: unknown } | null)?.episodeId;
        if (typeof id === "string") await started().download(id, ctx.signal);
      },
    },
  },
  start: async (ctx) => {
    const settings = ctx.need(settingsModule);
    const jobs = ctx.need(jobsModule);
    const share = createShare(shareKey(ctx.env.CATODI_DATA ?? "/data"));
    const art = (pc: string) => share.url(`pcart/${pc}`);
    const pods = createPodcasts({
      art,
      db: ctx.need(dbModule),
      log: ctx.log,
      dataDir: ctx.env.CATODI_DATA ?? "/data",
      capMb: () => settings.get<number>(CAP_MB.key),
      enabled: () => settings.get<boolean>(PODCASTS_ENABLED.key),
      enqueue: (kind, payload, dedupeKey) => jobs.enqueue(kind, payload, { dedupeKey }),
    });
    await pods.recover();
    const profiles = ctx.need(profilesModule);
    // music.stream plays `ep_` ids through us: the episode's viewer is the signed-in person's active profile.
    ctx.need(streamModule).useEpisodes({
      episodes: async (ids, me, fetch) => {
        if (!me) return pods.playable(ids, null, false);
        const p = await profiles.active(me);
        return pods.playable(ids, { personId: me.person.id, profileId: p.id, kids: p.kidsMaxAge !== null }, fetch);
      },
    });
    core = { ...pods, agent: viewers(ctx.need(identityModule), ctx.need(profilesModule)).agent };
    return pods;
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    const who = viewers(identity, ctx.need(profilesModule));
    const v = (c: { req: { raw: Request } }) => who.of(c.req.raw);
    const s = started;
    const share = createShare(shareKey(ctx.env.CATODI_DATA ?? "/data"));
    const settings = ctx.need(settingsModule);
    app.openapi(routes.listPodcasts, async (c) =>
      c.json({ items: await s().list(await v(c)), enabled: settings.get<boolean>(PODCASTS_ENABLED.key) }, 200),
    );
    app.openapi(routes.subscribePodcast, async (c) =>
      c.json(await s().subscribe(await v(c), c.req.valid("json").feedUrl), 201),
    );
    app.openapi(routes.getPodcast, async (c) => c.json(await s().get(await v(c), c.req.valid("param").pc), 200));
    app.openapi(routes.unsubscribePodcast, async (c) => {
      await s().unsubscribe(await v(c), c.req.valid("param").pc);
      return c.body(null, 204);
    });
    app.openapi(routes.refreshPodcast, async (c) => {
      await s().refreshOne(await v(c), c.req.valid("param").pc);
      return c.body(null, 202);
    });
    app.openapi(routes.listEpisodes, async (c) =>
      c.json(await s().episodes(await v(c), c.req.valid("param").pc, c.req.valid("query")), 200),
    );
    app.openapi(routes.getEpisodeProgress, async (c) =>
      c.json(await s().progress(await v(c), c.req.valid("param").ep), 200),
    );
    app.openapi(routes.putEpisodeProgress, async (c) =>
      c.json(await s().setProgress(await v(c), c.req.valid("param").ep, c.req.valid("json")), 200),
    );
    app.openapi(routes.downloadEpisode, async (c) => {
      await s().requestDownload(await v(c), c.req.valid("param").ep);
      return c.body(null, 202);
    });
    app.openapi(routes.lookupEpisodes, async (c) => {
      const items = await s().playable(c.req.valid("json").ids, await v(c), false);
      return c.json(
        {
          items: items.map((e) => ({
            id: e.id,
            podcastId: e.podcastId,
            title: e.title,
            podcast: e.album ?? "",
            author: e.artist,
            durationMs: e.durationMs,
            explicit: e.explicit,
            // playable() keeps the bare `pcart/<pc>` path for the cast, which signs it itself; the app needs it signed.
            artUrl: e.art ? share.url(e.art) : null,
          })),
        },
        200,
      );
    });
    // Covers behind the signed URL the reads hand out: plain statuses with no body (an <img> never reads one).
    const sub = new Hono();
    sub.get("/s/:token/pcart/:pc", async (c) => {
      const { token, pc } = c.req.param();
      const ok = share.verify(token, `pcart/${pc}`);
      if (ok !== "ok") return c.body(null, ok === "expired" ? 410 : 404);
      const cover = await s().cover(pc);
      if (!cover || !(await Bun.file(cover.path).exists())) return c.body(null, 404);
      return new Response(Bun.file(cover.path), { headers: { "cache-control": "private, max-age=86400" } });
    });
    app.route("/", sub);
    app.openapi(routes.getPodcastStorage, async (c) => {
      requireCan(await identity.requireMe(c.req.raw), "admin");
      return c.json(await s().storage(), 200);
    });
  },
  mcpTools: [
    {
      name: "music_podcasts",
      description:
        "The token owner's podcasts (their first profile; podcast.off when an admin turned podcasts off with the setting podcasts.enabled): list, subscribe by feed URL (the server fetches the feed; private addresses are refused), unsubscribe, list episodes newest first (only unplayed ones if asked), read their place in an episode, download an episode onto the server, refresh a feed.",
      scope: "watch",
      input: Input,
      run: async (input: Input, tctx) => tool(input, tctx.person),
    },
    {
      name: "music_podcast_storage",
      description:
        "For admins: podcast storage on the data volume: the cap (setting podcasts.capMb, change it with the settings tools), how much is stored, how many episodes and feeds.",
      scope: "admin.read",
      covers: ["getMusicPodcastStorage"],
      run: async () => started().storage(),
    },
  ],
});
