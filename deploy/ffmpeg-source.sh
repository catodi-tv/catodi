#!/usr/bin/env bash
# The Corresponding Source (GPL-3.0 §6) of the BtbN ffmpeg build in the catodi-worker image (workers/transcode/Dockerfile):
# ffmpeg at the build's commit, the FFmpeg-Builds scripts at the autobuild tag's commit (patches, toolchain images,
# build steps), and the source of every component that build enables for linux64 gpl-shared 8.1, fetched by
# FFmpeg-Builds' own download steps (each stage's ffbuild_dockerdl, run in its base image) plus the Rust crates rav1e
# fetches at build time. Only sources, never binaries. Needs bash and docker.
#
#   deploy/ffmpeg-source.sh build <dir>   assembles the bundle into <dir> (SOURCES.txt and <bundle>.tar)
#   deploy/ffmpeg-source.sh upload        builds and stores it in the generic package registry, unless it is there
#                                         (REGISTRY_USER, REGISTRY_TOKEN)
# A new ffmpeg pin: update the four values below and every file the check under them names (then `bun run notices`).
set -euo pipefail
cd "$(dirname "$0")/.."

BUILD=n8.1.3-27-g8dca1586f4-linux64-gpl-shared-8.1
AUTOBUILD=autobuild-2026-10-31-12-59
# The tag's commit in github.com/FFmpeg-Builds/FFmpeg-Builds (formerly BtbN/FFmpeg-Builds).
BTBN_COMMIT=5031c6f1082414e53688d39e521849905071070d
# g8dca1586f4 on release/8.1, the branch the 8.1 addin builds.
FFMPEG_COMMIT=8dca1586f468bfcbb78ae3ed618af1361d9f140a

URL=https://github.com/catodi-tv/catodi/releases/download/ffmpeg-source-$BUILD
TAR=ffmpeg-$BUILD-source.tar
BASE_IMAGE=ghcr.io/ffmpeg-builds/ffmpeg-builds/base:latest

# The pin above must be the one the image ships and names.
for f in workers/transcode/Dockerfile workers/transcode/ffmpeg-SOURCE.txt tools/notices.ts; do
  grep -q "$URL" "$f" || { echo "::error::$f does not name $URL: update the pin in $0" >&2; exit 1; }
done
grep -q "$AUTOBUILD/ffmpeg-$BUILD.tar.xz" workers/transcode/Dockerfile ||
  { echo "::error::workers/transcode/Dockerfile does not ship $AUTOBUILD/ffmpeg-$BUILD.tar.xz" >&2; exit 1; }

# Runs in FFmpeg-Builds' base image (git, svn, curl, cargo, git-mini-clone, retry-tool), writes /out.
inner='
set -eo pipefail
mkdir -p /out/components /work && cd /work
git init -q btbn && git -C btbn fetch -q --depth 1 https://github.com/FFmpeg-Builds/FFmpeg-Builds.git "$BTBN_COMMIT"
git -C btbn checkout -qf FETCH_HEAD
git -C btbn archive --prefix=FFmpeg-Builds/ HEAD | xz -T4 > "/out/FFmpeg-Builds-$BTBN_COMMIT.tar.xz"
git-mini-clone https://github.com/FFmpeg/FFmpeg.git "$FFMPEG_COMMIT" ffmpeg >/dev/null 2>&1
git -C ffmpeg archive --prefix=ffmpeg/ HEAD | xz -T4 > "/out/ffmpeg-$FFMPEG_COMMIT.tar.xz"
cd btbn
source util/vars.sh linux64 gpl-shared 8.1
for s in scripts.d/*.sh scripts.d/*/*.sh; do (
  source util/dl_functions.sh
  source "$s"
  ffbuild_enabled || exit 0
  STG="$(ffbuild_dockerdl)"
  [[ -n "$STG" ]] || exit 0
  # svn.xvid.org refuses https since late 2026 but serves the same repository (pinned revision) over http.
  STG=${STG//https:\/\/svn.xvid.org/http://svn.xvid.org}
  name=$(basename "$s" .sh) dir=$(mktemp -d)
  cd "$dir"
  shopt -s dotglob
  eval "set -e; $STG" >/dev/null 2>&1 || { echo "download failed: $s" >&2; exit 1; }
  # rav1e: cargo cinstall fetches its crates at build time; vendor them per its Cargo.lock.
  [[ $name == *rav1e ]] && CARGO_HOME="$(mktemp -d)" cargo vendor -q --versioned-dirs >/dev/null
  find . \( -name .git -o -name .svn \) -prune -exec rm -rf {} +
  tar -cf - . | xz -T4 > "/out/components/$name.tar.xz"
  echo "$name ${SCRIPT_REPO:-${SCRIPT_URL:-see $s}} ${SCRIPT_COMMIT:-${SCRIPT_REV:-}}" >> /out/components.txt
  cd / && rm -rf "$dir"
) done
'

build() {
  local out=$1 name="catodi-ffmpeg-source-$$"
  mkdir -p "$out"
  # docker cp, not a bind mount: works the same on a runner whose paths the daemon does not see.
  # shellcheck disable=SC2064
  trap "docker rm -f $name >/dev/null 2>&1" RETURN
  docker create --name "$name" --cpus "$(($(nproc) < 4 ? $(nproc) : 4))" --memory 4g ${CPUSET:+--cpuset-cpus "$CPUSET"} \
    -e BTBN_COMMIT="$BTBN_COMMIT" -e FFMPEG_COMMIT="$FFMPEG_COMMIT" "$BASE_IMAGE" bash -c "$inner" >/dev/null
  docker start -a "$name"
  local stage
  stage=$(mktemp -d)
  docker cp -q "$name:/out/." "$stage/"
  {
    echo "Corresponding Source of the ffmpeg build in the catodi-worker image"
    echo
    echo "Build:         ffmpeg-$BUILD.tar.xz, release $AUTOBUILD"
    echo "               https://github.com/BtbN/FFmpeg-Builds/releases/tag/$AUTOBUILD"
    echo "Built by:      FFmpeg-Builds at $BTBN_COMMIT: ./build.sh linux64 gpl-shared 8.1"
    echo "ffmpeg:        https://github.com/FFmpeg/FFmpeg.git $FFMPEG_COMMIT"
    echo "Licence:       GPL-3.0-or-later (ffmpeg configured with --enable-gpl --enable-version3); components keep"
    echo "               their own licences, in their source trees."
    echo
    echo "Files (sha256, path):"
    (cd "$stage" && find . -name '*.tar.xz' | sort | xargs sha256sum | sed 's|  \./|  |')
    echo
    echo "Components (stage, repository, commit or revision), as the build's scripts.d pins them:"
    sort "$stage/components.txt"
  } > "$stage/SOURCES.txt"
  rm "$stage/components.txt"
  tar -cf "$out/$TAR" -C "$stage" .
  cp "$stage/SOURCES.txt" "$out/"
  rm -rf "$stage"
  du -h "$out/$TAR"
}

upload() {
  local auth="${REGISTRY_USER:?}:${REGISTRY_TOKEN:?the REGISTRY_TOKEN secret is missing}" dir
  # SOURCES.txt goes up last, so its presence means the bundle is complete.
  if curl -fsS -o /dev/null -u "$auth" "$URL/SOURCES.txt"; then
    echo "$URL is already stored"
    return
  fi
  dir=$(mktemp -d)
  # EXIT, not RETURN: build's own RETURN trap would replace this one and leave the ~870 MB bundle behind.
  # shellcheck disable=SC2064
  trap "rm -rf $dir" EXIT
  build "$dir"
  for f in "$TAR" SOURCES.txt; do
    curl -fsS -o /dev/null -u "$auth" -X DELETE "$URL/$f" || true
    curl -fsS -o /dev/null -u "$auth" -T "$dir/$f" "$URL/$f"
  done
  echo "stored $URL/$TAR"
}

case ${1:-} in
  build) build "${2:?usage: deploy/ffmpeg-source.sh build <dir>}" ;;
  upload) upload ;;
  *) echo "usage: deploy/ffmpeg-source.sh build <dir> | upload" >&2; exit 2 ;;
esac
