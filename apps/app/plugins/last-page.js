// AND-12 (decision 31): Android reopens the last page only after it ended the app in the background itself. Then it
// recreates the activity with its saved state (React Native drops that bundle, `super.onCreate(null)`, but the
// activity still gets it); after a swipe from Recents, Back or a first start there is none. So a start without it
// deletes the page the app kept (ui-core last-page.ts: `last-page.json` in the documents folder, Android's filesDir)
// and the app opens Home. Both apps. Expo is looked up from the configured app, as in cleartext.js.
const LINE =
  '    if (savedInstanceState == null) for (f in listOf("last-page.json", "last-page.json.tmp")) java.io.File(filesDir, f).delete()\n';

/** MainActivity.kt with the delete before its `super.onCreate(null)`, once. */
const lastPage = (src) => {
  if (src.includes("last-page.json")) return src;
  const at = src.indexOf("    super.onCreate(null)");
  if (at < 0) throw new Error("last-page: no super.onCreate(null) in MainActivity");
  return src.slice(0, at) + LINE + src.slice(at);
};

module.exports = (config) => {
  const root = config._internal?.projectRoot ?? process.cwd();
  const { withMainActivity } = require(require.resolve("expo/config-plugins", { paths: [root] }));
  return withMainActivity(config, (c) => {
    if (c.modResults.language !== "kt") throw new Error("last-page: MainActivity is not Kotlin");
    c.modResults.contents = lastPage(c.modResults.contents);
    return c;
  });
};
module.exports.lastPage = lastPage;
