#!/usr/bin/env bash
# Gives the apps and servers one version. Committed before a release is tagged; release.yml checks it:
#   deploy/app-version.sh v1.2.3
# Only x.y.z: LG's packages take nothing else.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ ${1:-} =~ ^v([0-9]+\.[0-9]+\.[0-9]+)$ ]] || { echo "::error::the tag must look like v1.2.3, not ${1:-(none)}"; exit 1; }
files=(apps/{app,music,tv-web}/package.json servers/{catodi,music}/package.json apps/tv-web/webos/appinfo.json)
sed -i -E "s/^(  \"version\": )\"[^\"]*\"/\1\"${BASH_REMATCH[1]}\"/" "${files[@]}"
[[ $(grep -Fxc "  \"version\": \"${BASH_REMATCH[1]}\"," "${files[@]}" | grep -c ':1$') == "${#files[@]}" ]] || { echo "::error::a version was not set"; exit 1; }
# Samsung's manifest: the widget's own version (the other `version=` in it is the XML declaration's).
tizen=apps/tv-web/tizen/config.xml
sed -i -E "s/( id=\"[^\"]*\" version=)\"[^\"]*\"/\1\"${BASH_REMATCH[1]}\"/" "$tizen"
grep -Fq " version=\"${BASH_REMATCH[1]}\" viewmodes=" "$tizen" || { echo "::error::a version was not set in $tizen"; exit 1; }
