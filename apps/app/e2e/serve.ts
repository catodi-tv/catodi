// A throwaway Catodi for the web flows: the server (servers/catodi buildApp) on a fresh Postgres schema, a temp
// data folder and three media folders, plus the app's web export on the same origin, the way a household reaches
// it. Not app code: the app never imports the server. The import goes through a variable so the dev harness does
// not count as an app → server import (architecture §2).
//
//   bun apps/app/e2e/serve.ts [media]  prints the URL and the setup link, runs until Ctrl-C; [media]: a media root
//                                      read in place (the test library), else three empty temp folders
//   TEST_DATABASE_URL=…                another Postgres (default: the shared test one)
//   CATODI_TMDB_TOKEN=…                metadata from TMDB; without it titles are known by file name only
//
// `worker: true` also starts a same-host CPU transcode worker (workers/transcode, joining with the token in the data
// folder) with the ffmpeg in .local/tools or on PATH, for the playback flows.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../../..");
const load = (path: string) => import(join(root, path));

export async function start(opts: { dist?: string; media?: string; worker?: boolean } = {}) {
  const dist = opts.dist ?? join(root, "apps/app/dist");
  const data = mkdtempSync(join(tmpdir(), "catodi-app-e2e-"));
  // A given media root is only read: no flow here trashes a file.
  const media = opts.media ?? join(data, "media");
  // Setup offers only folders that hold something; a non-video file keeps the library empty (home shows "Welcome").
  if (!opts.media)
    for (const d of ["filme-de", "film-it", "movies"]) {
      mkdirSync(join(media, d), { recursive: true });
      writeFileSync(join(media, d, "readme.txt"), "not a film");
    }
  const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
  const schema = `app_e2e_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
  const pg = new Bun.SQL(DB, { max: 1 });
  await pg.unsafe(`CREATE SCHEMA "${schema}"`);

  const lines: string[] = [];
  const { createLogger } = await load("core/kernel/index.ts");
  const { notePeer } = await load("core/identity/index.ts");
  /** The server and its web export on one port; a restart builds both again on the same data and port. */
  async function boot(port: number) {
    const { buildApp } = await load("servers/catodi/app.ts");
    const built = await buildApp({
      env: {
        CATODI_DATA: data,
        CATODI_MEDIA: media,
        CATODI_CACHE: join(data, "cache"),
        CATODI_TMDB_TOKEN: process.env.CATODI_TMDB_TOKEN,
        CATODI_TMDB_BASE: process.env.CATODI_TMDB_BASE,
        DATABASE_URL: `${DB}?search_path=${schema}`,
      },
      log: createLogger("warn", (l: string) => {
        lines.push(l);
        // A 500 leaves its stack on stderr, not only in memory (an unexplained tour 500 left no trace).
        if (l.includes(`"level":"error"`)) console.error(l);
      }),
    });
    const app = built.app as { fetch: (req: Request) => Response | Promise<Response> };
    const server = Bun.serve({
      port,
      async fetch(req, srv) {
        const { pathname } = new URL(req.url);
        if (/^\/(api|link|mcp|s|oauth\/(authorize|token|register|revoke)|\.well-known)(\/|$)/.test(pathname)) {
          notePeer(req, srv.requestIP(req)?.address);
          return app.fetch(req);
        }
        const file = Bun.file(join(dist, pathname));
        return pathname !== "/" && (await file.exists())
          ? new Response(file)
          : new Response(Bun.file(join(dist, "index.html")), { headers: { "content-type": "text/html" } });
      },
    });
    return { built, server };
  }
  let up = await boot(Number(process.env.PORT ?? 0));
  const server = up.server;
  const port = server.port as number; // read once: a stopped server no longer knows it
  const url = `http://127.0.0.1:${port}`;
  const setupCode = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/i)?.[1] ?? "";
  const PATH = [resolve(root, ".local/tools"), resolve(root, "../../.local/tools"), process.env.PATH].join(delimiter);
  const worker = opts.worker
    ? Bun.spawn(["bun", join(root, "workers/transcode/main.ts")], {
        env: {
          ...process.env,
          PATH,
          CATODI_SERVER: url,
          CATODI_DATA: data,
          CATODI_CACHE: join(data, "cache"),
          CATODI_FFMPEG: Bun.which("ffmpeg", { PATH }) ?? "ffmpeg",
        },
        stdout: "ignore",
        stderr: "ignore",
      })
    : null;
  // Ctrl-C or SIGTERM mid-run still drops the schema, stops the worker and removes the data folder, for every caller
  // (tools/e2e/signals.ts; INFRA-29). Run once: a caller's finally and the signal share it.
  const { cleanupOnSignal } = await load("tools/e2e/signals.ts");
  const stop: () => Promise<void> = cleanupOnSignal(async () => {
    worker?.kill("SIGTERM");
    await worker?.exited;
    up.server.stop(true);
    await up.built.close();
    await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await pg.close();
    rmSync(data, { recursive: true, force: true });
  });

  return {
    url,
    setupCode,
    media,
    /** This run's database (its own schema), for a flow that seeds what no route writes (household.ts: ratings). */
    database: `${DB}?search_path=${schema}`,
    /** The booted modules' handles, for a flow that registers a fake (requests.ts: a CRP connector). */
    get handles() {
      return up.built.booted.handles as Map<string, unknown>;
    },
    /**
     * The server process dying and starting again (the staging redeploy): every connection is cut, the in-memory
     * state (live jobs, caches) is gone, the database, the data folder and the worker stay. Down for `downMs`.
     */
    async restart(downMs = 0) {
      up.server.stop(true);
      await up.built.close();
      await Bun.sleep(downMs);
      up = await boot(port);
    },
    stop,
  };
}

if (import.meta.main) {
  const s = await start({ media: process.argv[2] });
  console.log(`${s.url}\nsetup: ${s.url}/setup#code=${s.setupCode}`); // Ctrl-C stops it (cleanupOnSignal)
}
