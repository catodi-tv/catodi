// Home on native (phone and TV) is one virtualised list (ar-perf, APP-51): every row and card used to mount at once,
// which made it stutter while scrolling. The web keeps its ScrollView (it needs every row in the DOM; see index.tsx).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const home = readFileSync(join(import.meta.dir, "../app/index.tsx"), "utf8");
const nativeHome = () => home.slice(home.indexOf("// Native (phone and TV): one virtualised list"));

test("native Home renders its sections as FlatList items, only the web its ScrollView", () => {
  const native = nativeHome();
  expect(native).toContain("<FlatList");
  expect(native).toContain('listWindow("page"');
  expect(native).toContain("data={sections.items}");
  expect(home).toMatch(/if \(isWeb\)\s+return \(\s+<ScrollView/);
  expect(home).not.toMatch(/isWeb \|\| isTV\)\s+return/);
});

test("the native list spaces items by their own margin, never by gap (spacers would get one too)", () => {
  const native = nativeHome().slice(0, nativeHome().indexOf("type SectionItem"));
  expect(native).not.toMatch(/\bgap:/);
  expect(native).toContain("marginTop:");
});

// APP-51's root cause: on TV react-native-tvos wraps a list's ScrollView in a TVFocusGuideView (minHeight 1, no flex),
// so a `flex: 1` FlatList collapsed to 1px and the TV's Home drew nothing. patches/ backports 0.89's fix: the guide
// takes the list's flex. This fails when the patch is lost (an upgrade, an install without patchedDependencies).
test("the TV focus guide around a list takes the list's flex (patched virtualized-lists)", () => {
  const rn = createRequire(
    createRequire(join(import.meta.dir, "../package.json")).resolve("react-native/package.json"),
  );
  const list = readFileSync(rn.resolve("@react-native-tvos/virtualized-lists/Lists/VirtualizedList.js"), "utf8");
  expect(list).toMatch(/<TVFocusGuideView\s+style=\{tvFocusGuideStyle\(this\.props\.style\)\}/);
  const fn = list.slice(list.indexOf("function tvFocusGuideStyle"));
  for (const k of ["flex", "flexGrow", "flexShrink", "flexBasis", "alignSelf"])
    expect(fn).toContain(`'${k}' in flatStyle`);
  expect(list).toMatch(/tvFocusGuide: \{\s+flexGrow: 1,\s+flexShrink: 1,/);
});

test("native Browse virtualises its grid's rows; the web keeps its ScrollView", () => {
  const browse = readFileSync(join(import.meta.dir, "../app/browse/[kind].tsx"), "utf8");
  expect(browse).toMatch(/if \(isWeb\)\s+return \(\s+<ScrollView/);
  const native = browse.slice(browse.indexOf("// Native (phone and TV, APP-51)"), browse.indexOf("\nconst rowKey"));
  expect(native).toContain("<FlatList");
  expect(native).toContain("data={grid.rows}");
  expect(native).not.toMatch(/\bgap:/);
});

test("native Browse keys its grid rows by their place, never by a card's id (duplicates across pages)", () => {
  const browse = readFileSync(join(import.meta.dir, "../app/browse/[kind].tsx"), "utf8");
  expect(browse).toContain("keyExtractor={rowKey}");
  expect(browse).toContain("const rowKey = (_row: unknown, index: number) => String(index);");
});
