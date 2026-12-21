// A household server is usually plain http on the LAN (principle 1: no certificates to set up), and Android blocks
// cleartext traffic by default from API 28: the emulator tour found "Cannot reach your server" on every http address.
// The Music app uses this plugin too, and its image installs only Music's packages (servers/music/Dockerfile), so
// expo is looked up from the app being configured, not from this file's folder.
module.exports = (config) => {
  const root = config._internal?.projectRoot ?? process.cwd();
  const { withAndroidManifest } = require(require.resolve("expo/config-plugins", { paths: [root] }));
  return withAndroidManifest(config, (c) => {
    c.modResults.manifest.application[0].$["android:usesCleartextTraffic"] = "true";
    return c;
  });
};
