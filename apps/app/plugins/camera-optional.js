// The QR scanner's CAMERA permission makes Android (and Play) treat a camera as required, so the Android TV build
// would not install on a TV without one, nor the phone builds on a tablet without a back camera. The scanner is
// optional everywhere (codes can be typed), so the features are declared not required. Music uses it too; expo is
// looked up from the app being configured, as in cleartext.js.
// The scanner's own activities are locked to portrait, which Android reads as "needs a portrait screen": Play offered the
// app to no TV at all (Sony BRAVIA VH1, Dec 2026). ACCESS_WIFI_STATE likewise implies Wi-Fi; a box on a cable has none.
const features = [
  "android.hardware.camera",
  "android.hardware.camera.autofocus",
  "android.hardware.screen.portrait",
  "android.hardware.wifi",
];

module.exports = (config) => {
  const root = config._internal?.projectRoot ?? process.cwd();
  const { withAndroidManifest } = require(require.resolve("expo/config-plugins", { paths: [root] }));
  return withAndroidManifest(config, (c) => {
    const m = c.modResults.manifest;
    const have = (m["uses-feature"] ?? []).filter((f) => !features.includes(f.$["android:name"]));
    const optional = features.map((name) => ({ $: { "android:name": name, "android:required": "false" } }));
    m["uses-feature"] = [...have, ...optional];
    return c;
  });
};
