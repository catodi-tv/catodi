#!/bin/sh
# Web screenshots of the demo library in the GPU browser (web-shots.mjs; the demo servers must be up, see there).
#   [HERO=<title>@<seconds>] sh tools/emu-tour/demo/web-shots.sh <out dir> [video|music]
# The Playwright image brings the browser; the playwright package is installed into the container's /tmp per run.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$1"
out=$(cd "$1" && pwd)
exec docker run --rm --name "catodi-demo-library-web-$$" --device /dev/dri --gpus all -e NVIDIA_DRIVER_CAPABILITIES=all \
  --network "container:$(hostname)" --cpuset-cpus 16-19 -u 1000:1000 -e HOME=/tmp -e HERO \
  -v "$here/web-shots.mjs:/w/web-shots.mjs:ro" -v "$out:$out" mcr.microsoft.com/playwright:v1.64.0-noble \
  sh -c "mkdir -p /tmp/w && cp /w/web-shots.mjs /tmp/w/ && cd /tmp/w && npm i --silent --no-audit --no-fund playwright@1.64.0 >/dev/null && node web-shots.mjs \"\$@\"" sh "$out" ${2:+"$2"}
