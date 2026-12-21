import { expect, test } from "bun:test";
import { agrees, folderTitle } from "./library.ts";

test("the folder names the title and year, tvdb tags dropped", () => {
  expect(folderTitle("nas/movies/en/Groundhog Day (1993)/x.mkv")).toEqual({ name: "Groundhog Day", year: 1993 });
  expect(folderTitle("nas/tv/it/Pingu (1989) [tvdbid-75669]/Season 6/x.avi")).toEqual({ name: "Pingu", year: 1989 });
  expect(folderTitle("one18T/tv/en/Andor/Season 1/x.mkv")).toEqual({ name: "Andor", year: null });
});

test("a match agrees with its folder by folded words and a year within one", () => {
  expect(agrees({ name: "Ice Age The Meltdown", year: 2006 }, "Ice Age: The Meltdown", 2006)).toBe(true);
  expect(agrees({ name: "Haikyu!!", year: 2014 }, "Haikyu!!", 2014)).toBe(true);
  expect(agrees({ name: "Star Wars", year: 1977 }, "Star Wars", 1978)).toBe(true);
  expect(agrees({ name: "Star Wars", year: 1977 }, "Star Wars", 2015)).toBe(false);
  expect(agrees({ name: "Two Is a Family", year: 2016 }, "Minions", 2016)).toBe(false);
  expect(agrees({ name: "Pingu", year: 1989 }, "Pingu", 1986, true)).toBe(true);
  expect(agrees({ name: "Pingu", year: 1989 }, "Pingu", 1986)).toBe(false);
  expect(agrees({ name: "Gotti", year: 1996 }, null, null)).toBe(false);
});
