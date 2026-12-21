// AND-12: only a start Android restores keeps the last page.
import { expect, test } from "bun:test";

const { lastPage } = require("./last-page.js");

const main = `class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    setTheme(R.style.AppTheme)
    super.onCreate(null)
  }
}
`;

test("last-page deletes the kept page before onCreate on a start without saved state, once", () => {
  const out = lastPage(main);
  expect(out).toContain(
    'if (savedInstanceState == null) for (f in listOf("last-page.json", "last-page.json.tmp")) java.io.File(filesDir, f).delete()\n    super.onCreate(null)',
  );
  expect(lastPage(out)).toBe(out);
  expect(() => lastPage("class MainActivity")).toThrow();
});
