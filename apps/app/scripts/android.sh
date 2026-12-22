#!/bin/sh
# Builds the Android APKs inside the Android SDK image (reactnativecommunity/react-native-android,
# which has the SDK, the NDK, JDK 17 and Node). Run from apps/app after `bun install`:
#   sh scripts/android.sh phone tv     -> dist/native/catodi-phone.apk, dist/native/catodi-tv.apk
# phone: arm64-v8a (every phone of the last years). tv: also armeabi-v7a, since many Android TV devices run a 32-bit
# userland on 64-bit chips. ABIS overrides both (e.g. ABIS=x86_64 for an emulator).
# Each build is `expo prebuild --clean` (android/ is generated, never committed; app.config.ts is the source) then
# `gradlew assembleRelease`: the JS bundle is inside, signed with the template's debug key, or with the key in
# ANDROID_UPLOAD_* when set (upload-signing.sh; the APKs on GitHub releases).
set -eu
cd "$(dirname "$0")/.."
# BUILD=debug makes a development build instead (…-dev.apk): no bundle inside, it loads the JS from Metro
# (`expo start`, port 8081; `adb reverse tcp:8081 tcp:8081`), for iterating on an emulator. See tools/emu-tour/dev.sh.
build=${BUILD:-release}
# AAB=1 (from tools/emu-tour/build-apks.sh): a Play bundle (dist/native/catodi-<variant>.aab) signed with the upload key.
# versionCode: UTC minutes since 1 Dec 2026 times 10, + 1 for the TV build (Play wants distinct codes per bundle of one
# app, rising with every upload, and blocks a first release from 1970's minutes as "too close to the 2100000000 limit");
# VERSION_CODE sets the phone's. Grows 5.3 million a year: fine for centuries.
vc=${VERSION_CODE:-$((($(date -u +%s) - 1796083200) / 60 * 10))}
[ "${AAB:-}" != 1 ] || { [ "$build" = release ] || exit 2; }
. ../app/scripts/upload-signing.sh
case $build in release) Task=Release suffix= ;; debug) Task=Debug suffix=-dev ;; *) echo "BUILD is release or debug" >&2; exit 2 ;; esac
out=dist/native
mkdir -p "$out"
# Sized for a machine with 10 GB: one Gradle JVM (Kotlin compiles inside it), two workers,
# and Gradle pinned to four CPUs, because each native (CMake) build runs ninja with CPUs + 2 clang++ jobs of about
# 220 MB each: on a 20-core host that alone went past a 6 GB cap. Four workers and a Kotlin daemon went past 8 GB.
props="${GRADLE_USER_HOME:-$HOME/.gradle}/gradle.properties"
mkdir -p "$(dirname "$props")"
printf 'org.gradle.jvmargs=-Xmx2560m -XX:MaxMetaspaceSize=768m\nkotlin.compiler.execution.strategy=in-process\n' >"$props"
# BUILD_CORES and GRADLE_WORKERS: tools/emu-tour/build-apks.sh widens both when the host's cores are free.
workers=${GRADLE_WORKERS:-2}
# The first four CPUs this process may use (taskset prints them as a list of ranges, e.g. "0-7,12").
cpus=$(taskset -pc $$ | sed 's/.*: //' | tr , '\n' | awk -F- '{for (i = $1; i <= ($2 == "" ? $1 : $2); i++) print i}' |
  head -"${BUILD_CORES:-4}" | paste -sd,)
aapt2=$(ls -d "$ANDROID_HOME"/build-tools/*/aapt2 | tail -1)

for variant in "$@"; do
  case $variant in
    phone) tv=0 abis=${ABIS:-arm64-v8a} ;;
    tv) tv=1 abis=${ABIS:-armeabi-v7a,arm64-v8a} ;;
    *) echo "unknown variant $variant (phone or tv)" >&2; exit 2 ;;
  esac
  EXPO_TV=$tv ANDROID_VERSION_CODE=$((vc + tv)) CI=1 node node_modules/expo/bin/cli prebuild -p android --clean --no-install
  # The scanner's barcode library (6 MB per ABI): a TV shows NoCamera and never loads it (ui-core qr-scan.tsx).
  [ "$tv" = 0 ] || printf '\nandroid.packagingOptions.excludes=**/libbarhopper_v3.so\n' >>android/gradle.properties
  if [ "${AAB:-}" = 1 ]; then
    upload_signing
    (cd android && taskset -c "$cpus" ./gradlew bundleRelease --no-daemon -q --parallel --build-cache --max-workers="$workers" -PreactNativeArchitectures="$abis")
    cp android/app/build/outputs/bundle/release/app-release.aab "$out/catodi-$variant.aab"
    check_aab "$out/catodi-$variant.aab" "$tv" $((vc + tv))
    continue
  fi
  [ -z "${ANDROID_UPLOAD_STORE_FILE:-}" ] || upload_signing
  (cd android && taskset -c "$cpus" ./gradlew "assemble$Task" --no-daemon -q --parallel --build-cache --max-workers="$workers" -PreactNativeArchitectures="$abis")
  apk="$out/catodi-$variant$suffix.apk"
  cp android/app/build/outputs/apk/$build/app-$build.apk "$apk"
  # The bundle's images and fonts, for build-apks.sh JS_ONLY=1 (tools/emu-tour/js-apk.sh checks its own against these).
  [ "$build" = debug ] || (cd android/app/build/generated/res/react/$build && find . -type f | sort | xargs -r sha1sum) >"$out/.catodi-$variant$suffix.res"
  [ -z "${ANDROID_UPLOAD_STORE_FILE:-}" ] || check_apk "$apk"
  # The launcher entry decides where the APK shows up: the TV build must have the leanback one, the phone build not.
  badging=$("$aapt2" dump badging "$apk")
  if [ "$tv" = 1 ]; then
    echo "$badging" | grep -q "^leanback-launchable-activity:" || { echo "$apk: no leanback launcher entry" >&2; exit 1; }
  elif echo "$badging" | grep -q "^leanback-launchable-activity:"; then
    echo "$apk: phone build has a leanback launcher entry" >&2; exit 1
  fi
  echo "$apk: $(wc -c <"$apk") bytes, $(echo "$badging" | sed -n "s/^package: name='\([^']*\)'.*versionName='\([^']*\)'.*/\1 \2/p"), abis $abis"
done
