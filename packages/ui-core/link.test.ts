import { expect, mock, test } from "bun:test";

mock.module("react-native", () => ({ Platform: { OS: "web", isTV: false } }));
const { linkPress, navLink } = await import("./link.ts");

const click = (n: object = {}) => {
  let prevented = false;
  return { e: { nativeEvent: n, preventDefault: () => (prevented = true) } as never, prevented: () => prevented };
};

test("a plain click navigates in the page and cancels the browser's load", () => {
  const seen: string[] = [];
  const c = click({ button: 0 });
  navLink("/library", (h) => seen.push(h)).onPress(c.e);
  expect(seen).toEqual(["/library"]);
  expect(c.prevented()).toBe(true);
});

test("modified clicks and the middle button keep the browser's own tab", () => {
  for (const n of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { button: 1 }]) {
    const seen: string[] = [];
    const c = click(n);
    linkPress("/x", () => seen.push("x"))(c.e);
    expect(seen).toEqual([]);
    expect(c.prevented()).toBe(false);
  }
});

test("the web link carries its href", () => {
  expect(navLink("/a", () => {}).href).toBe("/a");
});
