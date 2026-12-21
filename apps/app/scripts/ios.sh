#!/bin/sh
# The iOS and tvOS apps. Run from apps/app after `bun install`, on macOS with Xcode and CocoaPods (the Mac mini host,
# never its runner VM; tools/mac/ssh.sh gets there):
#   sh scripts/ios.sh phone tv -> dist/native/catodi-phone.app (iPhone and iPad), dist/native/catodi-tv.app (Apple TV):
#                                 Release simulator builds, ad-hoc signed (below), for `xcrun simctl install` (ios, tvos rows).
# Incremental, every cache kept: the native inputs (app config, package.json, bun.lock, plugins, modules, assets,
# patches) are hashed per variant.
#   - Prebuild (ios/, generated from app.config.ts, never committed) and `pod install` only when that hash changed.
#     ios/ is the last built variant; the other one waits in ios.<variant> (a rename keeps its paths and mtimes, so
#     alternating phone and tv rebuilds neither).
#   - xcodebuild only when the hash differs from the .app's last full build (or IOS_FULL=1); DerivedData stays in
#     build/ios-<variant>. ccache (Homebrew's, when on PATH) as Xcode's own C_COMPILER_LAUNCHER: RN's USE_CCACHE
#     swaps CC for a wrapper, which Xcode 26's explicit modules do not recognise, so nothing was cached. RN's
#     ccache.conf (sloppiness for Xcode), the cap from the environment (2 GiB: the Mac's disk is tight).
#   - Otherwise JS only, like tools/emu-tour/js-apk.sh: when anything in this app, packages/ or core/ is newer than
#     the .app's bundle, export:embed + hermesc into the .app (seconds instead of minutes); else nothing to do.
# -jobs 4: the Mac's runner VM shares its 10 cores.
# TestFlight: tools/mac/testflight.sh (device archive and upload, no EAS).
set -eu
# Ad-hoc signed (CODE_SIGN_IDENTITY=-, no team): signing embeds the simulated entitlements, without which the
# simulator's keychain refuses SecureStore and the app never gets past its first screen.
cd "$(dirname "$0")/.."
[ $# -gt 0 ] || set -- phone
# react-native is the react-native-tvos alias, which Bun stores under that name: the svg, reanimated and worklets pods
# look for node_modules/react-native next to the resolved package and fail without this.
export REACT_NATIVE_NODE_MODULES_DIR="$PWD/node_modules" CCACHE_MAXSIZE=2G \
  CCACHE_CONFIGPATH="$PWD/node_modules/react-native/scripts/xcode/ccache.conf"
ccache=$(command -v ccache || true)
mac=$([ "$(uname)" = Darwin ] && echo 1 || echo 0)

native_hash() { # the inputs of prebuild and the native build, for variant $1
  files=$(find app.config.ts package.json plugins modules assets ../../bun.lock ../../patches -type f | sort)
  { echo "$1"; echo "$files"; echo "$files" | xargs cat; } | cksum
}

js_only() { # $1 .app, $2 EXPO_TV: the release bundle as Xcode's bundle phase makes it, into the existing .app
  t=$(mktemp -d)
  entry=$(node -e "require('expo/scripts/resolveAppEntry')" "$PWD" ios absolute | tail -n 1)
  EXPO_TV=$2 node node_modules/expo/bin/cli export:embed --platform ios --dev false --entry-file "$entry" --minify false \
    --bundle-output "$t/main.jsbundle" --assets-dest "$1" >"$t/log" 2>&1 || { cat "$t/log" >&2; rm -rf "$t"; exit 1; }
  # The hermes-engine pod's compiler, as the bundle phase uses: its bytecode must match the app's VM.
  ios/Pods/hermes-engine/destroot/bin/hermesc -w -emit-binary -max-diagnostic-width=80 -O -out "$1/main.jsbundle" \
    "$t/main.jsbundle"
  rm -rf "$t"
}

for variant in "$@"; do
  case $variant in
    phone) tv=0 sdk=iphonesimulator dest='iOS Simulator' ;;
    tv) tv=1 sdk=appletvsimulator dest='tvOS Simulator' ;;
    *) echo "unknown variant $variant (phone or tv)" >&2; exit 2 ;;
  esac
  h="$variant $(native_hash $variant)"
  app=dist/native/catodi-$variant.app stamp=dist/native/.catodi-$variant.native
  # Swap in this variant's generated project (ios/.catodi-native holds "<variant> <hash>").
  cur=$(cut -d' ' -f1 ios/.catodi-native 2>/dev/null || true)
  if [ -n "$cur" ] && [ "$cur" != "$variant" ]; then
    rm -rf "ios.$cur" && mv ios "ios.$cur"
    [ -d "ios.$variant" ] && mv "ios.$variant" ios
  fi
  if [ "$(cat ios/.catodi-native 2>/dev/null)" != "$h" ]; then
    rm -f "$stamp"
    EXPO_TV=$tv CI=1 node node_modules/expo/bin/cli prebuild -p ios --clean --no-install
    [ $mac = 1 ] || { echo "ios/ generated; building needs macOS with Xcode" >&2; continue; }
    (cd ios && pod install)
    echo "$h" >ios/.catodi-native
  fi
  [ $mac = 1 ] || continue
  cmp -s ios/Podfile.lock ios/Pods/Manifest.lock || (cd ios && pod install)
  if [ -d "$app" ] && [ "$(cat "$stamp" 2>/dev/null)" = "$h" ] && [ -z "${IOS_FULL:-}" ]; then
    if [ -n "$(find . ../../packages ../../core \( -name node_modules -o -name .expo -o -path ./ios -o -path './ios.*' \
      -o -path ./build -o -path ./dist -o -path ./android \) -prune -o -type f -newer "$app/main.jsbundle" -print | head -1)" ]; then
      js_only "$app" $tv
      echo "$app (JS only)"
    else
      echo "$app (unchanged)"
    fi
    continue
  fi
  xcodebuild -quiet -jobs 4 -workspace ios/Catodi.xcworkspace -scheme Catodi -configuration Release -sdk $sdk \
    -destination "generic/platform=$dest" -derivedDataPath "build/ios-$variant" CODE_SIGN_IDENTITY=- \
    ${ccache:+C_COMPILER_LAUNCHER=$ccache CLANG_ENABLE_EXPLICIT_MODULES_WITH_COMPILER_LAUNCHER=YES} build
  mkdir -p dist/native && rm -rf "$app"
  cp -R "build/ios-$variant/Build/Products/Release-$sdk/Catodi.app" "$app"
  echo "$h" >"$stamp"
  echo "$app"
done
