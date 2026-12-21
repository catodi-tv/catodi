// video.scan (spec.md): glue between core/files and the catalogue. After a scan or probe it places the unplaced files
// through video.match and keeps item and title languages. No routes, no tables.
import { filesModule } from "@catodi/files";
import { jobsModule } from "@catodi/jobs";
import { defineModule } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { requestsModule } from "@catodi/requests";
import { catalogModule } from "../catalog/index.ts";
import { matchModule } from "../match/index.ts";
import { createPlacer, PLACE } from "./place.ts";
import { createRequestCatalog } from "./requests.ts";

export { createPlacer, PLACE } from "./place.ts";
export { createRequestCatalog } from "./requests.ts";

let placer: ReturnType<typeof createPlacer> | undefined;
let recheck: ((library: string) => Promise<unknown>) | undefined;

export const scanModule = defineModule({
  id: "video.scan",
  needs: ["core.db", "core.files", "core.jobs", "core.requests", "video.catalog", "video.match"],
  jobs: {
    [PLACE]: {
      run: async (payload, ctx) => {
        if (!placer) throw new Error("video.scan has not started");
        const { libraryId } = payload as { libraryId: string };
        try {
          return await placer.run(libraryId, ctx.log);
        } finally {
          // New files may hold a request in its language now (core/requests spec §6).
          await recheck?.(libraryId).catch((err) => ctx.log("warn", "request availability check failed", { err }));
        }
      },
    },
  },
  start: async (ctx) => {
    const files = ctx.need(filesModule);
    const jobs = ctx.need(jobsModule);
    const db = ctx.need(dbModule);
    const catalog = ctx.need(catalogModule);
    const requests = ctx.need(requestsModule);
    placer = createPlacer({ db, files, catalog, match: ctx.need(matchModule) });
    requests.useCatalog(createRequestCatalog({ db, files, catalog }));
    recheck = (library) => requests.recheck(undefined, library);
    files.onScanned(async (libraryId) => {
      await jobs.enqueue(PLACE, { libraryId }, { dedupeKey: libraryId });
    });
    // A start with TMDB searches the name-only titles again (a token set after the first scan, match spec "Re-match").
    if (catalog.tmdb)
      for (const l of await files.libraries()) await jobs.enqueue(PLACE, { libraryId: l.id }, { dedupeKey: l.id });
  },
});
