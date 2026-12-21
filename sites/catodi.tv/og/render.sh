#!/bin/sh
# Renders og.html to public/og.jpg (1200x630) with headless Chromium, then ffmpeg for the JPEG.
# Usage: sh sites/catodi.tv/og/render.sh   (needs chromium; ffmpeg from .local/tools or PATH)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)/..
chrome=${AGENT_BROWSER_EXECUTABLE_PATH:-chromium}
ff=$root/.local/tools/ffmpeg
[ -x "$ff" ] || ff=ffmpeg
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# The virtual time budget lets the fonts and images load before the shot.
"$chrome" --headless --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
  --window-size=1200,630 --virtual-time-budget=3000 --allow-file-access-from-files \
  --user-data-dir="$tmp/profile" --screenshot="$tmp/og.png" "file://$here/og.html" 2>/dev/null
"$ff" -v error -y -i "$tmp/og.png" -q:v 3 "$here/../public/og.jpg"
ls -la "$here/../public/og.jpg"
