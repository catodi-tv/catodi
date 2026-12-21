// music.stream (spec.md): signed audio streams on core/share and the in-server audio transcode (D21).
import { playback } from "@catodi/contract/music";
import { identityModule, throttleKey } from "@catodi/identity";
import { defineModule } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { createShare, shareKey } from "@catodi/share";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { createPrefs, type PlaybackPrefs } from "./prefs.ts";
import * as schema from "./schema.ts";
import { createStreams, type Streams, streamErrors } from "./stream.ts";

export * from "./level.ts";
export * from "./prefs.ts";
export * from "./schema.ts";
export * from "./stream.ts";

let core: Streams | undefined;
let prefs: ReturnType<typeof createPrefs> | undefined;
const started = () => {
  if (!core) throw new Error("music.stream has not started");
  return core;
};

/** `/s/{token}/t/<track>/<params>.<ext>`: the token signs the whole path, so it opens one track in one format. */
export function mountStreams(app: Hono, share: { verify(token: string, path: string): string }, s: () => Streams) {
  app.on(["GET", "HEAD"], "/s/:token/t/:track/:file", async (c) => {
    const streams = s();
    const busy = streams.limit(c.req.raw);
    if (busy) return busy;
    const { token, track, file } = c.req.param();
    const r = share.verify(token, `t/${track}/${file}`);
    if (r !== "ok")
      return streams.limit(c.req.raw, r === "invalid") ?? new Response(null, { status: r === "expired" ? 410 : 404 });
    return streams.serve(track, file, c.req.raw);
  });
}

export const streamModule = defineModule<OpenAPIHono, Streams>({
  id: "music.stream",
  needs: ["core.identity", "core.db"],
  schema,
  errors: Object.values(streamErrors),
  start: (ctx) => {
    const identity = ctx.need(identityModule);
    prefs = createPrefs(ctx.need(dbModule));
    core = createStreams({
      levelling: prefs.levelling,
      share: createShare(shareKey(ctx.env.CATODI_DATA ?? "/data")),
      log: ctx.log,
      address: (req) => throttleKey(identity.clientAddress(req)),
    });
    return core;
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    app.openapi(playback.createStream, async (c) => {
      const me = await identity.requireMe(c.req.raw);
      return c.json(await started().stream(me, c.req.valid("json")), 200);
    });
    const mine = async (req: Request) => (await identity.requireMe(req)).person.id;
    app.openapi(playback.getPlaybackPrefs, async (c) => c.json(await prefs?.get(await mine(c.req.raw)), 200));
    app.openapi(playback.updatePlaybackPrefs, async (c) =>
      c.json(await prefs?.update(await mine(c.req.raw), c.req.valid("json") as Partial<PlaybackPrefs>), 200),
    );
    const sub = new Hono();
    mountStreams(sub, createShare(shareKey(ctx.env.CATODI_DATA ?? "/data")), started);
    app.route("/", sub);
  },
});
