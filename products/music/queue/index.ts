// music.queue (spec.md): each profile's play queue, where playback is, the person's devices, remote control and listens.
import { playback } from "@catodi/contract/music";
import { identityModule } from "@catodi/identity";
import { defineModule } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { eventsModule } from "@catodi/kernel/events";
import { profilesModule } from "@catodi/profiles";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { streamModule } from "../stream/index.ts";
import { createQueue, type Queue, queueErrors } from "./queue.ts";
import * as schema from "./schema.ts";

export * from "./ops.ts";
export * from "./queue.ts";
export * from "./schema.ts";

const SWEEP_MS = 30_000;

let core: Queue | undefined;
const started = () => {
  if (!core) throw new Error("music.queue has not started");
  return core;
};

export const queueModule = defineModule<OpenAPIHono, Queue>({
  id: "music.queue",
  needs: ["core.db", "core.events", "core.identity", "core.profiles", "music.stream"],
  schema,
  errors: Object.values(queueErrors),
  start: (ctx) => {
    const identity = ctx.need(identityModule);
    const streams = ctx.need(streamModule);
    const profiles = ctx.need(profilesModule);
    const q = createQueue({
      db: ctx.need(dbModule),
      profiles: (personId) => profiles.list(personId),
      events: ctx.need(eventsModule),
      devices: (personId) => identity.devices(personId),
      tracks: (ids, me) => streams.tracks(ids, me),
    });
    core = q;
    setInterval(() => void q.sweep().catch((err) => ctx.log("warn", "queue sweep failed", { err })), SWEEP_MS).unref();
    return q;
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    const me = (req: Request) => identity.requireMe(req);
    app.openapi(playback.getQueue, async (c) =>
      c.json(await started().snapshot(await me(c.req.raw), c.req.valid("query").have), 200),
    );
    app.openapi(playback.applyQueueOpRoute, async (c) =>
      c.json(await started().op(await me(c.req.raw), c.req.valid("json")), 200),
    );
    app.openapi(playback.reportPresence, async (c) => {
      await started().presence(await me(c.req.raw));
      return c.body(null, 204);
    });
    app.openapi(playback.reportPosition, async (c) =>
      c.json(await started().position(await me(c.req.raw), c.req.valid("json")), 200),
    );
    app.openapi(playback.takeOverPlayback, async (c) =>
      c.json(await started().takeOver(await me(c.req.raw), c.req.valid("json").deviceId), 200),
    );
    app.openapi(playback.sendCommand, async (c) => {
      await started().command(await me(c.req.raw), c.req.valid("json"));
      return c.body(null, 204);
    });
    app.openapi(playback.putPlay, async (c) => {
      // A listen of a track this profile may not play is dropped quietly: there is nothing the app could do.
      await started().play(await me(c.req.raw), c.req.valid("param").id, c.req.valid("json"));
      return c.body(null, 204);
    });
  },
});
