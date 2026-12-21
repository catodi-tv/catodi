import { expect, test } from "bun:test";
import { langFile, langReady } from "./lang.ts";

const never = () => Promise.reject(new Error("must not load"));

test("a language whose strings are bundled is ready at once, nothing loads", async () => {
  expect(await langReady("en", never)).toBe("en");
  expect(await langReady("de", never)).toBe("de"); // under bun test every language is bundled
});

test("a split language loads its file, then speaks it", async () => {
  const table: Record<string, object> = { en: { a: "A" }, it: {} };
  const asked: string[] = [];
  const load = (src: string) => {
    asked.push(src);
    Object.assign(table.it as object, { a: "A it" }); // what lang-it.js does
    return Promise.resolve();
  };
  expect(await langReady("it", load, table)).toBe("it");
  expect(asked).toEqual([langFile("it")]);
  expect(langFile("it")).toBe("lang-it.js");
});

test("English when the file is missing or fills nothing", async () => {
  expect(await langReady("fr", never, { en: {}, fr: {} })).toBe("en");
  expect(await langReady("es", () => Promise.resolve(), { en: {}, es: {} })).toBe("en");
});
