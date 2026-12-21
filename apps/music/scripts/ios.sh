#!/bin/sh
# The Catodi Music iPhone/iPad app (no TV build, D8), like the video app's scripts/ios.sh. Run from apps/music after
# `bun install`, on macOS with Xcode and CocoaPods (the Mac mini host; tools/mac/ssh.sh gets there):
#   sh scripts/ios.sh -> dist/native/catodi-music.app: a Release simulator build, ad-hoc signed (below), for
#                        `xcrun simctl install` on iPhone and iPad.
# ios/ is generated from app.config.ts, never committed. modules/catodi-cast and catodi-ssdp are Android-only
# (platforms: ["android"]), so autolinking leaves them out of the Podfile; the JS runs without them.
set -eu
# Ad-hoc signed (CODE_SIGN_IDENTITY=-, no team): signing embeds the simulated entitlements, without which the
# simulator's keychain refuses SecureStore and the app never gets past its first screen.
cd "$(dirname "$0")/.."
# react-native is the react-native-tvos alias; ccache: see the video app's ios.sh.
export REACT_NATIVE_NODE_MODULES_DIR="$PWD/node_modules" CCACHE_MAXSIZE=2G \
  CCACHE_CONFIGPATH="$PWD/node_modules/react-native/scripts/xcode/ccache.conf"
ccache=$(command -v ccache || true)
CI=1 node node_modules/expo/bin/cli prebuild -p ios --clean --no-install
[ "$(uname)" = Darwin ] || { echo "ios/ generated; building needs macOS with Xcode" >&2; exit 0; }
(cd ios && pod install)
xcodebuild -quiet -jobs 4 -workspace ios/CatodiMusic.xcworkspace -scheme CatodiMusic -configuration Release \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath build/ios-phone \
  CODE_SIGN_IDENTITY=- ${ccache:+C_COMPILER_LAUNCHER=$ccache CLANG_ENABLE_EXPLICIT_MODULES_WITH_COMPILER_LAUNCHER=YES} build
app=dist/native/catodi-music.app
mkdir -p dist/native && rm -rf "$app"
cp -R build/ios-phone/Build/Products/Release-iphonesimulator/CatodiMusic.app "$app"
echo "$app"
