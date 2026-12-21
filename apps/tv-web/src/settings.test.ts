import { expect, test } from "bun:test";
import type { S } from "./api.ts";
import { tone } from "./menu.tsx";
import { audioLine, shownChips, toggled } from "./settings.tsx";

const profile = (chips: string[], audioLanguages: string[]) => ({ chips, audioLanguages }) as unknown as S["Profile"];

test("the shown chips: the profile's own, else its sound languages, only those the server offers", () => {
  expect(shownChips(profile(["it"], ["de", "it"]), ["de", "it", "en"])).toEqual(["it"]);
  expect(shownChips(profile([], ["de", "it"]), ["de", "it", "en"])).toEqual(["de", "it"]);
  expect(shownChips(profile(["fr"], ["de"]), ["de", "it"])).toEqual([]);
});

test("a toggle adds or removes one language and never leaves none", () => {
  expect(toggled(["de"], "it")).toEqual(["de", "it"]);
  expect(toggled(["de", "it"], "de")).toEqual(["it"]);
  expect(toggled(["de"], "de")).toEqual(["de"]);
});

test("sound languages read as words; avatar grounds follow the household's order", () => {
  expect(audioLine(["de", "it"])).toBe("Deutsch, Italiano");
  const ps = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }];
  expect(ps.map((p) => tone(ps, p.id))).toEqual(["a0", "a1", "a2", "a3", "a0"]);
  expect(tone(ps, undefined)).toBe("a0");
});
