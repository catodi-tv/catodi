import { expect, test } from "bun:test";
import { translator } from "@catodi/i18n";
import type { S } from "./api.ts";
import { lifeLine, personOver, roleLine } from "./person.ts";

const de = translator("de");
const p = (o: Partial<S["PersonPage"]>) =>
  ({ department: "acting", birthday: "1988-03-02", deathday: null, birthplace: "Turin", ...o }) as S["PersonPage"];

test("the overline is what they are known for; the life line is born or lived", () => {
  expect(personOver(p({}), de)).toBe("Schauspiel");
  expect(personOver(p({ department: "other" }), de)).toBe("");
  expect(lifeLine(p({}), de)).toBe("Geboren 1988 in Turin");
  expect(lifeLine(p({ birthplace: null }), de)).toBe("Geboren 1988");
  expect(lifeLine(p({ deathday: "2016-05-01" }), de)).toBe("1988–2016");
  expect(lifeLine(p({ birthday: null }), de)).toBe("");
});

test("a credit's line: the year for films, then the role or the jobs", () => {
  const c = { kind: "movie" as const, year: 2019, character: "Giulia", jobs: [] };
  expect(roleLine(c, de)).toBe("2019 · als Giulia");
  expect(roleLine({ ...c, character: null, jobs: ["director", "writer"] }, de)).toBe("2019 · Regie · Drehbuch");
  expect(roleLine({ ...c, kind: "series", character: "Elsa" }, de)).toBe("als Elsa");
  expect(roleLine({ ...c, year: null, character: null }, de)).toBe("");
});
