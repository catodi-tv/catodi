import { afterEach, expect, test } from "bun:test";
import { copyText } from "./copy.ts";

const real = { navigator: globalThis.navigator, document: globalThis.document };
const put = (name: string, value: unknown) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
afterEach(() => {
  put("navigator", real.navigator);
  put("document", real.document);
});

/** A page whose execCommand copies the selected field, or refuses. */
function page(allow: boolean) {
  const seen = { copied: null as string | null, open: 0 };
  let selected = "";
  put("document", {
    activeElement: null,
    body: { append: () => void seen.open++ },
    createElement: () => ({
      value: "",
      style: {},
      focus() {},
      select() {
        selected = this.value;
      },
      remove: () => void seen.open--,
    }),
    execCommand: () => {
      if (allow) seen.copied = selected;
      return allow;
    },
  });
  return seen;
}

test("https: the clipboard", async () => {
  const got: string[] = [];
  put("navigator", { clipboard: { writeText: async (s: string) => void got.push(s) } });
  expect(await copyText("a")).toBe(true);
  expect(got).toEqual(["a"]);
});

test("plain http has no navigator.clipboard: a hidden field is copied and removed", async () => {
  put("navigator", {});
  const seen = page(true);
  expect(await copyText("http://192.168.1.5:7787/join#t=x")).toBe(true);
  expect(seen).toEqual({ copied: "http://192.168.1.5:7787/join#t=x", open: 0 });
});

test("refused both ways: false, so the button can say so", async () => {
  put("navigator", { clipboard: { writeText: () => Promise.reject(new Error("denied")) } });
  const seen = page(false);
  expect(await copyText("x")).toBe(false);
  expect(seen).toEqual({ copied: null, open: 0 });
});
