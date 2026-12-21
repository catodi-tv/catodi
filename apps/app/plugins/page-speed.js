// Android page moves run twice as fast (owner, 30 Nov 2026): react-native-screens slides its Stack pages (and Music's
// full player, slide_from_bottom) with fixed XML tweens at the system's config_mediumAnimTime (400 ms); the native
// Stack takes no duration on Android. The app's own res/anim files of the same names replace the library's. Each
// slide's partner (the page going out, or the still page under a sheet) gets the same time so both end together.
// PAGE_MS is ui-core's `duration.page` (app config cannot import app code at build time). Expo is looked up from the
// configured app, as in cleartext.js.
const fs = require("node:fs");
const path = require("node:path");

const PAGE_MS = 200;
const A = 'xmlns:android="http://schemas.android.com/apk/res/android"';
const move = (axis, from, to) =>
  `<translate ${A} android:duration="${PAGE_MS}" android:from${axis}Delta="${from}" android:to${axis}Delta="${to}" />`;

/** File name (without .xml) → contents, for every tween slide_from_right/left/bottom uses. */
const anims = () => ({
  rns_slide_in_from_right: move("X", "100%", "0%"),
  rns_slide_out_to_left: move("X", "0%", "-100%"),
  rns_slide_in_from_left: move("X", "-100%", "0%"),
  rns_slide_out_to_right: move("X", "0%", "100%"),
  rns_slide_in_from_bottom: move("Y", "100%", "0%"),
  rns_slide_out_to_bottom: move("Y", "0%", "100%"),
  rns_no_animation_medium: `<alpha ${A} android:duration="${PAGE_MS}" android:fromAlpha="1.0" android:toAlpha="1.0" />`,
});

module.exports = (config) => {
  const root = config._internal?.projectRoot ?? process.cwd();
  const { withDangerousMod } = require(require.resolve("expo/config-plugins", { paths: [root] }));
  return withDangerousMod(config, [
    "android",
    (c) => {
      const dir = path.join(c.modRequest.platformProjectRoot, "app/src/main/res/anim");
      fs.mkdirSync(dir, { recursive: true });
      for (const [name, xml] of Object.entries(anims()))
        fs.writeFileSync(path.join(dir, `${name}.xml`), `<?xml version="1.0" encoding="utf-8"?>\n${xml}\n`);
      return c;
    },
  ]);
};
module.exports.anims = anims;
module.exports.PAGE_MS = PAGE_MS;
