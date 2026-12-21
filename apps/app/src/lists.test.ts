import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { strings } from "@catodi/i18n";
import { entryPoster, guestFacts, listCaption, stripPosters, tileLists } from "./lists.ts";

const img = (url: string) => ({ url, w: 2, h: 3 });
const entry = (p: Partial<Parameters<typeof entryPoster>[0]>) => ({ card: null, item: null, wanted: null, ...p });

test("an entry shows its title's poster, else the episode's show, else the wanted subject's", () => {
  expect(entryPoster(entry({ card: { poster: img("/a") } }))).toBe("/a");
  expect(entryPoster(entry({ item: { poster: img("/b") } }))).toBe("/b");
  expect(entryPoster(entry({ wanted: { posterUrl: "https://tmdb/c" } }))).toBe("https://tmdb/c");
  expect(entryPoster(entry({ card: { poster: null }, wanted: { posterUrl: null } }))).toBeNull();
});

test("a playlist tile takes up to three distinct posters and skips entries without one", () => {
  const es = [
    entry({ card: { poster: null } }),
    entry({ card: { poster: img("/1") } }),
    entry({ item: { poster: img("/1") } }),
    entry({ item: { poster: img("/2") } }),
    entry({ wanted: { posterUrl: "/3" } }),
    entry({ card: { poster: img("/4") } }),
  ];
  expect(stripPosters(es)).toEqual(["/1", "/2", "/3"]);
  expect(stripPosters([])).toEqual([]);
});

test("the caption names the kind and the count; an empty playlist only its kind", () => {
  expect(listCaption({ kind: "playlist", entries: 6 }, "Playlist", "6 titles")).toBe("Playlist · 6 titles");
  expect(listCaption({ kind: "playlist", entries: 0 }, "Playlist", "0 titles")).toBe("Playlist");
  expect(listCaption({ kind: "smart", entries: 0 }, "Smart list", "0 titles")).toBe("Smart list · 0 titles");
});

test("the tiles leave My list out (it has its own row)", () => {
  const l = (id: string, kind: "watchlist" | "playlist" | "smart") => ({
    id,
    kind,
    name: id,
    entries: 0,
    filter: null,
    updatedAt: "",
  });
  expect(tileLists([l("w", "watchlist"), l("p", "playlist"), l("s", "smart")]).map((x) => x.id)).toEqual(["p", "s"]);
});

test("the guest facts show only what the share knows", () => {
  const name = (c: string) => (c === "de" ? "Deutsch" : c);
  const clock = (ms: number) => `${ms / 60000} min`;
  expect(guestFacts({ year: 2019, lang: "de", durationMs: 6_720_000 }, name, clock)).toBe("2019 · Deutsch · 112 min");
  expect(guestFacts({ year: null, lang: null, durationMs: null }, name, clock)).toBe("");
});

// German strings are long: the W6.6 screens wrap names and captions, never cut them (no numberOfLines, no ellipsis).
test("the lists, sharing and downloads screens never truncate text", () => {
  const app = join(import.meta.dir, "..");
  const files = [
    "app/lists/index.tsx",
    "app/lists/[ls].tsx",
    "app/collections/index.tsx",
    "app/collections/[co].tsx",
    "app/g/[token].tsx",
    "app/downloads/index.tsx",
    "app/settings/shares.tsx",
    "src/listparts.tsx",
    "src/share.tsx",
  ];
  for (const f of files) expect(readFileSync(join(app, f), "utf8")).not.toMatch(/numberOfLines|ellipsizeMode/);
});

test("every new W6.6 string exists in all five languages and German is the board's", () => {
  for (const k of [
    "listsToWatch",
    "listsMixed",
    "listsNoPlaylists",
    "listsSeeAll",
    "collectionsHousehold",
    "sheetClose",
  ])
    for (const l of ["en", "de", "it", "fr", "es"] as const) expect(strings[l][k as "listsMixed"]).toBeTruthy();
  expect(strings.de.listsMixed).toBe("Playlists und intelligente Listen");
  expect(strings.de.listsToWatch.replace("{{n}}", "7")).toBe("7 Titel zum Schauen");
});
