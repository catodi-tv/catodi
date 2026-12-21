#!/usr/bin/env bash
# Gives the apps the version of a release tag before they are built (.github/workflows/release.yml):
#   deploy/app-version.sh v1.2.3
# Only x.y.z: LG's packages take nothing else.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ ${1:-} =~ ^v([0-9]+\.[0-9]+\.[0-9]+)$ ]] || { echo "::error::the tag must look like v1.2.3, not ${1:-(none)}"; exit 1; }
files=(apps/{app,music,tv-web}/package.json apps/tv-web/webos/appinfo.json)
sed -i -E "s/^(  \"version\": )\"[^\"]*\"/\1\"${BASH_REMATCH[1]}\"/" "${files[@]}"
[[ $(grep -Fxc "  \"version\": \"${BASH_REMATCH[1]}\"," "${files[@]}" | grep -c ':1$') == "${#files[@]}" ]] || { echo "::error::a version was not set"; exit 1; }
