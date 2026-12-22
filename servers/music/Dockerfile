# syntax=docker/dockerfile:1.12
# The `catodi-music` image (D13, D21): core and the music product bundled by Bun into one file, plus an audio-only
# LGPL ffmpeg and chromaprint's fpcalc for streaming transcode, loudness and fingerprints, and the Music app's web
# export at / (servers/music/web.ts). No worker. Build from the repo root: docker buildx build -f servers/music/Dockerfile -t catodi-music .
# BuildKit is required (cache mount).
ARG BUN_IMAGE=oven/bun:1.5.0-alpine

# --- media: LGPL ffmpeg (no --enable-gpl / --enable-nonfree), without video devices, and fpcalc linked to it ---
# servers/music/media-SOURCE.txt (shipped in the image) repeats the URLs, checksums and build commands: keep it in step.
FROM alpine:3.24 AS media
ARG JOBS=4
RUN apk add --no-cache build-base nasm pkgconf cmake opus-dev lame-dev soxr-dev zlib-dev
WORKDIR /build
ADD --checksum=sha256:7138d28c96d9d3e3af4ee3d8cad72741f8ffb40da90c1112235dea3ecd3178a3 \
  https://ffmpeg.org/releases/ffmpeg-8.1.3.tar.xz ./
ADD --checksum=sha256:9d33482e56a1389a37a0d6742c376139fa43e3b8a63d29003222b93db2cb40da \
  https://github.com/acoustid/chromaprint/releases/download/v1.6.0/chromaprint-1.6.0.tar.gz ./
RUN tar xf ffmpeg-8.1.3.tar.xz && cd ffmpeg-8.1.3 \
  && ./configure --prefix=/usr/local --enable-shared --disable-static --disable-doc --disable-ffplay \
    --disable-debug --disable-autodetect --disable-avdevice --enable-zlib \
    --enable-libopus --enable-libmp3lame --enable-libsoxr \
  && make -j"$JOBS" && make install \
  && ./ffmpeg -hide_banner -L | grep -q "Lesser General Public License" \
  && install -Dm644 COPYING.LGPLv2.1 /usr/local/share/licenses/ffmpeg/COPYING.LGPLv2.1 \
  && install -m644 LICENSE.md /usr/local/share/licenses/ffmpeg/
RUN tar xf chromaprint-1.6.0.tar.gz && cd chromaprint-1.6.0 \
  && cmake -DCMAKE_BUILD_TYPE=Release -DBUILD_TOOLS=ON -DBUILD_SHARED_LIBS=OFF -DFFT_LIB=kissfft . \
  && make -j"$JOBS" fpcalc && install -m755 src/cmd/fpcalc /usr/local/bin/fpcalc \
  && install -Dm644 LICENSE.md /usr/local/share/licenses/chromaprint/LICENSE.md

# --- app: the Music app's web export (Expo's CLI needs real Node), on the CI app stage's image ---
FROM node:24-bookworm-slim AS app
COPY --from=oven/bun:1.5.0 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /src
ENV BUN_INSTALL_CACHE_DIR=/bun-cache
COPY . .
RUN --mount=type=cache,target=/bun-cache bun install --frozen-lockfile --filter @catodi/music-app
RUN cd apps/music && bun run export:web --max-workers 2

# --- bundle: install the server's dependencies only, then bundle the entry point (a missing import fails here) ---
FROM ${BUN_IMAGE} AS bundle
WORKDIR /src
ENV BUN_INSTALL_CACHE_DIR=/bun-cache
COPY . .
RUN --mount=type=cache,target=/bun-cache bun install --frozen-lockfile --production --filter @catodi/music-server
# main.js serves; cli.js is
# `docker compose exec catodi-music bun cli.js export | import <file> [--dry-run]`.
RUN bun build --target=bun --minify-syntax --sourcemap=linked --outdir /out \
    servers/music/main.ts servers/music/cli.ts

# --- runtime: bun, the bundle, ffmpeg; /data belongs to the bun user ---
FROM ${BUN_IMAGE}
# pg_dump and pg_restore for the nightly backup (core/backup), matching compose's Postgres 17; the codec libraries
# ffmpeg links to.
RUN apk add --no-cache postgresql17-client opus lame-libs soxr zlib libstdc++
RUN mkdir /data && chown bun:bun /data
COPY --from=media /usr/local/lib/ /usr/local/lib/
COPY --from=media /usr/local/bin/ffmpeg /usr/local/bin/ffprobe /usr/local/bin/fpcalc /usr/local/bin/
# Licences and the source offer of the LGPL ffmpeg and fpcalc (servers/music/media-SOURCE.txt).
COPY --from=media /usr/local/share/licenses/ /usr/local/share/licenses/
COPY servers/music/media-SOURCE.txt /usr/local/share/licenses/SOURCE.txt
COPY --from=bundle /out /app
# The licences /api/v1/licences serves (core/kernel licences.ts).
COPY LICENSE LICENSE-EXCEPTION.md THIRD-PARTY-NOTICES.md /app/
# The SQL migrations the server applies at start (core/kernel spec, D25).
COPY --from=bundle /src/servers/music/migrations /app/migrations
COPY --from=app /src/apps/music/dist /app/web
# The commit (CI passes it): /api/v1/version links this build's source (AGPL section 13).
ARG CATODI_BUILD=dev
ENV NODE_ENV=production CATODI_BUILD=$CATODI_BUILD
WORKDIR /app
USER bun
EXPOSE 7787
HEALTHCHECK --interval=5s --timeout=3s --start-period=60s \
  CMD wget -qO- http://127.0.0.1:7787/api/v1/health >/dev/null || exit 1
CMD ["bun", "main.js"]
