// video.guest (spec.md): mounts the guest's calls (public paths: the share token is the capability) and gives
// core.share its hook: a copy link shares one copy.
import { accessModule } from "@catodi/access";
import { guest as routes } from "@catodi/contract";
import { identityModule } from "@catodi/identity";
import { defineModule } from "@catodi/kernel";
import * as lang from "@catodi/lang";
import { shareModule } from "@catodi/share";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { catalogModule, type Viewer } from "../catalog/index.ts";
import { playbackModule } from "../playback/index.ts";
import { createGuest, type Guest } from "./guest.ts";

export { createGuest, type Guest, PER_MINUTE } from "./guest.ts";

let core: Guest | undefined;
const started = () => {
  if (!core) throw new Error("video.guest has not started");
  return core;
};

export const guestModule = defineModule<OpenAPIHono, Guest>({
  id: "video.guest",
  needs: ["core.share", "core.identity", "core.access", "video.catalog", "video.playback"],
  start: (ctx) => {
    const identity = ctx.need(identityModule);
    const access = ctx.need(accessModule);
    const links = ctx.need(shareModule);
    core = createGuest({
      links,
      playback: ctx.need(playbackModule),
      catalog: ctx.need(catalogModule),
      async viewerOf(personId): Promise<Viewer> {
        const [p, row] = await Promise.all([identity.person(personId), access.get(personId)]);
        const language = p?.language ?? "en";
        return {
          personId,
          libraries: row.libraries,
          kidsMaxAge: null,
          textLangs: lang.textLanguages(language, []),
          audioLangs: [],
          chips: [],
          country: lang.ratingCountry(language),
          device: "web",
        };
      },
    });
    const g = core;
    links.useTarget({
      describe: async (who, i) => (i.itemId && i.copyId ? g.copy(who, i.itemId, i.copyId) : undefined),
      playable: async (personId, l) => !!(l.itemId && l.copyId && (await g.copy(personId, l.itemId, l.copyId))),
    });
    return core;
  },
  routes: (app) => {
    app.openapi(routes.getGuestShare, async (c) => c.json(await started().view(c.req.valid("param").token), 200));
    app.openapi(routes.startGuestPlayback, async (c) => {
      const body = c.req.valid("json");
      const dp = body.deviceProfile;
      const deviceName = ["Guest", dp.model, dp.os].filter(Boolean).join(" · ");
      return c.json(await started().start(c.req.valid("param").token, body, deviceName), 201);
    });
    app.openapi(routes.guestHeartbeat, async (c) => {
      const { token, ps } = c.req.valid("param");
      return c.json(await started().heartbeat(token, ps, c.req.valid("json")), 200);
    });
    app.openapi(routes.guestSwitchTracks, async (c) => {
      const { token, ps } = c.req.valid("param");
      return c.json(await started().switchTracks(token, ps, c.req.valid("json")), 200);
    });
    app.openapi(routes.endGuestPlayback, async (c) => {
      const { token, ps } = c.req.valid("param");
      await started().end(token, ps);
      return c.body(null, 204);
    });
  },
});
