import { expect, test } from "bun:test";
import type { SearchResult } from "./api.ts";
import { finds, topResult } from "./search.ts";

const res = (o: Partial<Record<"artists" | "albums" | "tracks", object[]>>) =>
  ({ artists: [], albums: [], tracks: [], ...o }) as unknown as SearchResult;

test("an exact name beats the ranking; else the first artist, album, song", () => {
  const r = res({ artists: [{ name: "Halden" }], albums: [{ title: "Vey" }], tracks: [{ title: "Vey" }] });
  expect(topResult(r, "vey")?.kind).toBe("album");
  expect(topResult(r, "hal")?.kind).toBe("artist");
  expect(topResult(res({ tracks: [{ title: "x" }] }), "y")?.kind).toBe("track");
  expect(topResult(res({}), "y")).toBeNull();
});

test("a name that starts with the text beats one that only holds it", () => {
  const r = res({
    artists: [{ name: "Luigi Albertelli & Zelda" }],
    albums: [{ title: "Zelda: Ocarina of Time" }],
  });
  expect(topResult(r, "zelda")).toMatchObject({ kind: "album" });
});

test("playlists and podcasts are found by the start of any word, accents and case aside", () => {
  expect(finds("road", ["Long Road Trip"])).toBe(true);
  expect(finds("trip lo", ["Long Road Trip"])).toBe(true);
  expect(finds("cafe", ["Café Sessions"])).toBe(true);
  expect(finds("oad", ["Long Road Trip"])).toBe(false);
  // A podcast is found by its maker too.
  expect(finds("ada tide", ["Tide Talk", "Ada Vale"])).toBe(true);
  expect(finds("tide", [null, undefined])).toBe(false);
  expect(finds(" ! ", ["Anything"])).toBe(false);
});
