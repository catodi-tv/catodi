#!/usr/bin/env bash
# Builds and checks a server image, on GitHub (.github/workflows/images.yml) or by hand. Needs bash, git and docker
# with buildx.
#
#   deploy/ci.sh image <server|worker|music> [--push]
#       server, worker: builds both images as :<build> and :latest, runs the install smoke (tools/smoke.sh --compose) on
#       that pair, then pushes the named one. music: builds that image, checks that it starts, then pushes it.
#       <build>, the build id, is the commit's first 12 characters: the apps link their source by it. Only
#       :<build>-<amd64|arm64> is pushed, for the machine this runs on. Pushing needs REGISTRY_USER and REGISTRY_TOKEN.
#       TMDB_TOKEN (optional) becomes the server image's own TMDB token.
#   deploy/ci.sh join
#       makes :<build> of every image from its pushed amd64 and arm64 halves; release.yml moves :<version> and :latest.
set -euo pipefail
cd "$(dirname "$0")/.."

registry=ghcr.io/catodi-tv

build=$(git rev-parse HEAD)
build=${build:0:12}

# Twice: a download inside (ffmpeg, packages) that broke off must not fail a release. Finished steps come from the cache.
build_image() {
  docker buildx build --load --progress=plain "$@" && return
  sleep 20
  docker buildx build --load --progress=plain "$@"
}

image() {
  local which=$1 push=${2:-} repo out
  case $which in
    server) repo=$registry/catodi ;;
    worker) repo=$registry/catodi-worker ;;
    music) repo=$registry/catodi-music ;;
    *) echo "image server|worker|music" >&2; exit 2 ;;
  esac
  docker buildx version >/dev/null || { echo "::error::docker buildx is missing"; exit 1; }
  if [[ $which == music ]]; then
    build_image -f servers/music/Dockerfile --build-arg "CATODI_BUILD=$build" \
      -t "$repo:$build" -t "$repo:latest" .
    # Without its database the bundle stops and says so: proves that it loads.
    out=$(timeout 60 docker run --rm -e DATABASE_URL=postgres://127.0.0.1:1/none "$repo:$build" 2>&1 || true)
    grep -qE 'is not usable|ECONNREFUSED|database' <<<"$out" || { echo "::error::the image did not start: $out"; exit 1; }
    push_image "$push" "$repo:$build"
    return
  fi
  # Both images, always: the install smoke needs the pair, and this commit's pair is the one to prove.
  build_image -f servers/catodi/Dockerfile --build-arg "CATODI_BUILD=$build" \
    --build-arg "CATODI_TMDB_TOKEN=${TMDB_TOKEN:-}" \
    -t "$registry/catodi:$build" -t "$registry/catodi:latest" .
  build_image -f workers/transcode/Dockerfile \
    -t "$registry/catodi-worker:$build" -t "$registry/catodi-worker:latest" .
  # CPU smoke encode: libx264 from the pinned ffmpeg, inside the worker image as shipped.
  docker run --rm "$registry/catodi-worker:$build" \
    ffmpeg -hide_banner -v error -f lavfi -i testsrc2=d=2:s=320x240 -c:v libx264 -f null -
  tools/smoke.sh --compose
  push_image "$push" "$repo:$build"
}

push_image() {
  [[ $1 == --push ]] || return 0
  local tag
  tag=$2-$(docker version --format '{{.Server.Arch}}')
  login
  docker tag "$2" "$tag"
  # ghcr.io now and then refuses a finished upload ("unknown blob"); the next try finds the layers there.
  for _ in 1 2 3; do docker push "$tag" && return; sleep 10; done
  return 1
}

join() {
  local i
  login
  for i in catodi catodi-worker catodi-music; do
    docker buildx imagetools create -t "$registry/$i:$build" "$registry/$i:$build-amd64" "$registry/$i:$build-arm64"
  done
}

login() {
  printf '%s' "${REGISTRY_TOKEN:?REGISTRY_TOKEN is missing}" |
    docker login "${registry%%/*}" -u "${REGISTRY_USER:?}" --password-stdin
}

case ${1:-} in
  image) image "${@:2}" ;;
  join) join ;;
  *) echo "usage: deploy/ci.sh image <server|worker|music> [--push] | join" >&2; exit 2 ;;
esac
