import { expect, test } from "bun:test";
import { firstOfEach, letterOf, reached, target } from "./az.ts";

test("letters ignore 'the', accents and case; digits and signs are #", () => {
  expect(letterOf("The Long Room")).toBe("L");
  expect(letterOf("Ärzte")).toBe("A");
  expect(letterOf("beyoncé")).toBe("B");
  expect(letterOf("99 Luftballons")).toBe("#");
  expect(letterOf("!!!")).toBe("#");
  expect(letterOf("The")).toBe("T");
});

test("the jump lands on the letter or the next one with entries", () => {
  const firsts = firstOfEach(["1 Up", "Abba", "Air", "Bob", "Dylan", "The Eels"]);
  expect(firsts).toEqual({ "#": 0, A: 1, B: 3, D: 4, E: 5 });
  expect(target("B", firsts)).toBe("B");
  expect(target("C", firsts)).toBe("D");
  expect(target("Z", firsts)).toBeNull();
});

test("more pages are needed until the loaded names reach the letter", () => {
  expect(reached("M", "Kate")).toBe(false);
  expect(reached("M", "Madonna")).toBe(true);
  expect(reached("M", "Nina")).toBe(true);
  expect(reached("A", undefined)).toBe(false);
});
