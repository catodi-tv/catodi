#!/bin/sh
# Builds the Catodi Music phone APK inside the Android SDK image (reactnativecommunity/react-native-android:
# SDK, NDK, JDK 17, Node), like the video app's scripts/android.sh. Run from apps/music after `bun install`:
#   sh scripts/android.sh          -> dist/native/catodi-music.apk (arm64-v8a; ABIS=x86_64 for an emulator)
# `expo prebuild --clean` (android/ is generated, never committed; app.config.ts is the source, modules/ is linked)
# then `gradlew assembleRelease`: the JS bundle is inside, signed with the template's debug key, or with the key in
# ANDROID_UPLOAD_* when set, as for the video app.
set -eu
cd "$(dirname "$0")/.."
# BUILD=debug makes a development build instead (…-dev.apk): no bundle inside, it loads the JS from Metro
# (`expo start`, port 8081; `adb reverse tcp:8081 tcp:8081`), for iterating on an emulator. See tools/emu-tour/dev.sh.
build=${BUILD:-release}
# AAB=1 (from tools/emu-tour/build-apks.sh): a Play bundle (dist/native/catodi-music.aab) signed with the upload key.
# versionCode: UTC minutes since 1 Dec 2026 times 10, as the video app (+ 1 there for the TV bundle; why not 1970:
# ../app/scripts/android.sh); VERSION_CODE sets it.
vc=${VERSION_CODE:-$((($(date -u +%s) - 1796083200) / 60 * 10))}
[ "${AAB:-}" != 1 ] || { [ "$build" = release ] || exit 2; }
. ../app/scripts/upload-signing.sh
case $build in release) Task=Release suffix= ;; debug) Task=Debug suffix=-dev ;; *) echo "BUILD is release or debug" >&2; exit 2 ;; esac
out=dist/native
mkdir -p "$out"
# Sized for the 10 GB runner (deploy/gitea-runner-limits.md): the same Gradle limits as the video app's build.
props="${GRADLE_USER_HOME:-$HOME/.gradle}/gradle.properties"
mkdir -p "$(dirname "$props")"
printf 'org.gradle.jvmargs=-Xmx2560m -XX:MaxMetaspaceSize=768m\nkotlin.compiler.execution.strategy=in-process\n' >"$props"
# BUILD_CORES and GRADLE_WORKERS: tools/emu-tour/build-apks.sh widens both when the host's cores are free.
workers=${GRADLE_WORKERS:-2}
cpus=$(taskset -pc $$ | sed 's/.*: //' | tr , '\n' | awk -F- '{for (i = $1; i <= ($2 == "" ? $1 : $2); i++) print i}' |
  head -"${BUILD_CORES:-4}" | paste -sd,)
aapt2=$(ls -d "$ANDROID_HOME"/build-tools/*/aapt2 | tail -1)
ANDROID_VERSION_CODE=$vc CI=1 node node_modules/expo/bin/cli prebuild -p android --clean --no-install
if [ "${AAB:-}" = 1 ]; then
  upload_signing
  abis=${ABIS:-armeabi-v7a,arm64-v8a,x86_64}
  (cd android && taskset -c "$cpus" ./gradlew bundleRelease --no-daemon -q --parallel --build-cache --max-workers="$workers" -PreactNativeArchitectures="$abis")
  cp android/app/build/outputs/bundle/release/app-release.aab "$out/catodi-music.aab"
  check_aab "$out/catodi-music.aab" 0 "$vc"
  exit 0
fi
[ -z "${ANDROID_UPLOAD_STORE_FILE:-}" ] || upload_signing
(cd android && taskset -c "$cpus" ./gradlew "assemble$Task" --no-daemon -q --parallel --build-cache --max-workers="$workers" -PreactNativeArchitectures="${ABIS:-arm64-v8a}")
apk="$out/catodi-music$suffix.apk"
cp android/app/build/outputs/apk/$build/app-$build.apk "$apk"
# The bundle's images and fonts, for build-apks.sh JS_ONLY=1 (tools/emu-tour/js-apk.sh checks its own against these).
[ "$build" = debug ] || (cd android/app/build/generated/res/react/$build && find . -type f | sort | xargs -r sha1sum) >"$out/.catodi-music$suffix.res"
[ -z "${ANDROID_UPLOAD_STORE_FILE:-}" ] || check_apk "$apk"
badging=$("$aapt2" dump badging "$apk")
echo "$badging" | grep -q "^launchable-activity:" || { echo "$apk: no launcher entry" >&2; exit 1; }
echo "$apk: $(wc -c <"$apk") bytes, $(echo "$badging" | sed -n "s/^package: name='\([^']*\)'.*versionName='\([^']*\)'.*/\1 \2/p"), abis ${ABIS:-arm64-v8a}"
