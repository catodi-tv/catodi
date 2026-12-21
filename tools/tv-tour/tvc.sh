#!/bin/sh
# Drive the Catodi app on the LG C1 over CDP (docs/c1.md, step 6): sh tools/tv-tour/tvc.sh '["k:Enter","w:500","s:home"]'
# Shots land in .artifacts/c1/ of the checkout you run it from.
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$root/.artifacts/c1"
docker run --rm --network host -v "$root/.artifacts/c1:/w/shots" -v "$root/tools/tv-tour/tvc.mjs:/w/tvc.mjs:ro" \
  node:22-alpine node /w/tvc.mjs "$1"
