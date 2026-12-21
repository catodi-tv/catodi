#!/bin/sh
# JS-only rebuild of a release APK (build-apks.sh JS_ONLY=1 runs it in the SDK image, from apps/<app>): bundles the JS
# as the release build does (expo export:embed, then hermesc -O, like the React Native Gradle plugin), puts it into the
# APK of the last full build, aligns it and signs it again with android/app/debug.keystore.
#   sh js-apk.sh <apk> <tv 0|1>
# Fails (and build-apks.sh does a full build) when the bundle's images or fonts differ from the full build's
# (dist/native/.<apk name>.res, written by scripts/android.sh): those live in the APK's compiled resources.
set -eu
apk=$1
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
mkdir -p "$t/assets" "$t/res"
res=$(dirname "$apk")/.$(basename "$apk" .apk).res
[ -f "$res" ] && [ -f android/app/debug.keystore ] || { echo "js-apk: no full build to start from" >&2; exit 3; }
entry=$(node -e "require('expo/scripts/resolveAppEntry')" "$PWD" android absolute)
cli=$(node --print "require.resolve('@expo/cli', { paths: [require.resolve('expo/package.json')] })")
hermesc=$(dirname "$(node --print "require.resolve('hermes-compiler/package.json', { paths: [require.resolve('react-native/package.json')] })")")/hermesc/linux64-bin/hermesc
EXPO_TV=$2 node "$cli" export:embed --platform android --dev false --entry-file "$entry" --minify false \
  --bundle-output "$t/index.android.bundle" --assets-dest "$t/res" >"$t/log" 2>&1 || { cat "$t/log" >&2; exit 1; }
(cd "$t/res" && find . -type f | sort | xargs -r sha1sum) | cmp -s - "$res" ||
  { echo "js-apk: the bundle's images or fonts changed" >&2; exit 3; }
# -output-source-map as in Gradle: it also moves the debug info out of the bytecode (about 750 KB for Music).
"$hermesc" -w -emit-binary -max-diagnostic-width=80 -O -output-source-map -out "$t/assets/index.android.bundle" "$t/index.android.bundle"
cp "$apk" "$t/in.apk"
# Stored, not deflated: React Native maps the bundle (the Gradle plugin's noCompress "bundle").
(cd "$t" && zip -q -0 in.apk assets/index.android.bundle)
bt=$(ls -d "$ANDROID_HOME"/build-tools/* | tail -1)
"$bt/zipalign" -P 16 -f 4 "$t/in.apk" "$t/out.apk"
"$bt/apksigner" sign --ks android/app/debug.keystore --ks-pass pass:android --ks-key-alias androiddebugkey \
  --key-pass pass:android "$t/out.apk"
mv "$t/out.apk" "$apk"
echo "$apk: $(wc -c <"$apk") bytes, JS only"
