import { expect, test } from "bun:test";
import { creditGroups, type TrackCredit, trackArtists } from "./credits.ts";

const c = (name: string, role: TrackCredit["role"], detail: string | null = null): TrackCredit => ({
  artistId: `ar_${name}` as TrackCredit["artistId"],
  name,
  role,
  detail,
});

test("credits group by role in a fixed order, a person once per role and instrument", () => {
  const g = creditGroups([
    c("Vey", "composer"),
    c("Okonjo", "performer", "cello"),
    c("Okonjo", "performer", "cello"),
    c("Okonjo", "performer", "voice"),
    c("Vey", "producer"),
  ]);
  expect(g.map((x) => x.role)).toEqual(["performer", "composer", "producer"]);
  expect(g[0]?.people.map((p) => p.detail)).toEqual(["cello", "voice"]);
  expect(creditGroups([])).toEqual([]);
});

test("SONOS-1: a track is by its main and featured artists, each once; the other credits are not named", () => {
  const artists = [
    { name: "Supertramp", role: "main" },
    { name: "Rick Davies", role: "composer" },
    { name: "Supertramp", role: "main" },
    { name: "Ken Scott", role: "producer" },
    { name: "Guest", role: "featured" },
  ];
  expect(trackArtists({ artists })).toBe("Supertramp, Guest");
});
