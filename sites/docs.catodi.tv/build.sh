#!/bin/sh
# Cloudflare Pages runs this in sites/docs.catodi.tv (docs/releasing.md). docs.catodi.tv is the branch `release`, the
# docs of the newest release; every other branch says at the top of each page that it is not released yet.
set -eu
rm -rf dist
cp -rL public dist
[ "${CF_PAGES_BRANCH:-}" != release ] || exit 0
note='This describes the newest code, which is not released yet. The docs for the version you can install:'
find dist -name '*.html' -exec sed -i "s|^<body>\$|<body>\n  <p class=\"unreleased\">$note <a href=\"https://docs.catodi.tv/\">docs.catodi.tv</a></p>|" {} +
find dist \( -name '*.md' -o -name llms.txt \) -exec sed -i "1s|\$|\n\n> $note https://docs.catodi.tv/|" {} +
