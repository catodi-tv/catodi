import { expect, test } from "bun:test";
import { chosenLanguage, languageFor } from "./language.ts";

test("the person's language wins, then the device's choice, then the device's own", () => {
  const device = ["it-CH", "en"];
  expect(languageFor({ person: "de", chosen: "fr", device })).toBe("de");
  expect(languageFor({ person: null, chosen: "fr", device })).toBe("fr");
  expect(languageFor({ person: null, chosen: null, device })).toBe("it");
  expect(languageFor({ person: null, chosen: null, device: ["ja"] })).toBe("en");
});

test("choosing tells whoever listens", () => {
  let n = 0;
  const off = chosenLanguage.subscribe(() => n++);
  chosenLanguage.set("es");
  expect([chosenLanguage.get(), n]).toEqual(["es", 1]);
  off();
  chosenLanguage.set("de");
  expect(n).toBe(1);
});
