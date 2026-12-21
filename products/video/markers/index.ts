// video.markers (spec.md): the module. The `markers.scan` schedule that queues fingerprints, the hook that stores
// them and finds intro and credits, the handle video.state reads for the player, and the MCP tool `markers`.
import { idPattern } from "@catodi/ids";
import { jobsModule } from "@catodi/jobs";
import { defineModule } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { eventsModule } from "@catodi/kernel/events";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { createMarkers, type Markers, SCAN } from "./markers.ts";
import * as schema from "./schema.ts";

export * from "./markers.ts";
export * from "./schema.ts";

let core: Markers | undefined;
const started = () => {
  if (!core) throw new Error("video.markers has not started");
  return core;
};

const MarkersInput = z.object({
  item: z.string().regex(idPattern("it")).describe("An episode (or film) item ID, from title_get."),
});

export const markersModule = defineModule<OpenAPIHono, Markers>({
  id: "video.markers",
  needs: ["core.db", "core.events", "core.jobs", "video.catalog"],
  schema,
  jobs: {
    // A cheap query; new episodes get their fingerprint within the quarter hour, and a title placed sooner.
    [SCAN]: { everyMs: 15 * 60_000, run: async () => started().scan() },
  },
  start: (ctx) => {
    core = createMarkers({ db: ctx.need(dbModule), jobs: ctx.need(jobsModule) });
    const m = core;
    // The Postgres cause (drizzle wraps it in `cause`) and the statement without its params, which may hold a path.
    const fail = (err: unknown) => {
      const pg = ((err as { cause?: unknown })?.cause ?? err) as { code?: unknown; constraint_name?: unknown };
      ctx.log("warn", "markers hook failed", {
        error: String((err as Error)?.message ?? err).split("\nparams:")[0],
        code: pg?.code,
        constraint: pg?.constraint_name,
      });
    };
    // One scan at a time; an event during a scan is covered by the next one (the schedule at the latest).
    let scanning = false;
    const kick = () => {
      if (scanning) return;
      scanning = true;
      void m
        .scan()
        .catch(fail)
        .finally(() => {
          scanning = false;
        });
    };
    ctx.need(eventsModule).onEvent((e) => {
      if (e.type === "job.finished" && e.subject) void m.jobFinished(e.subject).catch(fail);
      else if (e.type === "title.added" || e.type === "title.updated") kick();
    });
    return core;
  },
  mcpTools: [
    {
      name: "markers",
      description:
        "Intro and credits markers of an item's versions, found by comparing audio fingerprints with nearby episodes of the same season; the player offers to skip them. Shows per version whether its fingerprint is done, failed or pending (episodes get one within 15 minutes). Films and episodes alone in their season have none.",
      scope: "admin.read",
      input: MarkersInput,
      run: async (input: z.infer<typeof MarkersInput>) => ({ versions: await started().ofItem(input.item) }),
    },
  ],
});
