import type { ExpoConfig } from "expo/config";
import pkg from "./package.json";

const ink0 = "#0B0908"; // ui-core color.ink0; app.config cannot import app code at build time.

// The Apple TV icon (two layers: tvOS moves the cat over the tile when focused) and top shelf, from tools/app-icons.sh.
const appleTVImages = (d: string) => {
  const layers = (size: string) => ({ front: `${d}/icon-front-${size}.png`, back: `${d}/icon-back-${size}.png` });
  return {
    iconSmallLayers: layers("400x240"),
    iconSmall2xLayers: layers("800x480"),
    iconLayers: layers("1280x768"),
    topShelf: `${d}/top-shelf.png`,
    topShelf2x: `${d}/top-shelf@2x.png`,
    topShelfWide: `${d}/top-shelf-wide.png`,
    topShelfWide2x: `${d}/top-shelf-wide@2x.png`,
  };
};

// One project for phone, tablet, web, Android TV and Apple TV. `EXPO_TV=1 expo prebuild` (script prebuild:tv, and
// scripts/ios.sh tv) makes the TV build: @react-native-tvos/config-tv adds the leanback launcher entry and the TV banner
// on Android, and on tvOS the Podfile platform and the brand assets. Expo autolinking leaves the iOS-only pods
// (expo-camera, expo-router's native part, expo-web-browser) out of the tvOS target by itself.
const config: ExpoConfig = {
  name: "Catodi",
  slug: "catodi",
  scheme: "catodi",
  version: pkg.version, // one version: the device list shows the same (AND-9)
  orientation: "default",
  userInterfaceStyle: "dark",
  backgroundColor: ink0,
  icon: "./assets/icon.png", // tools/app-icons.sh renders the icons, splash and TV banner from the design logos
  ios: {
    bundleIdentifier: "tv.catodi.app",
    supportsTablet: true,
    config: { usesNonExemptEncryption: false },
    // The quiet sweep for a server on the home network (packages/account find-server): iOS asks for local network
    // access the first time the app talks to a LAN address, typed or swept.
    infoPlist: {
      NSLocalNetworkUsageDescription: "Catodi connects to your Catodi server on this network.",
    },
  },
  android: {
    package: "tv.catodi.app",
    adaptiveIcon: { foregroundImage: "./assets/adaptive-foreground.png", backgroundColor: ink0 },
    versionCode: Number(process.env.ANDROID_VERSION_CODE) || 1, // scripts/android.sh: UTC minutes since 1 Dec 2026, TV + 1
    // expo-network brings ACCESS_NETWORK_STATE and ACCESS_WIFI_STATE (normal, no prompt) for the network sweep.
    permissions: ["ACCESS_WIFI_STATE"],
  },
  web: { output: "single", bundler: "metro", name: "Catodi", themeColor: ink0, backgroundColor: ink0 },
  plugins: [
    "expo-router",
    "expo-localization",
    "expo-secure-store",
    "expo-web-browser",
    // A video goes on as sound with the phone locked or the app in the background, AirPlay too (src/Video.tsx
    // staysActiveInBackground): iOS UIBackgroundModes audio, Android the media playback service and its permissions.
    // Picture in picture (PG-2): the button and leaving the app mid-play; Android's activity supportsPictureInPicture.
    ["expo-video", { supportsBackgroundPlayback: true, supportsPictureInPicture: true }],
    // The native launch screen (tools/app-icons.sh renders splash.png); SDK 58 applies it only through this plugin.
    ["expo-splash-screen", { image: "./assets/splash.png", backgroundColor: ink0, imageWidth: 200 }],
    "./plugins/cleartext",
    "./plugins/dark-bars", // dark system bars, no light scrim under 3-button navigation (APP-52)
    "./plugins/camera-optional", // the scanner is optional: a TV without a camera still installs the app
    "./plugins/page-speed", // Android page slides at ui-core's duration.page, twice the system's speed
    "./plugins/last-page", // AND-12: only a start Android restores after it ended the app reopens the last page
    "./plugins/row-focus", // Android TV: left and right never jump to another row
    [
      "expo-camera",
      {
        cameraPermission: "Catodi scans the QR code a TV shows to sign in.",
        microphonePermission: false, // the scanner records no sound; false drops the iOS prompt text
        recordAudioAndroid: false,
      },
    ],
    [
      "@react-native-tvos/config-tv",
      {
        androidTVBanner: "./assets/tv-banner.png",
        // Play's Android TV-only track refuses a bundle that does not require leanback; the phone build is unaffected.
        androidTVRequired: true,
        appleTVImages: appleTVImages("./assets/appletv"),
      },
    ],
  ],
  experiments: { typedRoutes: true },
};

export default config;
