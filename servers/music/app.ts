// Composition root of the Catodi Music server (architecture §2, D13): core plus the music product, mounted on one Hono
// app, with its own database, sign-in and /mcp. No transcode workers (D21): the image carries an audio-only ffmpeg.
import { accessModule } from "@catodi/access";
import { auditModule } from "@catodi/audit";
import { backupModule } from "@catodi/backup";
import { MCP_EXEMPT, system } from "@catodi/contract";
import { filesModule } from "@catodi/files";
import { identityModule, notePeer, peerOf } from "@catodi/identity";
import { type Jobs, jobsModule } from "@catodi/jobs";
import {
  boot,
  DATABASE_URL,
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
import { MUSIC_MODULES, musicDuplicatesTool } from "@catodi/music";
import { profilesModule } from "@catodi/profiles";
import { requestsModule } from "@catodi/requests";
import { type Settings, serverName, settingsModule } from "@catodi/settings";
import { shareModule } from "@catodi/share";
import { tokenboxModule } from "@catodi/tokenbox";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import pkg from "./package.json" with { type: "json" };

export const VERSION = pkg.version;
/** Raised by hand when a change breaks older apps (architecture §8). */
export const MIN_APP_VERSION = "0.0.0";
/** Music runs no transcode workers (D21), so no worker speaks to it: 0 is "none". */
export const WORKER_PROTOCOL = 0;
/** What core names this server after (kernel Product): it listens on 7787 in its container, deploy/compose.music.yaml
 * publishes 8097, and its app opens `catodi-music://auth` after a native SSO sign-in. */
export const PRODUCT: Product = { name: "Catodi Music", appScheme: "catodi-music", port: 8097 };
export const MUSIC_DATABASE_URL = "postgres://postgres@postgres/catodi-music";
/** Bun.serve drops a request silent for 10 s by default; the event stream's keep-alive comes every 25 s. */
export const MAX_IDLE_S = 30;
/** Every body is parsed in memory here; nothing uploads large files to Music. */
const BODY_BYTES = 128 * 1024 * 1024;

export type App = OpenAPIHono;

/** The kernel with Music's own database default (architecture §4): same module, other default. */
const musicKernel: Module<App> = {
  ...kernelModule,
  env: (kernelModule.env ?? []).map((e) =>
    e.name === DATABASE_URL.name
      ? { ...e, default: MUSIC_DATABASE_URL, effect: "The Postgres database Catodi Music uses. Read once at start." }
      : e,
  ),
};

// ponytail: a copy of servers/catodi's catodi.system (INFRA-5 in docs/handoff.md: move both into one core module).
const systemModule = defineModule<App>({
  id: "music.system",
  needs: ["core.settings"],
  start: (ctx) => {
    settings = ctx.need(settingsModule);
  },
  routes(app) {
    app.openapi(system.health, (c) => c.json({ status: "ok" as const }));
    app.openapi(system.version, (c) => c.json(versionInfo()));
    app.openapi(system.hello, (c) =>
      c.json({ name: name(), id: settings.serverId(), product: "catodi-music" as const }),
    );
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
        "This server's name (server.name, else the host name; what the apps show), version and status. Admins (admin.read) also see the oldest app version it accepts and uptime; modules: true adds the modules running. Call it first.",
      scope: ["read", "admin.read"],
      input: z.object({ modules: z.boolean().optional() }),
      run: async (input: { modules?: boolean }, ctx: McpToolContext) =>
        // read: only what /api/v1/hello, version and health already show anyone.
        !ctx.scopes?.includes("admin.read")
          ? { name: name(), version: VERSION, status: "ok" as const, source: SOURCE.source }
          : {
              name: name(),
              status: "ok" as const,
              version: VERSION,
              minAppVersion: MIN_APP_VERSION,
              ...SOURCE,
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
  musicKernel,
  dbModule,
  eventsModule,
  jobsModule,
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
  ...MUSIC_MODULES,
];

/** Core MCP tools Music does not serve: its media stays read-only to agents (duplicate_resolve can trash a file). */
export const HIDDEN_TOOLS = ["duplicate_resolve"];
/** The admin routes only a hidden tool covers: people still use them in the app. */
const AGENT_READ_ONLY = new Set(["dismissDuplicate", "trashVersion"]);

/** The OpenAPI document of the mounted routes. */
export function document(app: App) {
  const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "Catodi Music", version: VERSION } });
  for (const item of Object.values(doc.paths ?? {}))
    for (const op of Object.values(item ?? {}) as { operationId?: string; [MCP_EXEMPT]?: string }[])
      if (op?.operationId && AGENT_READ_ONLY.has(op.operationId))
        op[MCP_EXEMPT] = "Music's media stays read-only to agents; a person settles duplicates in the app.";
  return doc;
}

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
    maxSize: BODY_BYTES,
    onError: () => {
      throw new Problem(kernelErrors.bodyTooLarge);
    },
  });
  // A chunked body is read into a new Request; the TCP peer noted on the old one goes with it (servers/catodi, W5.6).
  app.use("*", (c, next) => {
    const first = c.req.raw;
    return limit(c, () => {
      if (c.req.raw !== first) notePeer(c.req.raw, peerOf(first));
      return next();
    });
  });
  // Hello is open to every origin, without credentials.
  for (const path of [system.health.path, system.hello.path]) app.use(path, cors());
  // Hono's body validator throws a 400 HTTPException for a body that is not JSON: invalid input, not a server error.
  app.onError((err) =>
    problemResponse(
      err instanceof HTTPException && err.status === 400 ? new Problem(kernelErrors.invalidInput) : err,
      opts.log,
    ),
  );
  const booted = await boot(MODULES, { app, env: opts.env, log: opts.log, product: PRODUCT });
  // Jobs run only once every module is up (core/jobs: a due job must find the module that owns it started).
  (booted.handles.get(jobsModule.id) as Jobs).start();
  // Music's duplicates are music_health's (same audio, same album position), not core.files' pairs of items.
  booted.mcpTools.set(musicDuplicatesTool.name, musicDuplicatesTool);
  for (const name of HIDDEN_TOOLS) booted.mcpTools.delete(name);
  const mcp = (booted.handles.get(mcpModule.id) as Mcp).handler({
    tools: booted.mcpTools,
    server: { name: "catodi-music", version: VERSION },
    app: "music",
  });
  app.all("/mcp", (c) => mcp(c.req.raw));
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
