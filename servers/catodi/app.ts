// Composition root of the Catodi server (architecture §2): core plus the video product, mounted on one Hono app.
import { accessModule } from "@catodi/access";
import { auditModule } from "@catodi/audit";
import { type Backup, backupModule } from "@catodi/backup";
import { system } from "@catodi/contract";
import { filesModule } from "@catodi/files";
import { identityModule, notePeer, peerOf } from "@catodi/identity";
import { type Jobs, jobsModule } from "@catodi/jobs";
import { LONG_POLL_MS, workersModule } from "@catodi/jobs/workers";
import {
  boot,
  defineModule,
  kernelErrors,
  kernelModule,
  type Logger,
  licencesText,
  type McpToolContext,
  type Module,
  noteRoute,
  Problem,
  type Product,
  problemResponse,
} from "@catodi/kernel";
import { type Db, dbModule } from "@catodi/kernel/db";
import { type Events, eventsModule } from "@catodi/kernel/events";
import { mailModule } from "@catodi/mail";
import { type Mcp, mcpModule } from "@catodi/mcp";
import { profilesModule } from "@catodi/profiles";
import { requestsModule } from "@catodi/requests";
import { type Settings, serverName, settingsModule } from "@catodi/settings";
import { shareModule } from "@catodi/share";
import { tokenboxModule } from "@catodi/tokenbox";
import { PROTOCOL } from "@catodi/transcode";
import { type Lists, listsModule, VIDEO_MODULES } from "@catodi/video";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import pkg from "./package.json" with { type: "json" };

export const VERSION = pkg.version;
/** Raised by hand when a change breaks older apps (architecture §8). */
export const MIN_APP_VERSION = "0.0.0";
export const WORKER_PROTOCOL = PROTOCOL;
/** What core names this server after (kernel Product): 7787 is what deploy/compose.yaml publishes. */
export const PRODUCT: Product = { name: "Catodi", appScheme: "catodi", port: 7787 };
/** Bun.serve drops a request that sends no bytes for 10 s by default; worker claims long-poll for LONG_POLL_MS. */
export const IDLE_TIMEOUT_S = Math.ceil(LONG_POLL_MS / 1000) + 5;
/**
 * Bun.serve refuses bodies over 128 MiB by default, yet a remote worker hands in a prepared MP4 of many GiB; the
 * outputs route streams it to a .part file. Bun's cap is lifted to this, and `buildApp` keeps 128 MiB on every other
 * route, since those parse bodies in memory.
 */
export const MAX_BODY_BYTES = 2 ** 40;
const ROUTE_BODY_BYTES = 128 * 1024 * 1024;
const OUTPUTS = /^\/api\/v1\/workers\/[^/]+\/jobs\/[^/]+\/attempts\/[^/]+\/outputs\/[^/]+$/;

export type App = OpenAPIHono;

/** What tv-web calls besides hello: its sign-in by code, Me and the profile picker (apps/tv-web/spec.md). */
const TV_ROUTES = [
  "/api/v1/device-codes",
  "/api/v1/device-codes/poll",
  "/api/v1/me",
  "/api/v1/profiles",
  "/api/v1/profiles/*",
  // The TV player (W3.8): sessions, heartbeats, tracks, report; and the capability URLs it plays, whose playlists,
  // segments and WebVTT hls.js and `<video crossorigin>` fetch from file://.
  "/api/v1/playback-sessions",
  "/api/v1/playback-sessions/*",
  "/s/*",
  // My list and collections on the TV (W4.9): read, and the title page's My list toggle.
  "/api/v1/me/lists",
  "/api/v1/me/lists/*",
  "/api/v1/me/watchlist/*",
  "/api/v1/collections",
  "/api/v1/collections/*",
  // The TV's request status on a title page (W4.4): the person's own requests, read only.
  "/api/v1/requests",
  // Continue watching on Home, and the title page's resume point and next-up episode with their progress.
  "/api/v1/me/next-up",
  "/api/v1/me/next-up/*",
  "/api/v1/me/play-states/*",
  "/api/v1/me/playback-settings",
  // Sign-out from the TV's settings (W9.2, TvSignOut): ends this TV's session on the server.
  "/api/v1/auth/sign-out",
  // Search, the person page and the title page's "Mehr wie das": the W9.9 test of every path tv-web calls found them
  // closed (the C1's webOS let them through; a browser-hosted tv-web showed "not reachable").
  "/api/v1/search",
  "/api/v1/people/*",
  "/api/v1/titles/*/related",
  // The title page's Version row (owner, 13 Dec 2026): the pick is remembered for the profile.
  "/api/v1/me/titles/*/version",
  // Play on TV (products/video/remote): the TV's long poll and its state reports.
  "/api/v1/remote/*",
];

const systemModule = defineModule<App>({
  id: "catodi.system",
  needs: ["core.settings"],
  start: (ctx) => {
    settings = ctx.need(settingsModule);
  },
  routes(app) {
    app.openapi(system.health, (c) => c.json({ status: "ok" as const }));
    app.openapi(system.version, (c) => c.json(versionInfo()));
    app.openapi(system.hello, (c) => c.json({ name: name(), id: settings.serverId(), product: "catodi" as const }));
    app.openapi(system.licences, (c) => {
      licences ??= licencesText();
      return c.text(licences);
    });
    app.openapi(system.openapi, (c) => c.json(document(app)));
  },
  mcpTools: [
    {
      name: "server_status",
      description:
        "This server's name (server.name, else the host name; what the apps show), version and status. Admins (admin.read) also see the oldest app version it accepts, the transcode worker protocol and uptime; modules: true adds the modules running. Call it first.",
      scope: ["read", "admin.read"],
      input: z.object({ modules: z.boolean().optional() }),
      run: async (input: { modules?: boolean }, ctx: McpToolContext) =>
        // read: only what /api/v1/hello, version and health already show anyone.
        !ctx.scopes?.includes("admin.read")
          ? { name: name(), version: VERSION, status: "ok" as const, source: SOURCE.source }
          : {
              name: name(),
              status: "ok" as const,
              ...versionInfo(),
              uptimeS: Math.round(process.uptime()),
              ...(input.modules ? { modules: MODULES.map((m) => m.id) } : {}),
            },
    },
  ],
});

// The latest boot wins (one server per process), as in the core modules.
let settings: Settings;
const name = () => serverName(settings.get<string>("server.name"), PRODUCT.name);
// The image build stamps CATODI_BUILD (its Dockerfile); the links offer this build's source to everyone (AGPL §13).
const SOURCE = system.sourceLinks(process.env.CATODI_BUILD);
let licences: string | undefined;
const versionInfo = () => ({
  version: VERSION,
  minAppVersion: MIN_APP_VERSION,
  workerProtocol: WORKER_PROTOCOL,
  ...SOURCE,
});

/** Every module this server runs, in any order: boot sorts them by `needs`. */
export const MODULES: Module<App>[] = [
  kernelModule,
  dbModule,
  eventsModule,
  jobsModule,
  workersModule,
  mcpModule,
  systemModule,
  tokenboxModule,
  auditModule,
  settingsModule,
  mailModule,
  accessModule,
  identityModule,
  profilesModule,
  filesModule,
  shareModule,
  requestsModule,
  backupModule,
  ...VIDEO_MODULES,
];

/** The OpenAPI document of the mounted routes; tools/contract commits it as openapi.json. */
export const document = (app: App) =>
  app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "Catodi", version: VERSION } });

export async function buildApp(opts: { env: Record<string, string | undefined>; log: Logger }) {
  const app: App = new OpenAPIHono({
    defaultHook: (result) => {
      if (!result.success && result.target === "param") throw new Problem(kernelErrors.noSuchId);
      if (!result.success)
        // The issues name fields, never values, so they are safe to return.
        throw new Problem(kernelErrors.invalidInput, {
          issues: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        });
    },
  });
  // First, so it sees the request as the server got it: the route pattern that answered, for the request line.
  app.use("*", async (c, next) => {
    const raw = c.req.raw;
    await next();
    noteRoute(raw, routePath(c));
  });
  const limit = bodyLimit({
    maxSize: ROUTE_BODY_BYTES,
    onError: () => {
      throw new Problem(kernelErrors.bodyTooLarge);
    },
  });
  // A body without Content-Length (chunked) is read into a new Request; the TCP peer noted on the old one goes with it,
  // or every chunked client would share one throttle key and lose its address (W5.6).
  app.use("*", (c, next) => {
    if (OUTPUTS.test(c.req.path)) return next();
    const first = c.req.raw;
    return limit(c, () => {
      if (c.req.raw !== first) notePeer(c.req.raw, peerOf(first));
      return next();
    });
  });
  // Open to every origin: packaged tv-web runs from file:// and probes the LAN for servers (architecture §1), then
  // signs in by device code and calls with a bearer token. No credentials are allowed, so no cookie rides along.
  // Registered before boot so it runs ahead of every module's middleware and routes.
  // Every bearer call from file:// is preflighted; Max-Age lets Chromium keep each answer for its 2 h cap, so a TV
  // pays the extra round trip once per URL, not on every screen, poll and heartbeat (TV-6).
  for (const path of [system.health.path, system.hello.path, system.version.path, ...TV_ROUTES])
    app.use(path, cors({ maxAge: 7200 }));
  // tv-web's screens: it keeps the last body per screen and revalidates with If-None-Match, so it must read the ETag.
  app.use("/api/v1/screens/*", cors({ exposeHeaders: ["ETag"], maxAge: 7200 }), async (c, next) => {
    await next();
    // The screens' etag middleware answers a match with a fresh 304 that drops cors' headers; put them back.
    if (c.res.status === 304) {
      c.res.headers.set("access-control-allow-origin", "*");
      c.res.headers.set("access-control-expose-headers", "ETag");
    }
  });
  // Hono's body validator throws a 400 HTTPException for a body that is not JSON: invalid input, not a server error.
  app.onError((err) =>
    problemResponse(
      err instanceof HTTPException && err.status === 400 ? new Problem(kernelErrors.invalidInput) : err,
      opts.log,
    ),
  );
  const booted = await boot(MODULES, { app, env: opts.env, log: opts.log, product: PRODUCT });
  // An imported My list subject shows its TMDB name, year and poster (core/backup merge).
  (booted.handles.get(backupModule.id) as Backup).useDescribe((booted.handles.get(listsModule.id) as Lists).describe);
  // Jobs run only once every module is up (core/jobs: a due job must find the module that owns it started).
  (booted.handles.get(jobsModule.id) as Jobs).start();
  const mcp = (booted.handles.get(mcpModule.id) as Mcp).handler({
    tools: booted.mcpTools,
    server: { name: "catodi", version: VERSION },
    app: "video",
  });
  app.all("/mcp", (c) => mcp(c.req.raw));
  // Live updates for signed-in sessions; core/identity authorises each stream (core/kernel/events spec).
  const events = booted.handles.get(eventsModule.id) as Events;
  app.get("/api/v1/events", (c) => events.handler(c.req.raw));
  app.notFound(() => problemResponse(new Problem(kernelErrors.notFound)));
  /** Stops the job runner and the event hub, then closes the database. */
  const close = async () => {
    await (booted.handles.get(jobsModule.id) as Jobs).stop();
    await (booted.handles.get(eventsModule.id) as Events).stop();
    await (booted.handles.get(dbModule.id) as Db).close();
  };
  return { app, booted, close };
}
