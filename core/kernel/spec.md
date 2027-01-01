# Kernel

The part of core every server loads first: the module registry, settings and environment declarations, the masked
JSON log and problem+json errors, and the database (`core.db`, in `db/`). The event outbox and SSE hub are `core.events`, in `events/` (spec there).
IDs live in `packages/ids` (spec: `docs/specs/ids.md`).

## Modules

- A module is declared once with `defineModule({ id, needs, start, routes, jobs, settings, env, errors, mcpTools })`.
- At boot the server's composition root calls `boot(modules, { app, env, log, product })`. It checks every declaration,
  sorts the modules so each comes after the modules it `needs`, reads the environment, then runs each `start` and
  mounts its `routes` on the app. `product` (`{ name, appScheme, port }`: Catodi `catodi` 7787, Catodi Music
  `catodi-music` 8097) reaches every module as `ctx.product`: what people read, the native app link, the published port.
- **Fail fast, all at once.** Anything wrong stops the boot with one `BootError` that lists every problem: a needed
  module that is not enabled, modules that need each other in a circle, an MCP tool name that is not snake_case, a setting without `reason` or `effect`, a
  setting key that is not `<area>.<name>`, a default that does not match its schema, the same setting, environment
  variable, error code, job or MCP tool declared twice, an MCP tool without a description, a required environment
  variable that is not set.
- A module may declare `schema`: the exports of its Drizzle schema file (tables and enums). The registry merges them
  (an export name declared twice stops the boot) and hands the merged schema to every `start` as `ctx.schema`.
- A module reaches another only through `ctx.need(otherModule)`, which returns what the other module's `start`
  returned, and only for modules listed in its `needs`.

## Settings and environment

- `defineSetting({ key, schema, default, reason, effect, secret? })`. `reason` says which household needs it and why
  a default cannot do it; `effect` says what changes and when. A secret setting is write-only: the API and MCP say
  "set" or "not set". Values are stored by `core/settings`.
- `defineEnv({ name, default?, reason, effect, secret? })`. Read once at start; an empty value counts as unset. A
  variable without a default is required.
- The kernel declares `DATABASE_URL` (default `postgres://postgres@postgres/catodi`, the bundled Postgres).
  It also declares `CATODI_DATA` (default `/data`): the folder for the server's own files.
- `bun run reference` writes `docs/reference/settings.md`, `env.md` and `errors.md` from the registry;
  `tools/gen-reference`'s test fails when they are stale.

## Log

- One JSON line per event: the caller's fields, then `time`, `level` and `msg`, which a caller field cannot
  overwrite. Levels: debug, info, warn, error.
- Never secret: a field whose name looks secret (authorization, cookie, token, secret, password, API key,
  signature) is written as `[redacted]`, at any depth; past depth 4 a subtree is `[truncated]`. A Catodi bearer token
  (`ctk_<kind>_…`) is masked inside every string, the message and error stacks included.
- `logRequest(log, req, res, ms, web?)` writes one line per request: method, the route pattern that answered
  (`/api/v1/albums/:al`, noted by each server's first middleware through `noteRoute`; `web` for the web files, `-`
  when no route did), status and the duration in ms; never the raw path or the query, which carry IDs and tokens.
  A 4xx or 5xx with a problem body adds its `code` and `params` (masked like every field), so a refused step can be
  traced from the log alone. A 5xx is an `error` line (`request`), one slower than `SLOW_REQUEST_MS` (1 s) a `warn`
  (`slow request`), a fine answer on a machine route (`/api/v1/health`, `/api/v1/workers/…`) `debug`,
  everything else `info` (`request`).

## Files

`rangeResponse` (`range.ts`) answers a file by one byte range (200, 206, 416; 404 when it cannot be read), for players,
downloads and workers on another machine. One slow disk must not stop the server, and `Bun.file` opens and sends on the
main thread: a player's answer first reads a little there off the main thread, which wakes a sleeping disk; a worker's
answer is read off the main thread to its end, and goes out chunked (its size is in `Content-Range`).

## Clean stop

`stopOnSignal(server, close, log)` (`shutdown.ts`), called by both servers' `main.ts`: on SIGTERM or SIGINT it stops
accepting, gives requests in flight 500 ms, cuts what is still open (streams, SSE, long polls), then runs the app's
`close` (jobs, events, database) and exits 0, after 2 s at the latest.

## Errors

- RFC 9457 `application/problem+json`: `{ type, title, status, code, params, detail?, next? }`. `type` is
  `urn:catodi:error:<code>`. `code` is `<area>.<kebab-case>` and stable; clients translate it. `title` is English,
  for developers and the reference. `next` names the MCP tool an agent should call next.
- Handlers throw `new Problem(def, params, detail?)`. `problemResponse(err, log)` turns a `Problem` into its
  response; anything else becomes `server.internal-error` with no message in the body, and the error is logged
  (masked).
- Kernel codes: `server.internal-error` (500), `server.not-found` (404), `server.invalid-input` (400).

## MCP tools

`McpTool` (`name`, `description`, `scope` from `AGENT_SCOPES`, optional zod `input`, `covers`, `run`) is declared
here so modules can list `mcpTools`; core/mcp serves them (see its spec).

## Database (`@catodi/kernel/db`)

- Postgres 17 (`pgvector/pgvector:pg17`) through `postgres.js` and Drizzle `pg-core`. `dbModule` (`core.db`) comes
  right after `core.kernel`; modules with tables list it in `needs` and get `{ sql, db, close }` from
  `ctx.need(dbModule)`. It connects to `DATABASE_URL`.
- **Migrations** (D25, amends principle 5). The Drizzle schema is the truth. `ddl(schema)` turns it into DDL (enums,
  tables, then foreign keys and indexes; nothing schema-qualified) and builds the throwaway schema of every test file.
  The servers do not use it: drizzle-kit (`drizzle.config.ts`, `SERVER=catodi|music`) writes SQL migrations into
  `servers/<server>/migrations` (drizzle-kit's layout: `NNNN_name.sql`, `meta/_journal.json` and snapshots), the image
  ships that folder next to the bundle, and `CATODI_MIGRATIONS` names it (`main.ts` and `cli.ts` set it; tests leave it
  empty and get the DDL).
  - `bun run migration [name]` generates the next migration of each server; `bun run migration:check` (a step of
    `bun run check`) fails when the schema differs from them. A branch that changes the
    schema generates its own; on a number clash the later one is generated again. drizzle-kit cannot see raw `sql` in a schema (the text search configurations) or express a
    rename or a destructive change: that SQL is written by hand into the generated file (the baseline starts with the
    full-text configurations). `tools/migration`'s test applies each server's migrations and compares them with the
    Drizzle schema, so a hand-written part cannot drift.
  - At start `migrate` holds an advisory lock for the current schema, then in one transaction:
    - no tables: applies every migration and records each `tag` and a hash of its file in `catodi_migrations`;
    - `catodi_migrations` holds a prefix of the folder: applies the rest (a failing statement rolls the whole start back);
    - a database the old hash method made (`catodi_schema`): when its enums, columns, constraints and indexes equal what
      the first migration (the baseline) builds, the baseline is recorded as applied, the old mark dropped and the rest
      applied, so staging keeps its data;
    - a recorded migration that was changed, or one this server does not have, or tables that are not Catodi's: stops
      the boot with a `BootError` (export, reset, import). With `CATODI_RESET_ON_SCHEMA_CHANGE=1` (staging's emergency
      option) a Catodi database in those cases is wiped and rebuilt; a database without Catodi's marks never is.
    The migration SQL is run with `"public".` stripped (drizzle-kit writes it) so it builds in the `search_path` schema.
- **Collations** (`collation.ts`): a Postgres image with another C library or ICU sorts text differently (glibc 2.36 →
  2.41 with the image's move to a newer Debian). Postgres only warns, while an index built before can miss rows or let
  duplicates in, and `CREATE DATABASE` (a restore) is refused. So at start, before the migrations, one query (a few ms)
  compares the recorded versions with the library's for the server's database, `<name>_before_restore`, `postgres` and
  `template1`. Where they differ: under an advisory lock (the second server waits, then finds it done) every index that
  sorts text by language is rebuilt (`REINDEX INDEX`, rows untouched; 1.7 s for 2 000 titles with 15 000 episodes), then the versions are
  refreshed. An index that cannot be rebuilt (duplicates the old one hid, 23505; a table locked for over 10 s) is logged
  with its name, table and code, never the row; the others are still done, the version stays as it was, the server
  starts, and the next start tries again. A role that does not own the database logs the SQL its owner must run.
- **No JIT**: every connection sets `jit = off`. Compiling a query with many parts took far longer than running it
  (Music's charts: 250 ms, of which 30 ms were work).
- `bun run db:reset -- --yes` (`tools/dev/reset.ts`) drops and recreates the current schema of `DATABASE_URL` (by
  default the dev Postgres). Without `--yes` it only says what it would delete.
- Tests: `testDb(schema)` from `tools/testdb` gives each test file its own Postgres schema, built from the same DDL,
  on `TEST_DATABASE_URL` (default: the agent container's shared test Postgres); `drop()` removes it.
- Dev: `bun run dev` (`tools/dev`) starts Postgres from `deploy/compose.dev.yaml` on `127.0.0.1:54329`, generates the
  fixtures once when ffmpeg is on PATH, then runs every piece the checkout has with `DATABASE_URL` set: the "dev"
  script of `servers/catodi` and `workers/transcode`, and a fake Radarr and Sonarr.
