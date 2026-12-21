// Starts the Catodi server on port 7787 (where the apps and the TV sweep look for it).

import { join } from "node:path";
import { notePeer } from "@catodi/identity";
import { createLogger, logRequest, noIndex, parseLevel, robotsTxt, stopOnSignal } from "@catodi/kernel";
import { buildApp, IDLE_TIMEOUT_S, MAX_BODY_BYTES } from "./app.ts";
import { appNotFound, firstDir, webFiles } from "./web.ts";

const log = createLogger(parseLevel(process.env.LOG_LEVEL));
const { app, close } = await buildApp({
  env: { CATODI_MIGRATIONS: join(import.meta.dir, "migrations"), ...process.env },
  log,
});
const here = import.meta.dir;
const appDir = firstDir(join(here, "web"), join(here, "../../apps/app/dist"));
const web = webFiles({ app: appDir, tv: firstDir(join(here, "tv"), join(here, "../../apps/tv-web/dist/web")) });
const missing = appNotFound(appDir);
const server = Bun.serve({
  port: 7787,
  idleTimeout: IDLE_TIMEOUT_S,
  maxRequestBodySize: MAX_BODY_BYTES,
  fetch: async (req, server) => {
    // Sign-in throttles and proxy trust need the TCP peer (auth spec §5, §12).
    notePeer(req, server.requestIP(req)?.address);
    const started = performance.now();
    const file = robotsTxt(req) ?? web(req);
    // Never in a search index (core/kernel/robots.ts).
    const res = noIndex(file ?? missing(req, await app.fetch(req)));
    // ponytail: the time to the response head; a long stream (audio, video) is not timed to its end.
    await logRequest(log, req, res, performance.now() - started, !!file);
    return res;
  },
});
stopOnSignal(server, close, log);
log("info", "listening", { port: 7787 });
