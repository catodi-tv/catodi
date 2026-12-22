#!/bin/sh
# Fetch the ffmpeg/ffprobe the tests run with into .local/tools (gitignored; never commit binaries): the very build of
# the worker image, address and checksum read from its Dockerfile. Idempotent. Usage: sh tools/setup-local.sh
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
dir=$root/.local/tools
file=$root/workers/transcode/Dockerfile
url=$(grep -o 'https://github.com/BtbN/[^ ]*\.tar\.xz' "$file")
sum=$(sed -n 's/.*--checksum=sha256:\([0-9a-f]\{64\}\).*/\1/p' "$file")
name=$(basename "$url" .tar.xz)
mkdir -p "$dir"
[ -x "$dir/$name/bin/ffmpeg" ] || {
  tmp=$(mktemp -d "$dir/.fetch.XXXXXX"); trap 'rm -rf "$tmp"' EXIT
  curl -fsSL --retry 5 -o "$tmp/ff.tar.xz" "$url"
  echo "$sum  $tmp/ff.tar.xz" | sha256sum -c - >/dev/null
  # python3's tarfile reads .xz; a dev container may have no xz binary.
  python3 -I -c 'import sys, tarfile; tarfile.open(sys.argv[1]).extractall(sys.argv[2])' "$tmp/ff.tar.xz" "$tmp"
  rm -rf "${dir:?}/$name"
  mv "$tmp/$name" "$dir/$name"
}
# The build finds its libraries next to the real file, so links are enough.
ln -sfn "$name/bin/ffmpeg" "$dir/ffmpeg"
ln -sfn "$name/bin/ffprobe" "$dir/ffprobe"
echo "setup-local: $("$dir/ffmpeg" -version | head -1 | cut -d' ' -f1-3) in $dir"
