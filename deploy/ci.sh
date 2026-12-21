#!/usr/bin/env bash
# Builds and checks a server image, on GitHub (.github/workflows/images.yml) or by hand. Needs bash, git and docker
# with buildx.
#
#   deploy/ci.sh image <server|worker|music> [--push]
#       server, worker: builds both images as :<build> and :latest, runs the install smoke (tools/smoke.sh --compose) on
#       that pair, then pushes the named one. music: builds that image, checks that it starts, then pushes it.
#       <build>, the build id, is the commit's first 12 characters: the apps link their source by it. Only :<build> is
#       pushed; release.yml moves :latest. Pushing needs REGISTRY_USER and REGISTRY_TOKEN.
#       TMDB_TOKEN (optional) becomes the server image's own TMDB token.
set -euo pipefail
cd "$(dirname "$0")/.."

registry=ghcr.io/catodi-tv

image() {
  local which=$1 push=${2:-} build repo out
  build=$(git rev-parse HEAD)
  build=${build:0:12}
  case $which in
    server) repo=$registry/catodi ;;
    worker) repo=$registry/catodi-worker ;;
    music) repo=$registry/catodi-music ;;
    *) echo "image server|worker|music" >&2; exit 2 ;;
  esac
  docker buildx version >/dev/null || { echo "::error::docker buildx is missing"; exit 1; }
  if [[ $which == music ]]; then
    docker buildx build --load --progress=plain -f servers/music/Dockerfile --build-arg "CATODI_BUILD=$build" \
      -t "$repo:$build" -t "$repo:latest" .
    # Without its database the bundle stops and says so: proves that it loads.
    out=$(timeout 60 docker run --rm -e DATABASE_URL=postgres://127.0.0.1:1/none "$repo:$build" 2>&1 || true)
    grep -qE 'is not usable|ECONNREFUSED|database' <<<"$out" || { echo "::error::the image did not start: $out"; exit 1; }
    push_image "$push" "$repo:$build"
    return
  fi
  # Both images, always: the install smoke needs the pair, and this commit's pair is the one to prove.
  docker buildx build --load --progress=plain -f servers/catodi/Dockerfile --build-arg "CATODI_BUILD=$build" \
    --build-arg "CATODI_TMDB_TOKEN=${TMDB_TOKEN:-}" \
    -t "$registry/catodi:$build" -t "$registry/catodi:latest" .
  docker buildx build --load --progress=plain -f workers/transcode/Dockerfile \
    -t "$registry/catodi-worker:$build" -t "$registry/catodi-worker:latest" .
  # CPU smoke encode: libx264 from the pinned ffmpeg, inside the worker image as shipped.
  docker run --rm "$registry/catodi-worker:$build" \
    ffmpeg -hide_banner -v error -f lavfi -i testsrc2=d=2:s=320x240 -c:v libx264 -f null -
  tools/smoke.sh --compose
  push_image "$push" "$repo:$build"
}

push_image() {
  [[ $1 == --push ]] || return 0
  printf '%s' "${REGISTRY_TOKEN:?REGISTRY_TOKEN is missing}" |
    docker login "${registry%%/*}" -u "${REGISTRY_USER:?}" --password-stdin
  docker push "$2"
}

[[ ${1:-} == image ]] || { echo "usage: deploy/ci.sh image <server|worker|music> [--push]" >&2; exit 2; }
image "${@:2}"
