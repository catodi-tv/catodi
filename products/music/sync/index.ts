// music.sync (spec.md): the offline outbox; queue changes made offline replay as ordinary queue ops.
import { playback } from "@catodi/contract/music";
import { identityModule } from "@catodi/identity";
import { defineModule } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { queueModule } from "../queue/index.ts";
import * as schema from "./schema.ts";
import { createSync, type Sync, syncErrors } from "./sync.ts";

export * from "./schema.ts";
export * from "./sync.ts";

let core: Sync | undefined;
const started = () => {
  if (!core) throw new Error("music.sync has not started");
  return core;
};

export const syncModule = defineModule<OpenAPIHono, Sync>({
  id: "music.sync",
  needs: ["core.db", "core.identity", "music.queue"],
  schema,
  errors: Object.values(syncErrors),
  start: (ctx) => {
    const queue = ctx.need(queueModule);
    core = createSync({ db: ctx.need(dbModule), play: (me, id, p) => queue.play(me, id, p) });
    return core;
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    app.openapi(playback.syncOutbox, async (c) =>
      c.json(await started().apply(await identity.requireMe(c.req.raw), c.req.valid("json")), 200),
    );
  },
});
