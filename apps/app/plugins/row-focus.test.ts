// Left and right stay in the row on Android TV: the check goes into the activity's class, once.
import { expect, test } from "bun:test";

const { rowFocus } = require("./row-focus.js");

const main = `class MainActivity : ReactActivity() {
  override fun getMainComponentName(): String = "main"
}
`;

test("row-focus adds the key check inside the class, once", () => {
  const out: string = rowFocus(main);
  expect(out.match(/override fun dispatchKeyEvent/g)).toHaveLength(1);
  expect(out.trimEnd().endsWith("}")).toBe(true);
  expect(out.split("{").length).toBe(out.split("}").length);
  expect(rowFocus(out)).toBe(out);
});

test("row-focus refuses an activity that already handles keys", () => {
  expect(() => rowFocus(main.replace("getMainComponentName", "dispatchKeyEvent"))).toThrow();
});
