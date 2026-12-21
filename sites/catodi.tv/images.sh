#!/bin/sh
# Regenerates public/img/ (AVIF + WebP at 1x and 2x) from the demo-library screenshot originals.
# Usage: sh sites/catodi.tv/images.sh [shots dir]  (default: .artifacts/demo-library/shots of the main checkout).
# Needs ffmpeg 7 with libaom and libwebp: sh tools/setup-local.sh puts one in .local/tools.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)/..
shots=${1:-$root/.artifacts/demo-library/shots}
ff=$root/.local/tools/ffmpeg
[ -x "$ff" ] || ff=ffmpeg
out=$here/public/img
mkdir -p "$out"

# name source crop(or -) widths...
emit() {
  name=$1 src=$shots/$2 crop=$3
  shift 3
  for w in "$@"; do
    vf="scale=$w:-2:flags=lanczos"
    [ "$crop" = - ] || vf="crop=$crop,$vf"
    "$ff" -v error -y -i "$src" -vf "$vf" -c:v libwebp -quality 78 "$out/$name-$w.webp"
    "$ff" -v error -y -i "$src" -vf "$vf,format=yuv420p" -c:v libaom-av1 -still-picture 1 -crf 32 -cpu-used 4 \
      "$out/$name-$w.avif"
  done
}

# The hero still: swap this one source (a 16:9 shot) to change the picture in the home page's browser frame.
hero=web/video-player.png  # then sh sites/catodi.tv/og/render.sh: the share image shows it too

# Home: the web player in a browser frame, Catodi Music's now-playing on the phone over its corner.
emit hero "$hero" - 720 1440
emit phone-music music-iphone/08-playing-screen.png - 180 360
# Features: the player on Apple TV, the title page, Music's Home with its mixes line, the album on iPad.
emit tv-player tv/06-player.png - 720 1312
emit phone-title iphone/05-title.png - 180 360
emit phone-music-home music-iphone/09-home-after-play.png - 180 360
emit tablet-music music-ipad/05-album.png - 240 480
ls -la "$out"
