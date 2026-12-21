// video.remote (spec.md): the module. "Play on TV" routes for phones and TV apps, and the MCP tool `playback_remote`.
import { auditModule } from "@catodi/audit";
import { remote as routes } from "@catodi/contract";
import { identityModule } from "@catodi/identity";
import { idPattern } from "@catodi/ids";
import { defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { eventsModule, originOf } from "@catodi/kernel/events";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { catalogModule } from "../catalog/index.ts";
import { createRemote, type Remote, remoteErrors } from "./remote.ts";

export * from "./remote.ts";

let core: Remote | undefined;
const started = () => {
  if (!core) throw new Error("video.remote has not started");
  return core;
};

const RemoteInput = z.object({
  action: z
    .enum(["list", "play", "pause", "resume", "stop"])
    .describe("list: the account's TV apps that are on now, with what they play; the others act on `tv`."),
  tv: z.string().regex(idPattern("dv")).optional().describe("A TV's ID (dv_…) from list."),
  item: z
    .string()
    .regex(idPattern("it"))
    .optional()
    .describe("play: a movie's or episode's item (it_…, from title_get); it resumes like the TV's own Play."),
});
type RemoteInput = z.infer<typeof RemoteInput>;

async function tool(input: RemoteInput, person: string, agent: string) {
  const r = started();
  if (input.action === "list") return { items: r.listFor(person) };
  if (!input.tv) throw new Problem(kernelErrors.invalidInput, { field: "tv" });
  if (input.action === "play" && !input.item) throw new Problem(kernelErrors.invalidInput, { field: "item" });
  const command =
    input.action === "play" ? { action: "play" as const, itemId: input.item as string } : { action: input.action };
  await r.send({ personId: person, key: agent, actor: agent, name: "" }, input.tv, command);
  return { sent: true };
}

export const remoteModule = defineModule<OpenAPIHono, Remote>({
  id: "video.remote",
  needs: ["core.db", "core.events", "core.audit", "core.identity", "video.catalog"],
  errors: Object.values(remoteErrors),
  start: (ctx) => {
    const db = ctx.need(dbModule);
    const audit = ctx.need(auditModule);
    const identity = ctx.need(identityModule);
    const catalog = ctx.need(catalogModule);
    core = createRemote({
      meOf: (id) => identity.meBySession(id),
      device: async (me) => (await identity.devices(me.person.id)).find((d) => d.id === me.deviceId) ?? null,
      visible: async (me, it) => (await catalog.items(await catalog.viewer(me), [it])).length > 0,
      record: (entry) => audit.record(db.db, entry),
    });
    const r = core;
    ctx.need(eventsModule).onEvent((e) => {
      if (e.type === "play-state.updated") r.progressed(e.audience, originOf(e));
    });
    return core;
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    app.openapi(routes.listRemoteTvs, async (c) => {
      const me = await identity.requireMe(c.req.raw);
      return c.json({ items: started().list(me) }, 200);
    });
    app.openapi(routes.sendTvCommand, async (c) => {
      const me = await identity.requireMe(c.req.raw);
      const b = c.req.valid("json");
      const r = started();
      await r.send(await r.phone(me), b.deviceId, b.command);
      return c.body(null, 204);
    });
    app.openapi(routes.waitTvCommands, async (c) => {
      const me = await identity.requireMe(c.req.raw);
      return c.json(await started().wait(me, c.req.valid("query").since, c.req.raw.signal), 200);
    });
    app.openapi(routes.putTvState, async (c) => {
      const me = await identity.requireMe(c.req.raw);
      await started().report(me, c.req.valid("json"));
      return c.body(null, 204);
    });
  },
  mcpTools: [
    {
      name: "playback_remote",
      description:
        "Play on TV: list the token owner's TV apps that are on now (with what they play), start a movie or episode on one (it resumes like the TV's own Play, as the TV's profile), or pause, resume or stop it. Item IDs from title_get.",
      scope: "watch",
      input: RemoteInput,
      run: async (input: RemoteInput, tctx) => tool(input, tctx.person, tctx.agent),
    },
  ],
});
