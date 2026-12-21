import { expect, test } from "bun:test";
import type { S } from "./api.ts";
import { COLUMNS, KEYS, keyOf, MAX, PEOPLE, searchPath, searchView, typed } from "./search.ts";

test("the keyboard has every letter and digit, in full rows of seven", () => {
  for (const c of "abcdefghijklmnopqrstuvwxyz0123456789") expect(KEYS).toContain(c);
  expect(KEYS.length % COLUMNS).toBe(0);
  expect(new Set(KEYS).size).toBe(KEYS.length);
});

test("typing: letters append, space never leads or doubles, delete takes one back, the length is capped", () => {
  expect(typed("", "space")).toBe("");
  expect(typed("na", "c")).toBe("nac");
  expect(typed("nach", "space")).toBe("nach ");
  expect(typed("nach ", "space")).toBe("nach ");
  expect(typed("nach", "delete")).toBe("nac");
  expect(typed("", "delete")).toBe("");
  const full = "x".repeat(MAX);
  expect(typed(full, "y")).toBe(full);
  expect(typed(full, "space")).toBe(full);
});

test("a hardware keyboard types letters, space and backspace; other keys are not typing", () => {
  expect(keyOf({ key: "N", keyCode: 78 })).toBe("n");
  expect(keyOf({ key: "é", keyCode: 0 })).toBe("é");
  expect(keyOf({ key: " ", keyCode: 32 })).toBe("space");
  expect(keyOf({ key: "Backspace", keyCode: 8 })).toBe("delete");
  expect(keyOf({ key: "ArrowLeft", keyCode: 37 })).toBeUndefined();
  expect(keyOf({ key: "Enter", keyCode: 13 })).toBeUndefined();
});

test("the path trims the text and sends the chips only when there are some", () => {
  expect(searchPath(" nach ", "de,it")).toBe("/api/v1/search?q=nach&lang=de%2Cit&limit=24");
  expect(searchPath("ü")).toBe("/api/v1/search?q=%C3%BC&limit=24");
});

test("people and titles from one answer: at most a row of people, none without a match, never 'nothing found' with people", () => {
  const person = (i: number, titles = 2) => ({ id: `pe_${i}`, name: `Person ${i}`, photo: null, titles });
  const answer = (people: S["PersonSummary"][], items: unknown[] = [], other = 0) =>
    ({ items, people, otherLanguages: { count: other, langs: [] } }) as unknown as S["SearchResult"];
  const many = searchView(
    answer(
      Array.from({ length: 10 }, (_, i) => person(i)),
      [{ id: "ti_1" }],
    ),
  );
  expect(many.people.map((p) => p.id)).toEqual(["pe_0", "pe_1", "pe_2", "pe_3", "pe_4", "pe_5"]);
  expect(many.people.length).toBe(PEOPLE);
  expect(many.none).toBe(false);
  // People but no titles: the people row alone, not "nothing found".
  expect(searchView(answer([person(1)]))).toMatchObject({ people: [{ id: "pe_1" }], titles: [], none: false });
  // Nobody and nothing: "nothing found"; titles only in other languages: the button, not "nothing found".
  expect(searchView(answer([])).none).toBe(true);
  expect(searchView(answer([], [], 3)).none).toBe(false);
  // Only people with a title the profile can see.
  expect(searchView(answer([person(1, 0), person(2)])).people.map((p) => p.id)).toEqual(["pe_2"]);
});
