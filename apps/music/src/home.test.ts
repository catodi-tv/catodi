import { expect, test } from "bun:test";
import { ApiError } from "@catodi/account";
import { translator } from "@catodi/i18n";
import {
  greeting,
  homeRows,
  homeState,
  layoutFor,
  lengthText,
  loadColumn,
  madeMix,
  mixFace,
  queueColumn,
  recentOnce,
  releaseDate,
  retryWhileDown,
  saveColumn,
  wrappedSeason,
} from "./home.ts";

const al = (id: string) => ({ id });

test("Weiterhören: the listens' albums, newest first, each once, at most the limit", () => {
  expect(recentOnce([al("a"), al("b"), null, al("a"), al("c")], 2).map((a) => a.id)).toEqual(["a", "b"]);
  const many = Array.from({ length: 30 }, (_, i) => al(`a${i % 25}`));
  expect(recentOnce(many, 20).map((a) => a.id)).toEqual(Array.from({ length: 20 }, (_, i) => `a${i}`));
  expect(recentOnce([], 20)).toEqual([]);
});

test("each album once on Home, without hiding the newest", () => {
  const { recent, favourites, fresh } = homeRows(
    [al("n2"), al("x")],
    [al("n3"), al("x")],
    [al("n1"), al("n2"), al("n3"), al("n4"), al("n5")],
    2,
  );
  expect(recent.map((a) => a.id)).toEqual(["n2", "x"]);
  // "Deine Alben" is the person's own shelf: it stays whole.
  expect(favourites.map((a) => a.id)).toEqual(["n3", "x"]);
  expect(fresh.map((a) => a.id)).toEqual(["n1", "n4"]);
  expect(homeRows([], [], [al("n1"), al("n2")], 2, ["n1", undefined]).fresh.map((a) => a.id)).toEqual(["n2"]);
});

test("a release's date as exactly as it is known; a ListenBrainz playlist by its own name", () => {
  expect(["2027", "2027-02", "2026-11-20"].map((d) => releaseDate(d, "de"))).toEqual([
    "2027",
    "Februar 2027",
    "20. Nov. 2026",
  ]);
  const name = (title: string) => madeMix({ id: "x", title, tracks: [] }).titleParts.name;
  expect(name("Weekly Jams for ada, week of 2026-11-16 Mon")).toBe("Weekly Jams");
  expect(name("Top Discoveries of 2026 for ada")).toBe("Top Discoveries of 2026");
  expect(name("Songs for a long drive, part 2")).toBe("Songs for a long drive, part 2");
});

test("empty shelves stay empty (Home hides them)", () => {
  expect(homeRows([], [], [], 20)).toEqual({ recent: [], favourites: [], fresh: [] });
});

test("greeting by the hour; layouts by width", () => {
  expect(greeting(7)).toBe("musicMorning");
  expect(greeting(13)).toBe("musicAfternoon");
  expect(greeting(21)).toBe("musicEvening");
  expect(greeting(2)).toBe("musicEvening");
  expect([390, 800, 1100, 1300].map(layoutFor)).toEqual(["phone", "rail", "railTop", "side"]);
  expect(queueColumn(1440)).toBe(true);
  expect(queueColumn(1439)).toBe(false);
});

test("how long a list is: minutes, from an hour on hours and minutes; the biggest day's sentence ends once", () => {
  const de = translator("de");
  expect(lengthText([60_000, 30_000], "de")).toBe("2 Min.");
  expect(lengthText([59 * 60_000, 59_000], "en")).toBe("1 h 0 min");
  expect(lengthText([5_459 * 60_000], "en")).toBe("90 h 59 min");
  expect(de("musicTopDay", { date: "3. Mai", time: lengthText([200 * 60_000], "de") })).toEndWith("3 Std. 20 Min.");
});

test("mix faces from the title parts", () => {
  const t = translator("de");
  expect(mixFace({ kind: "daily", titleParts: { n: 2, artists: ["Ada", "Bram", "Cleo"] } }, t)).toEqual({
    kicker: "Mix 2",
    title: "Täglich für dich",
    meta: "Ada, Bram und mehr",
    ground: "teal",
  });
  expect(mixFace({ kind: "genre", titleParts: { genre: "Jazz" } }, t).title).toBe("Jazz");
  expect(mixFace({ kind: "rediscover", titleParts: {} }, t).meta).toBe("");
});

test("the Wrapped card: December and January only, for the year that is listed", () => {
  expect(wrappedSeason(new Date(2026, 11, 1), [2026, 2025])).toBe(2026);
  expect(wrappedSeason(new Date(2027, 0, 31, 23), [2026])).toBe(2026);
  expect(wrappedSeason(new Date(2027, 1, 1), [2026])).toBeNull();
  expect(wrappedSeason(new Date(2026, 10, 30), [2025])).toBeNull();
  expect(wrappedSeason(new Date(2026, 11, 5), [2025])).toBeNull(); // this year's is not ready yet
});

test("Home offline shows the server-down state, not 'No music yet', and retries until the server answers (MUSIC-36)", () => {
  expect(homeState(true, false, false)).toBe("loading");
  expect(homeState(false, true, false)).toBe("down");
  expect(homeState(false, false, false)).toBe("empty");
  expect(homeState(false, true, true)).toBe("rows");
  expect(retryWhileDown({ state: { error: new ApiError("network", 0) } })).toBe(15_000);
  expect(retryWhileDown({ state: { error: new ApiError("timeout", 0) } })).toBe(15_000);
  expect(retryWhileDown({ state: { error: new ApiError("http", 502) } })).toBe(15_000);
  expect(retryWhileDown({ state: { error: new ApiError("server.no-such-id", 404) } })).toBe(false);
  expect(retryWhileDown({ state: { error: null } })).toBe(false);
});

test("the queue column is open until someone closes it, and that is remembered", () => {
  const kept = new Map<string, string>();
  const store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  expect(loadColumn(store)).toBe(true);
  saveColumn(false, store);
  expect(loadColumn(store)).toBe(false);
  saveColumn(true, store);
  expect(loadColumn(store)).toBe(true);
  expect(loadColumn(null)).toBe(true);
});
