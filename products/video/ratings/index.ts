// video.ratings (spec.md): the `rating` table and the daily job `ratings.import`. No routes and no settings: titles
// and cards get their rating through video.catalog's reads.
import { defineModule } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { createRatings, IMPORT, type Ratings, ratingsErrors } from "./ratings.ts";
import * as schema from "./schema.ts";

export * from "./ratings.ts";
export * from "./schema.ts";

let core: Ratings | undefined;

export const ratingsModule = defineModule<OpenAPIHono, Ratings>({
  id: "video.ratings",
  needs: ["core.db", "core.jobs", "video.catalog"],
  schema,
  errors: Object.values(ratingsErrors),
  // The scheduler queues it at once when its last run is more than a day old (a fresh start too).
  jobs: {
    [IMPORT]: {
      everyMs: 24 * 3600_000,
      run: async (_p, ctx) => {
        if (!core) throw new Error("video.ratings has not started");
        const r = await core.importNow(ctx.signal);
        ctx.log("info", "ratings.import", r);
        return r;
      },
    },
  },
  start: (ctx) => {
    core = createRatings({ db: ctx.need(dbModule) });
    return core;
  },
});
