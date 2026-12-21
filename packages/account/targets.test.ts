import { expect, test } from "bun:test";
import { defaultLibraries, formOf, kindLibraries, targetInput } from "./targets.ts";

const filme = { id: "lb_1", name: "Filme", language: "de", paths: ["/media/movies-de"] };
const film = { id: "lb_3", name: "Film", language: "it", paths: ["/media/movies-it"] };
const libs = [
  filme,
  { id: "lb_2", name: "Serien", language: "de", paths: ["/media/tv-de"] },
  film,
  { id: "lb_4", name: "Misc", language: null, paths: ["/media/misc"] },
];

test("a target's libraries: its kind's (and unnamed ones), its language's by default", () => {
  expect(kindLibraries(libs, "movie").map((l) => l.id)).toEqual(["lb_1", "lb_3", "lb_4"]);
  expect(kindLibraries(libs, "series").map((l) => l.id)).toEqual(["lb_2", "lb_4"]);
  expect(kindLibraries(libs, "album")).toHaveLength(4);
  expect(defaultLibraries(kindLibraries(libs, "movie"), "de")).toEqual(["lb_1"]);
  expect(defaultLibraries(libs, null)).toEqual([]);
});

test("form → create body: trimmed, off until the token is set, an empty webhook address is the public one", () => {
  const f = {
    ...formOf("movie"),
    name: " Filme DE ",
    url: " http://requests-arr:8780 ",
    language: "de",
    enabled: true,
  };
  expect(targetInput(f)).toEqual({
    name: "Filme DE",
    kind: "movie",
    language: "de",
    url: "http://requests-arr:8780",
    enabled: false,
    libraries: [],
    hookBase: null,
  });
});
