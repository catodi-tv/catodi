#!/bin/sh
# Builds the x86_64 phone and TV APKs (or the variants named: `sh build-apks.sh tv`) for the emulators into apps/app/dist/native/ (catodi-phone.apk, catodi-tv.apk),
# or Catodi Music's (`sh build-apks.sh music`: apps/music/dist/native/catodi-music.apk, apps/music/scripts/android.sh),
# in the same SDK image and with the same script as the release build (apps/app/scripts/android.sh).
# ABIS=arm64-v8a builds for real phones instead (the release APKs to hand out).
# BUILD=debug: development builds (…-dev.apk) that load their JS from Metro (dev.sh).
# JS_ONLY=1: when nothing native changed since the APK's last full build (git: the app's app.config.ts, package.json,
# assets, scripts and plugins, native modules, the root package.json, bun.lock, patches/), only the JS is bundled again
# (js-apk.sh: Metro release bundle, Hermes, into that APK, signed again with the debug key); else a full build.
# AAB=1: release App Bundles for Google Play instead (catodi-phone.aab, catodi-tv.aab, catodi-music.aab, every ABI),
# signed with the upload key: .local/android/upload.env (ANDROID_UPLOAD_STORE_FILE, relative to that folder,
# ANDROID_UPLOAD_KEY_ALIAS, ANDROID_UPLOAD_STORE_PASSWORD, ANDROID_UPLOAD_KEY_PASSWORD; UPLOAD_DIR moves the folder).
# Never debug-signed: no key, no bundle. Play App Signing re-signs for the devices.
# The versionCode is UTC minutes since 1 Dec 2026 times 10 (+1 for the TV build), APKs too (scripts/android.sh).
# Needs `bun install` done in the repo and the host Docker socket. One container, named after the branch, removed after.
# Cores: 16-19 while a full check runs (full-check.sh's slot locks), else 4-19, at low CPU weight so a check that starts
# meanwhile comes first. EMU_CORES overrides. Gradle, ccache and Metro keep their caches in the Docker volumes
# catodi-gradle-cache, catodi-ccache and catodi-metro-cache (`docker volume rm` any of them is always safe).
# Music, x86_64, 30 Nov 2026, on 4-19: cold (empty volumes, nothing built) 275 s; full build with warm volumes 35 s
# (36 s in a fresh worktree: ccache 100 % hits); JS_ONLY=1 9 s (21 s on 16-19 beside a full check). Before: 5-10 min.
set -eu
[ $# -gt 0 ] || set -- phone tv
root=$(cd "$(dirname "$0")/../.." && pwd)
# One build at a time per checkout: two Gradle runs share node_modules (the React Native Gradle plugin's own .gradle)
# and the second fails with "Timeout waiting to lock Build Output Cleanup Cache". A second build waits here.
# BUILD_APKS_LOCK moves the lock (the test uses its own, so it never waits on a real build in the same checkout).
exec 9>"${BUILD_APKS_LOCK:-$root/node_modules/.build-apks.lock}"
flock 9
# A patch-only change leaves bun.lock as it is, so node_modules may still hold the old patch: re-install those.
bun "$root/tools/patch-check.ts" --fix
name=catodi-$(basename "$root")-build-$(printf %s "$*" | tr -c a-z -)
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
docker rm -f "$name" >/dev/null 2>&1 || true
app=app
[ "$*" = music ] && { app=music; set --; }
abis=${ABIS:-x86_64} build=${BUILD:-release} signing=
if [ "${AAB:-}" = 1 ]; then
  [ "$build" = release ] || { echo "build-apks: AAB=1 is release only" >&2; exit 2; }
  abis=${ABIS:-armeabi-v7a,arm64-v8a,x86_64} JS_ONLY=
  up=${UPLOAD_DIR:-$(dirname "$(git -C "$root" rev-parse --path-format=absolute --git-common-dir)")/.local/android}
  [ -f "$up/upload.env" ] || { echo "build-apks: AAB=1 needs $up/upload.env" >&2; exit 2; }
  set -a; . "$up/upload.env"; set +a
  ks=$(cd "$up" && realpath "$ANDROID_UPLOAD_STORE_FILE")
  signing="-v $ks:/upload.jks:ro -e ANDROID_UPLOAD_STORE_FILE=/upload.jks -e ANDROID_UPLOAD_STORE_PASSWORD -e ANDROID_UPLOAD_KEY_ALIAS -e ANDROID_UPLOAD_KEY_PASSWORD"
fi
cores=${EMU_CORES:-}
if [ -z "$cores" ]; then
  # ponytail: decided once at the start; a check that starts later shares 4-15 with the build (at low weight).
  # The slot locks sit in the main checkout's .local/locks (tools/check/full-check.sh), from every worktree.
  common=$(git -C "$root" rev-parse --path-format=absolute --git-common-dir)
  cores=16-19 locks=${FULL_CHECK_LOCKS:-$(dirname "$common")/.local/locks}
  if [ -e "$locks/full-check.a.lock" ]; then
    cores=4-19
    for s in a b c d; do flock -n "$locks/full-check.$s.lock" true || cores=16-19; done
  fi
fi
n=$(printf %s "$cores" | tr , '\n' | awk -F- '{ n += ($2 == "" ? 1 : $2 - $1 + 1) } END { print n }')
# Gradle workers and ninja jobs per native build: 4 cores keep the release build's 2 workers (10 GB, see android.sh).
workers=$((n / 4 > 2 ? n / 4 : 2))
memory=$((n > 4 ? 14 : 10))g shares=1024
[ "$n" -gt 4 ] && shares=256
echo "build-apks: cores $cores, $workers Gradle workers"
# What the native build reads, as git sees it in the working tree (uncommitted and untracked files too).
native_state() {
  (cd "$root" && git ls-files -co --exclude-standard -z -- "apps/$app/app.config.ts" "apps/$app/package.json" \
    "apps/$app/assets" "apps/$app/scripts" apps/app/plugins "apps/$app/modules/*/android/*" \
    "apps/$app/modules/*/expo-module.config.json" package.json bun.lock patches | xargs -0r sha1sum 2>/dev/null |
    sha1sum | cut -c1-40)
  echo "$abis"
}
# The image runs as root. On a host Docker that left android/, .expo and dist/ root-owned while Gradle ran, and Metro
# in the same checkout crashed on them (INFRA-23). So the build runs as the checkout's owner as the container sees it
# (setpriv; HOME in the container's /tmp; the cache volumes are handed to that owner). Under rootless Podman that owner
# is root already: then it stays root, which is the host user there.
# /opt/android is a volume too (world-writable, filled from the image on first use): the build installs the NDK, CMake
# and build-tools versions the project asks for (NDK 27.1, CMake 3.22.1: about 2 GB) on every run otherwise.
# ponytail: one volume per image tag; two first builds at once may both install the NDK. `docker volume rm` it if broken.
# NINJA_JOBS: AGP runs its CMake's ninja without -j (CPUs + 2 per native build), so a wrapper caps it per build (from
# the second build on: the first one installs that CMake).
# shellcheck disable=SC2086 # $signing: word-split on purpose (the checkout path has no spaces)
run() {
  docker run --rm --name "$name" --cpuset-cpus "$cores" --cpu-shares "$shares" --memory "$memory" \
    -e ABIS="$abis" -e BUILD="$build" -e AAB -e VERSION_CODE $signing -e BUILD_CORES="$n" -e GRADLE_WORKERS="$workers" -e NINJA_JOBS=$((n / workers + 2)) \
    -e CMAKE_C_COMPILER_LAUNCHER=ccache -e CMAKE_CXX_COMPILER_LAUNCHER=ccache -e CCACHE_DIR=/ccache \
    -e CCACHE_BASEDIR="$root" -e CCACHE_NOHASHDIR=1 -e CCACHE_MAXSIZE=8G \
    -e CCACHE_SLOPPINESS=pch_defines,time_macros,include_file_mtime,include_file_ctime \
    -v catodi-gradle-cache:/gradle -v catodi-ccache:/ccache -v catodi-metro-cache:/metro \
    -v catodi-sdk-v22.0-cache:/opt/android \
    -v "$root:$root" -w "$root/apps/$app" reactnativecommunity/react-native-android:v22.0 \
    sh -c 'o=$(stat -c %u:%g "$0")
      for n in /opt/android/cmake/*/bin/ninja; do
        [ -z "${NINJA_JOBS:-}" ] || [ ! -f "$n" ] || [ -e "$n.real" ] || { mv "$n" "$n.real" &&
          printf "#!/bin/sh\nexec \"\$0.real\" \${NINJA_JOBS:+-j\$NINJA_JOBS} \"\$@\"\n" >"$n" && chmod +x "$n"; }
      done
      for d in /gradle /ccache /metro; do [ ! -d $d ] || find $d ! -uid "${o%:*}" -exec chown -h "$o" {} +; done
      [ "${o%:*}" = 0 ] && exec env GRADLE_USER_HOME=/gradle "$@"
      mkdir -p /tmp/h && chown "$o" /tmp/h
      exec setpriv --reuid="${o%:*}" --regid="${o#*:}" --clear-groups env HOME=/tmp/h GRADLE_USER_HOME=/gradle \
        ANDROID_USER_HOME=/tmp/h/.android "$@"' "$root" "$@"
}
[ $app = music ] && set -- music
full=
state=$(native_state)
for v in "$@"; do
  apk=$root/apps/$app/dist/native/catodi-$v.apk stamp=$root/apps/$app/dist/native/.catodi-$v.native
  if [ "${JS_ONLY:-}" = 1 ] && [ "$build" = release ] && [ -f "$apk" ] && [ "$(cat "$stamp" 2>/dev/null)" = "$state" ]; then
    tv=0
    [ "$v" = tv ] && tv=1
    run env TMPDIR=/metro sh "$root/tools/emu-tour/js-apk.sh" "$apk" "$tv" && continue
    echo "build-apks: $v needs a full build"
  elif [ "${JS_ONLY:-}" = 1 ]; then
    echo "build-apks: $v: native inputs changed since its last full build (or none yet); full build"
  fi
  full="$full $v"
done
[ -n "$full" ] || exit 0
[ $app = music ] && full=
# shellcheck disable=SC2086
run sh scripts/android.sh $full
[ "$build" = release ] && [ "${AAB:-}" != 1 ] || exit 0
for v in ${full:-music}; do
  d=$root/apps/$app/dist/native
  [ ! -f "$d/catodi-$v.apk" ] || echo "$state" >"$d/.catodi-$v.native"
done
# APKs handed out (to the owner or a phone) are copied with the commit in the name, e.g.
# .artifacts/apks/catodi-music-$(git rev-parse --short HEAD).apk (gitignored; old ones are in .artifacts/playertest/apks).
echo "build-apks: done in apps/$app/dist/native; to hand one out: cp it to .artifacts/apks/catodi-<variant>-$(git -C "$root" rev-parse --short HEAD).apk"
