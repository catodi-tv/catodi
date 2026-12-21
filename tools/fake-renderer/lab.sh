#!/usr/bin/env bash
# The emulated speaker lab: several fake UPnP AV MediaRenderers (tools/fake-renderer) in throwaway containers on their
# own docker network, found by SSDP there. Never touches a real speaker: the network is private to the lab and nothing
# is published to the host or the LAN. Standard UPnP AV only.
#
#   lab.sh up        three speakers (generic, sonos-like, lg-like) on network catodi-w14-7-lab
#   lab.sh discover  a probe container on the same network searches by SSDP and prints what it found (JSON)
#   lab.sh drive     the probe loads and plays a track on each speaker through packages/upnp, prints the states
#   lab.sh find-app  the probe runs Catodi Music's own speaker search (apps/music/e2e/lan-lab.ts, MUSIC-5)
#   lab.sh status    the lab's containers
#   lab.sh down      remove containers and network
#
# Needs docker, bun (copied in read-only) and any glibc image (IMAGE, default debian:trixie-slim).
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$PWD"
NET=catodi-w14-7-lab
IMAGE="${IMAGE:-debian:trixie-slim}"
BUN="$(command -v bun)"
SPEAKERS=("generic:Kitchen" "sonos:Living room" "lg:Bedroom TV")

run() { # name, args...
  local name="$1"; shift
  docker run --rm --name "$name" --network "$NET" -v "$BUN:/usr/local/bin/bun:ro" -v "$ROOT:/repo:ro" -w /repo/tools/fake-renderer "$@"
}

case "${1:-}" in
  up)
    docker network inspect "$NET" >/dev/null 2>&1 || docker network create "$NET" >/dev/null
    i=0
    for s in "${SPEAKERS[@]}"; do
      i=$((i + 1)); profile="${s%%:*}"; name="${s#*:}"
      docker rm -f "catodi-w14-7-speaker$i" >/dev/null 2>&1 || true
      run "catodi-w14-7-speaker$i" -d "$IMAGE" bun lab.ts serve --profile "$profile" --name "$name" >/dev/null
    done
    sleep 2
    echo "lab up: ${#SPEAKERS[@]} speakers on $NET"
    ;;
  discover | drive)
    run catodi-w14-7-probe "$IMAGE" bun lab.ts "$1"
    ;;
  find-app)
    run catodi-w14-7-probe "$IMAGE" bun /repo/apps/music/e2e/lan-lab.ts
    ;;
  status)
    docker ps -a --filter "name=catodi-w14-7-" --format '{{.Names}}\t{{.Status}}'
    ;;
  down)
    docker rm -f $(docker ps -aq --filter "name=catodi-w14-7-") >/dev/null 2>&1 || true
    docker network rm "$NET" >/dev/null 2>&1 || true
    echo "lab down"
    ;;
  *)
    sed -n 2,14p "$0"
    exit 2
    ;;
esac
