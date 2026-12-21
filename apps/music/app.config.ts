import type { ExpoConfig } from "expo/config";
import pkg from "./package.json";

const ink0 = "#0B0908"; // ui-core color.ink0; app.config cannot import app code at build time.

// Catodi Music (D8): its own app, talking to its own server. Phone, tablet and web; no TV build.
const config: ExpoConfig = {
  name: "Catodi Music",
  slug: "catodi-music",
  scheme: "catodi-music",
  version: pkg.version, // one version: the device list shows the same (AND-9)
  orientation: "default",
  userInterfaceStyle: "automatic",
  backgroundColor: ink0,
  icon: "./assets/icon.png", // tools/app-icons.sh renders these from the design logos
  ios: {
    bundleIdentifier: "tv.catodi.music",
    supportsTablet: true,
    // Native Music is always Cinema (theme-boot.ts): with "automatic", a light system theme gave dark status-bar text
    // on the dark app (the status bar follows the view controllers, react-native-screens). Android: plugins/dark-bars.
    userInterfaceStyle: "dark",
    config: { usesNonExemptEncryption: false },
    // The quiet sweep for a server on the home network (packages/account find-server) and the server itself on the
    // LAN: iOS asks for local network access the first time the app talks to a LAN address. Speakers are AirPlay
    // only on iOS (D33): no speaker search, no multicast entitlement.
    infoPlist: {
      NSLocalNetworkUsageDescription: "Catodi Music connects to your Catodi Music server on this network.",
    },
  },
  android: {
    package: "tv.catodi.music",
    adaptiveIcon: { foregroundImage: "./assets/adaptive-foreground.png", backgroundColor: ink0 },
    versionCode: Number(process.env.ANDROID_VERSION_CODE) || 1, // scripts/android.sh: UTC minutes since 1 Dec 2026, TV + 1
    // WAKE_LOCK: the expo-audio patch keeps the Wi-Fi awake while playing (setWakeMode); not only via catodi-cast.
    permissions: ["ACCESS_WIFI_STATE", "CHANGE_WIFI_MULTICAST_STATE", "WAKE_LOCK"],
  },
  web: { output: "single", bundler: "metro", name: "Catodi Music", themeColor: ink0, backgroundColor: ink0 },
  plugins: [
    "expo-router",
    "expo-localization",
    "expo-secure-store",
    // The native launch screen (tools/app-icons.sh renders splash.png); SDK 58 applies it only through this plugin.
    ["expo-splash-screen", { image: "./assets/splash.png", backgroundColor: ink0, imageWidth: 200 }],
    // The household server is plain http on the LAN, and so are the speakers (MUSIC-7): the video app's plugin.
    "../app/plugins/cleartext",
    "../app/plugins/dark-bars", // the video app's plugin: native Music is always Cinema (dark), so are its bars
    "../app/plugins/camera-optional", // the video app's plugin: the scanner is optional, no camera required
    "../app/plugins/page-speed", // the video app's plugin: page and full-player slides at duration.page
    "../app/plugins/last-page", // the video app's plugin: the last page comes back only after Android ended the app
    // The native audio engine (src/native-audio.ts): playback goes on with the screen off and in the background, with
    // the media notification and lock-screen controls. Music records nothing: no microphone permission.
    ["expo-audio", { microphonePermission: false, recordAudioAndroid: false, enableBackgroundPlayback: true }],
    // Code sign-in: the QR scanner (packages/ui-core qr-scan.tsx) reads the code a TV shows.
    [
      "expo-camera",
      {
        cameraPermission: "Catodi Music scans the QR code a TV shows to sign in.",
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
  ],
  experiments: { typedRoutes: true },
};

export default config;
