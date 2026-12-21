// video.screens (spec.md): home, browse and title screens, pre-resolved for the calling profile, ETagged, at most
// 30 KB gzipped, composed from the catalogue handle, the profile's watched titles and the person's arrived requests.
// Also serves the signed art URLs `/s/{token}/img/…`.
import { identityModule } from "@catodi/identity";
import { defineModule } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { profilesModule } from "@catodi/profiles";
import { requestsModule } from "@catodi/requests";
import { createShare, shareKey } from "@catodi/share";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { catalogModule } from "../catalog/index.ts";
import { listsModule } from "../lists/index.ts";
import { watchedTitles } from "../smartlists/smartlists.ts";
import { episodeCounts } from "../state/counts.ts";
import { stateModule } from "../state/index.ts";
import { createHistory } from "./history.ts";
import { lastWatchedTitles, releaseDates, titleOfSubject } from "./lookups.ts";
import { createHomeRows } from "./rows.ts";
import * as schema from "./schema.ts";
import { createScreens, deviceClass, mountScreens, playedOf, seriesWithNewEpisodes } from "./screens.ts";

export {
  chipFilter,
  createScreens,
  cut,
  deviceClass,
  mountScreens,
  rotate,
  type ScreenDeps,
  type Screens,
  seriesWithNewEpisodes,
  titleDefaults,
  type Who,
} from "./screens.ts";

export const screensModule = defineModule<OpenAPIHono>({
  id: "video.screens",
  needs: [
    "core.db",
    "core.identity",
    "core.profiles",
    "core.requests",
    "video.catalog",
    "video.lists",
    "video.search",
    "video.state",
  ],
  schema,
  routes: (app, ctx) => {
    const catalog = ctx.need(catalogModule);
    const identity = ctx.need(identityModule);
    const profiles = ctx.need(profilesModule);
    const requests = ctx.need(requestsModule);
    const state = ctx.need(stateModule);
    const lists = ctx.need(listsModule);
    const db = ctx.need(dbModule);
    const share = createShare(shareKey(ctx.env.CATODI_DATA ?? "/data"));
    catalog.signImagesWith((key) => share.url(`img/${key}`));
    const episodes = (profileId: string | null, ids: string[]) => episodeCounts(db.db, profileId, ids);
    catalog.countEpisodesWith(episodes);
    mountScreens(app, {
      screens: createScreens({
        catalog,
        watched: (profileId) => watchedTitles(db.db, profileId),
        arrived: requests.arrived,
        nextUp: (v, profileId, limit, titleId) => state.nextUp(v, profileId, limit, titleId),
        playState: state.get,
        played: (profileId, itemIds) => playedOf(db.db, profileId, itemIds),
        onList: (viewer, profileId, titleId) => lists.onWatchlist({ viewer, profileId }, titleId),
        newEpisodes: (profileId) => seriesWithNewEpisodes(db.db, profileId),
        episodes,
        lastWatched: (profileId, limit) => lastWatchedTitles(db.db, profileId, limit),
        released: (today) => releaseDates(db.db, today),
        titleOf: (subject) => titleOfSubject(db.db, subject),
        wishKinds: requests.wishKinds,
        rows: createHomeRows(db.db),
        history: createHistory(db.db),
        remembered: state.remembered,
        pickedVersion: state.pickedVersion,
      }),
      who: async (req) => {
        const me = await identity.requireMe(req);
        const [viewer, profile] = await Promise.all([
          catalog.viewer(me, deviceClass(req.headers.get("user-agent") ?? undefined)),
          profiles.active(me),
        ]);
        return { viewer, profileId: profile.id };
      },
      share,
      imageFile: (key) => catalog.imageFile(key),
      player: (who, it, q) => state.player(who.viewer, who.profileId, it, q.copyId, q.copyPick),
    });
  },
});
