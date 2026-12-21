#!/bin/sh
# Fetch the static ffmpeg/ffprobe 7.0.2 the fixtures and transcode tests expect into .local/tools (gitignored; never
# commit binaries). Idempotent: does nothing when both are there. Checks the binaries against the build the agent
# container has used since Nov 2026. Usage: sh tools/setup-local.sh
set -eu
dir=$(cd "$(dirname "$0")/.." && pwd)/.local/tools
mkdir -p "$dir"
[ -x "$dir/ffmpeg" ] && [ -x "$dir/ffprobe" ] && { echo "setup-local: $dir has ffmpeg and ffprobe"; exit 0; }
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/ff.tar.xz" https://johnvansickle.com/ffmpeg/releases/ffmpeg-7.0.2-amd64-static.tar.xz
# python3's tarfile reads .xz; the agent container has no xz binary.
python3 -I -c 'import sys, tarfile
t = tarfile.open(sys.argv[1])
for m in t.getmembers():
    if m.isfile() and m.name.rsplit("/", 1)[-1] in ("ffmpeg", "ffprobe"):
        m.name = m.name.rsplit("/", 1)[-1]; t.extract(m, sys.argv[2])' "$tmp/ff.tar.xz" "$tmp"
sha256sum -c - <<EOF
e7e7fb30477f717e6f55f9180a70386c62677ef8a4d4d1a5d948f4098aa3eb99  $tmp/ffmpeg
4f231a1960d83e403d08f7971e271707bec278a9ae18e21b8b5b03186668450d  $tmp/ffprobe
EOF
mv "$tmp/ffmpeg" "$tmp/ffprobe" "$dir/"
echo "setup-local: ffmpeg and ffprobe 7.0.2 in $dir"
