# Catodi Music server

The composition root of Catodi Music (architecture §2, D13): core plus `products/music`, mounted on one
`OpenAPIHono` app, served on port 7787 inside its container (`main.ts`; `deploy/compose.music.yaml` publishes 8097).
Its own database, accounts, sign-in and `/mcp`; nothing is shared with the Catodi server.

- `MODULES` in `app.ts` is the list; `boot` sorts it by `needs`. Core as in `servers/catodi` without `core.workers`
  (D21: no transcode worker; the image carries an audio-only ffmpeg), then `MUSIC_MODULES`.
- The kernel is core's with one change: `DATABASE_URL` defaults to `postgres://postgres@postgres/catodi-music`.
- Errors: every thrown error becomes `application/problem+json`; an unknown path is `server.not-found`.
- `/mcp` is mounted after boot with every module's tools and answers as `catodi-music`; `/api/v1/events` is core's
  event stream. Jobs start once every module is up.
- **Hello** answers `product: "catodi-music"`, so Catodi's apps never offer this server and the Music app offers only Music servers (D28; no mDNS).
- `main.ts` tees every log line into music.admin's buffer (the admin log viewer, `GET /api/v1/logs`).
- The Music app's web export on the same origin (`web.ts`, beside the bundle in the image at `/app/web`, else
  `apps/music/dist`): `index.html` for every path the app routes itself (`APP_ROUTES`; `web.test.ts` checks it
  against the app's screens), Expo's hashed files cached for good, the rest revalidated, no framing; an API path or
  a missing file falls through to the API's 404. A server built without the app serves nothing there.

## CLI (`cli.ts`)

`bun cli.js export [file|-]` and `bun cli.js import <file> [--dry-run]`: Music's household bundle (core/backup spec,
[products/music/admin/spec.md](../../products/music/admin/spec.md)). A nightly `.dump` goes back with `pg_restore --single-transaction` (a failure leaves the database empty).

## System routes (no sign-in)

| Route | Answer |
|---|---|
| `GET /api/v1/health` | `{ status: "ok" }` |
| `GET /api/v1/version` | `{ version, minAppVersion, workerProtocol: 0, commit, notices, source? }` (0: no workers; the rest as in Catodi, D31) |
| `GET /api/v1/hello` | `{ name, id, product }` to find the server |
| `GET /api/v1/openapi.json` | The contract as OpenAPI 3.1, built from the mounted routes |
| `GET /robots.txt` | `User-agent: *` / `Disallow: /`. Never in a search index (owner, 5 Dec 2026): every response also carries `X-Robots-Tag: noindex, nofollow` (core/kernel/robots.ts, wired in `main.ts`). |

MCP tool `server_status` (`admin.read`): name, version info, uptime in seconds and the modules running.

## Image

`servers/music/Dockerfile`, built from the repo root: the LGPL audio ffmpeg and `fpcalc` (media stage), the Music app's web export (app stage, on Node like Catodi's clients stage), the Bun bundle of
`main.ts`, `pg_dump` for core/backup. `music.yml` builds it without pushing until the
wave 8 switch-over.
