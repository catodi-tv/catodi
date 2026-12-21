// Starts the Catodi Music server. It listens on 7787 inside its container like Catodi; deploy/compose.music.yaml
// publishes it as 8097 so both servers fit on one host, and the setup log line names 8097 (PRODUCT in app.ts).

import { join } from "node:path";
import { notePeer } from "@catodi/identity";
import { createLogger, logRequest, noIndex, parseLevel, robotsTxt, stopOnSignal } from "@catodi/kernel";
import { logBuffer } from "@catodi/music";
import { buildApp, MAX_IDLE_S } from "./app.ts";
import { appNotFound, firstDir, webFiles } from "./web.ts";

// Every line also goes into music.admin's in-memory buffer, the admin log viewer (`searchLogs`, `server_logs`).
const log = createLogger(parseLevel(process.env.LOG_LEVEL), (line) => {
  console.log(line);
  logBuffer.push(line);
});
const { app, close } = await buildApp({
  env: { CATODI_MIGRATIONS: join(import.meta.dir, "migrations"), ...process.env },
  log,
});
// The app's web export: next to the bundle in the image, else the workspace build (servers/music/web.ts).
const appDir = firstDir(join(import.meta.dir, "web"), join(import.meta.dir, "../../apps/music/dist"));
const web = webFiles(appDir);
const missing = appNotFound(appDir);
const server = Bun.serve({
  port: 7787,
  idleTimeout: MAX_IDLE_S,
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
