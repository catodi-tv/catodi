import { expect, test } from "bun:test";
import { translator } from "@catodi/i18n";
import { bothKinds, creditMeta, departmentLine, factsLine, lifeLine, ofKind, type Person, roleLine } from "./person.ts";

const t = translator("de");

const card = (id: string, kind: "movie" | "series") => ({
  id,
  kind,
  name: id,
  year: 2019,
  poster: null,
  langs: [],
  moreLangs: 0,
  availability: "available" as const,
  imdbRating: null,
});
const person = (over: Partial<Person> = {}): Person => ({
  id: "pe_1",
  name: "Alba Ferri",
  photo: null,
  department: "acting",
  birthday: "1988-03-02",
  deathday: null,
  birthplace: "Turin",
  bio: null,
  bioLanguage: null,
  tmdb: 1,
  credits: 23,
  inLibrary: [
    { character: "Giulia", jobs: [], episodes: null, title: card("ti_a", "movie") },
    { character: null, jobs: ["director"], episodes: null, title: card("ti_b", "movie") },
    { character: "Elsa", jobs: [], episodes: 8, title: card("ti_c", "series") },
    { character: "Vera", jobs: [], episodes: null, title: card("ti_d", "movie") },
  ],
  notInLibrary: [],
  ...over,
});

test("overline, life line and facts as on DeskPerson", () => {
  expect(departmentLine(person(), t)).toBe("Schauspiel");
  expect(departmentLine(person({ department: "other" }), t)).toBeNull();
  expect(departmentLine(person({ department: null }), t)).toBeNull();
  expect(lifeLine(person(), t)).toBe("Geboren 1988 in Turin");
  expect(lifeLine(person({ birthplace: null }), t)).toBe("Geboren 1988");
  expect(lifeLine(person({ deathday: "2016-01-01" }), t)).toBe("1988–2016");
  expect(lifeLine(person({ birthday: null }), t)).toBeNull();
  expect(factsLine(person(), t)).toBe("Geboren 1988 in Turin · 23 Filme und Serien, 4 davon in deiner Mediathek");
  // TMDB not fetched (credits 0) and everything in the library: no count to tell.
  expect(factsLine(person({ credits: 0, birthday: null }), t)).toBe("");
});

test("role and meta lines: character, else the jobs; films with the year, series with episodes", () => {
  expect(roleLine({ character: "Giulia", jobs: ["director"] }, t)).toBe("als Giulia");
  expect(roleLine({ character: null, jobs: ["director", "writer"] }, t)).toBe("Regie · Drehbuch");
  expect(roleLine({ character: null, jobs: [] }, t)).toBeNull();
  expect(roleLine({ character: "Self - Guest", jobs: [] }, t)).toBe("als sich selbst");
  expect(roleLine({ character: "Selfridge", jobs: [] }, t)).toBe("als Selfridge");
  expect(creditMeta({ kind: "series", year: 2020, episodes: 1 }, t)).toBe("Serie · 1 Folge");
  expect(creditMeta({ kind: "movie", year: 2019, episodes: null }, t)).toBe("2019 · Film");
  expect(creditMeta({ kind: "movie", year: null, episodes: null }, t)).toBe("Film");
  expect(creditMeta({ kind: "series", year: 2020, episodes: 2 }, t)).toBe("Serie · 2 Folgen");
  expect(creditMeta({ kind: "series", year: 2014, episodes: null }, t)).toBe("Serie · 2014");
});

test("kind chips only with both kinds; the filter keeps the order", () => {
  const p = person();
  expect(bothKinds(p.inLibrary)).toBe(true);
  expect(bothKinds(p.inLibrary.filter((c) => c.title.kind === "movie"))).toBe(false);
  expect(ofKind(p.inLibrary, "movie").map((c) => c.title.id)).toEqual(["ti_a", "ti_b", "ti_d"]);
  expect(ofKind(p.inLibrary, "series").map((c) => c.title.id)).toEqual(["ti_c"]);
  expect(ofKind(p.inLibrary, "all")).toHaveLength(4);
});
