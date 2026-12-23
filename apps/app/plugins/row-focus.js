// Android TV: left and right never leave the row. With nothing straight across, Android's focus search takes the nearest
// view of another row: Right on a title's last button went to a film card below, Left on a genre panel to the logo.
// Such a press does nothing here. A page with two columns makes each a focus guide, which is as tall as its column
// (app/requests/index.tsx). The remote's event still reaches JS: React Native sends it on the key's release.
const CODE = `
  override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean =
    (event.action == android.view.KeyEvent.ACTION_DOWN && leavesRow(event.keyCode)) || super.dispatchKeyEvent(event)

  private fun leavesRow(key: Int): Boolean {
    val dir = when (key) {
      android.view.KeyEvent.KEYCODE_DPAD_LEFT -> android.view.View.FOCUS_LEFT
      android.view.KeyEvent.KEYCODE_DPAD_RIGHT -> android.view.View.FOCUS_RIGHT
      else -> return false
    }
    val from = currentFocus ?: return false
    if (from is android.widget.EditText) return false
    val to = from.focusSearch(dir) ?: return false
    if (to === from) return false
    val a = IntArray(2).also(from::getLocationOnScreen)[1]
    val b = IntArray(2).also(to::getLocationOnScreen)[1]
    return b >= a + from.height || a >= b + to.height
  }
`;

/** MainActivity.kt with the key check at the end of the class, once. */
const rowFocus = (src) => {
  if (src.includes("leavesRow")) return src;
  const at = src.lastIndexOf("}");
  if (at < 0 || src.includes("fun dispatchKeyEvent")) throw new Error("row-focus: MainActivity is not as expected");
  return src.slice(0, at) + CODE + src.slice(at);
};

module.exports = (config) => {
  if (!/^(1|true)$/.test(process.env.EXPO_TV ?? "")) return config;
  const root = config._internal?.projectRoot ?? process.cwd();
  const { withMainActivity } = require(require.resolve("expo/config-plugins", { paths: [root] }));
  return withMainActivity(config, (c) => {
    if (c.modResults.language !== "kt") throw new Error("row-focus: MainActivity is not Kotlin");
    c.modResults.contents = rowFocus(c.modResults.contents);
    return c;
  });
};
module.exports.rowFocus = rowFocus;
