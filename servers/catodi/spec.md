# Catodi server

The composition root (architecture §2): the modules Catodi runs, mounted on one `OpenAPIHono` app, served on port
7787 (`main.ts`).

- `MODULES` in `app.ts` is the list; `boot` sorts it by `needs`. `tools/gen-reference`, `tools/contract` and
  `tools/mcp-coverage` all read it, so the docs, the contract and the coverage check see what the server runs.
- Errors: every thrown error becomes `application/problem+json` (`problemResponse`); an unknown path is
  `server.not-found`; a request that fails its route's schema is `server.invalid-input` with field paths only.
- `/mcp` is mounted after boot with every module's tools (core/mcp spec).
- The web clients (`web.ts`, used by `main.ts`): the app's web export at `/` and tv-web at `/tv/` (its own-origin
  discovery then finds the server). The app's `index.html` answers only the paths the app routes (`APP_ROUTES`: `/`,
  `/setup`, `/join`, `/recover`, `/connect`, `/profiles`, `/sign-in`, `/approve-tv`, `/approve/*`, `/settings/*`,
  `/admin/*`; a test keeps it in sync with `apps/app/app`), so the setup, invite, recovery and approval links open on
  this origin; any other path, a missing file, `/api`, `/link` and `/mcp` fall through to the API (404 problem). Expo's
  hashed files (`/_expo/`, `/assets/`) are `Cache-Control: public, max-age=31536000, immutable`; `index.html` and
  tv-web's fixed names are `no-cache`. The app export carries `.br`/`.gz` next to its text files (`tools/precompress.ts`,
  after route-preload in `postexport:web`); a file goes out as br, then gzip, when `Accept-Encoding` takes it and the
  variant exists, with `Content-Encoding`, `Vary: accept-encoding` and the original's type; a range request gets the
  file itself. The folders are `web/` and `tv/` next to the bundle (the image's `clients`
  stage builds them), else the workspace builds (`apps/app/dist`, `apps/tv-web/dist/web`); none built, none served.
  Every page answers with `frame-ancestors 'none'` and `X-Frame-Options: DENY`.

## Host CLI (`cli.ts`, in the image `docker compose exec catodi bun cli.js …`)

| Command | Does |
|---|---|
| `agent-token create <name> [scopes] \| revoke <ag_…\|name> \| list` | Agent tokens for the first admin (core/mcp spec). |
| `password-mode everyone` | The way back from `blocked` (auth spec §4): writes `auth.passwordMode` to its default straight in the database as `system`, with its `setting.changed` activity row. A running server reads settings at start, so restart it afterwards. |

## System routes (no sign-in)

| Route | Answer |
|---|---|
| `GET /api/v1/health` | `{ status: "ok" }` |
| `GET /api/v1/version` | `{ version, minAppVersion, workerProtocol, commit, notices, source? }` (D31: `source` only once the repo is public; `notices` is `/api/v1/licences`, the server's own licence texts as plain text). `version` is this package's; `minAppVersion` is raised by hand when a change breaks older apps; `workerProtocol` is the transcode protocol number workers must match exactly. |
| `GET /api/v1/licences` | Plain text, no sign-in: `LICENSE`, `LICENSE-EXCEPTION.md` and `THIRD-PARTY-NOTICES.md`, copied into the image (`core/kernel` `licences.ts`). |
| `GET /api/v1/hello` | `{ name, id, product }` to find the server: the setting `server.name` (empty: the host name) and the server ID that core/settings makes once at first start. |
| `GET /api/v1/openapi.json` | The contract as OpenAPI 3.1, built from the mounted routes. |
| `GET /robots.txt` | `User-agent: *` / `Disallow: /`. Never in a search index (owner, 5 Dec 2026): every response also carries `X-Robots-Tag: noindex, nofollow` (core/kernel/robots.ts, wired in `main.ts`). |

MCP tool `server_status` (`admin.read`): name, version info, uptime in seconds and the modules running.

**Hello:** `GET /api/v1/hello` answers name, server ID and `product: "catodi"`, open to every origin: the apps' typed-address check and their quiet network sweep accept only their own product (D28; no mDNS).

## Contract

`bun run contract` writes `servers/catodi/openapi.json` (committed) and `packages/client/catodi.gen.ts` (types for
`openapi-fetch`). `tools/contract`'s test fails when either is stale, so a schema change without regenerating fails
the check.
