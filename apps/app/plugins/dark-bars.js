// APP-52: both native apps are always dark (the video app by design; Music stays Cinema on native, theme-boot.ts), but
// the generated AppTheme is DayNight: in a light system theme Android asks for dark bar icons and, with 3-button
// navigation, draws its light contrast scrim under the dark app. Dark bars, light icons and no scrim, whatever the
// system theme (the apps inset their content from the bars themselves). Expo is looked up from the configured app,
// as in cleartext.js.
const ITEMS = {
  "android:windowLightStatusBar": "false",
  "android:windowLightNavigationBar": "false",
  "android:enforceStatusBarContrast": "false",
  "android:enforceNavigationBarContrast": "false",
};

/** Sets ITEMS on the AppTheme style of a parsed styles.xml (the shape expo's config plugins read and write). */
const darkBars = (styles) => {
  const theme = styles.resources.style?.find((s) => s.$.name === "AppTheme");
  if (!theme) throw new Error("dark-bars: no AppTheme in styles.xml");
  theme.item = (theme.item ?? []).filter((i) => !(i.$.name in ITEMS));
  for (const [name, value] of Object.entries(ITEMS))
    theme.item.push({ $: { name, "tools:targetApi": "29" }, _: value });
  return styles;
};

module.exports = (config) => {
  const root = config._internal?.projectRoot ?? process.cwd();
  const { withAndroidStyles } = require(require.resolve("expo/config-plugins", { paths: [root] }));
  return withAndroidStyles(config, (c) => {
    c.modResults = darkBars(c.modResults);
    return c;
  });
};
module.exports.darkBars = darkBars;
