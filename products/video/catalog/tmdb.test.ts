import { expect, test } from "bun:test";
import { showCast, type TmdbShow } from "./tmdb.ts";

test("VAPP-13: a show's cast is the whole series', each with the role of most episodes; the crew stays", () => {
  const person = (id: number, name: string) => ({ id, name, profile_path: null });
  const show = {
    credits: {
      cast: [{ ...person(2, "Jodie Foster"), character: "Liz Danvers", order: 0 }],
      crew: [{ ...person(9, "Nic Pizzolatto"), job: "Writer" }],
    },
    aggregate_credits: {
      cast: [
        {
          ...person(1, "Matthew McConaughey"),
          order: 0,
          roles: [
            { character: "Rust (cameo)", episode_count: 1 },
            { character: "Rust Cohle", episode_count: 8 },
          ],
        },
        { ...person(2, "Jodie Foster"), order: 1, roles: [{ character: "Liz Danvers", episode_count: 6 }] },
      ],
    },
  } as unknown as TmdbShow;
  const x = showCast(show);
  expect(x.credits?.cast.map((c) => [c.name, c.character, c.order])).toEqual([
    ["Matthew McConaughey", "Rust Cohle", 0],
    ["Jodie Foster", "Liz Danvers", 1],
  ]);
  expect(x.credits?.crew).toEqual(show.credits?.crew ?? []);
  // No aggregate (an old answer): as it was.
  expect(showCast({ ...show, aggregate_credits: undefined })).toEqual({ ...show, aggregate_credits: undefined });
});
