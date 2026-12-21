# syntax=docker/dockerfile:1.12
# The `catodi` image: core and the video product bundled by Bun into one file, the web clients next to it (the app's
# Expo web export at /, tv-web at /tv/, servers/catodi/web.ts), no ffmpeg (probe is a worker job, architecture §12). Build from the repo root: docker buildx build -f servers/catodi/Dockerfile -t catodi .
# BuildKit is required (cache mount). Limits and figures: deploy/gitea-runner-limits.md.
ARG BUN_IMAGE=oven/bun:1.4.5-alpine

# --- clients: the app's web export (Expo's CLI needs real Node) and tv-web, on the CI app stage's image ---
FROM node:24-bookworm-slim AS clients
COPY --from=oven/bun:1.4.5 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /src
ENV BUN_INSTALL_CACHE_DIR=/bun-cache
COPY . .
RUN --mount=type=cache,target=/bun-cache \
    bun install --frozen-lockfile --filter @catodi/app --filter @catodi/tv-web
# The commit (deploy/ci.sh passes it): both web bundles name it in every playback report. Declared after the install
# so a new commit keeps its cache.
ARG CATODI_BUILD=dev
RUN cd apps/app && EXPO_PUBLIC_CATODI_BUILD=$CATODI_BUILD bun run export:web --max-workers 2 \
  && cd ../tv-web && CATODI_BUILD=$CATODI_BUILD bun run build

# --- bundle: install the server's dependencies only, then bundle the entry points (a missing import fails here) ---
FROM ${BUN_IMAGE} AS bundle
WORKDIR /src
ENV BUN_INSTALL_CACHE_DIR=/bun-cache
COPY . .
RUN --mount=type=cache,target=/bun-cache bun install --frozen-lockfile --production --filter @catodi/server
# main.js serves; cli.js is `docker compose exec catodi bun cli.js agent-token create <name>` (also export, import,
# restore: core/backup spec).
RUN bun build --target=bun --minify-syntax --sourcemap=linked --outdir /out \
    servers/catodi/main.ts servers/catodi/cli.ts

# --- runtime: bun and the bundle; /data and /cache belong to uid 1000, the same uid as the worker image ---
FROM ${BUN_IMAGE}
# pg_dump and pg_restore for the nightly backup and `catodi restore` (core/backup), matching compose's Postgres 17.
RUN apk add --no-cache postgresql17-client
RUN mkdir /data /cache && chown bun:bun /data /cache
COPY --from=bundle /out /app
# The licences /api/v1/licences serves (core/kernel licences.ts).
COPY LICENSE LICENSE-EXCEPTION.md THIRD-PARTY-NOTICES.md /app/
# The SQL migrations the server applies at start (core/kernel spec, D25).
COPY --from=bundle /src/servers/catodi/migrations /app/migrations
COPY --from=clients /src/apps/app/dist /app/web
COPY --from=clients /src/apps/tv-web/dist/web /app/tv
# The same commit for the server: /api/v1/version links its source (AGPL section 13).
ARG CATODI_BUILD=dev
ENV NODE_ENV=production CATODI_BUILD=$CATODI_BUILD
# The published image's own TMDB token (owner, 13 Dec 2026); empty in any other build. A household's own value wins.
ARG CATODI_TMDB_TOKEN=
ENV CATODI_TMDB_TOKEN=$CATODI_TMDB_TOKEN
WORKDIR /app
USER bun
EXPOSE 7787
HEALTHCHECK --interval=5s --timeout=3s --start-period=60s \
  CMD wget -qO- http://127.0.0.1:7787/api/v1/health >/dev/null || exit 1
CMD ["bun", "main.js"]
