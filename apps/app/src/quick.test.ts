import { expect, test } from "bun:test";
import {
  addRecent,
  bindPageKeys,
  fold,
  JUMPS,
  keyAction,
  moveSel,
  type PageKeys,
  parseRecent,
  quickSections,
  runPageKey,
} from "./quick.ts";

const k = (key: string, mod: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...mod,
});

test("Cmd/Ctrl + K opens the palette, even in a field or over a menu", () => {
  expect(keyAction(k("k", { metaKey: true }), true, true, false)).toEqual({ quick: true });
  expect(keyAction(k("K", { ctrlKey: true }), false, false, false)).toEqual({ quick: true });
  expect(keyAction(k("k", { ctrlKey: true, altKey: true }), false, false, false)).toBeNull();
});

test("single keys: / ? g m p Esc, only outside fields and overlays and without modifiers", () => {
  expect(keyAction(k("/"), false, false, false)).toEqual({ quick: true });
  expect(keyAction(k("?"), false, false, false)).toEqual({ sheet: true });
  expect(keyAction(k("g"), false, false, false)).toEqual({ wait: true });
  expect(keyAction(k("m"), false, false, false)).toEqual({ page: "m" });
  expect(keyAction(k("p"), false, false, false)).toEqual({ page: "p" });
  expect(keyAction(k("Escape"), false, false, false)).toEqual({ back: true });
  expect(keyAction(k("x"), false, false, false)).toBeNull();
  // Typing a slash into a field, Esc closing a menu, Ctrl+P printing: none of ours.
  expect(keyAction(k("/"), true, false, false)).toBeNull();
  expect(keyAction(k("Escape"), false, true, false)).toBeNull();
  expect(keyAction(k("p", { ctrlKey: true }), false, false, false)).toBeNull();
});

test("g then a key jumps; an unknown second key does nothing", () => {
  expect(keyAction(k("h"), false, false, true)).toEqual({ go: "/" });
  expect(keyAction(k("f"), false, false, true)).toEqual({ go: "/browse/movie" });
  expect(keyAction(k("s"), false, false, true)).toEqual({ go: "/browse/series" });
  expect(keyAction(k("l"), false, false, true)).toEqual({ go: "/lists" });
  expect(keyAction(k("w"), false, false, true)).toEqual({ go: "/requests" });
  expect(keyAction(k("p"), false, false, true)).toBeNull();
  expect(new Set(JUMPS.map((j) => j.key)).size).toBe(JUMPS.length);
});

test("recent searches: newest first, repeats move up, at most five, junk is no list", () => {
  expect(addRecent(["ghibli", "Nachtzug"], "nachtzug")).toEqual(["nachtzug", "ghibli"]);
  expect(addRecent(["a", "b", "c", "d", "e"], "f")).toEqual(["f", "a", "b", "c", "d"]);
  expect(addRecent(["a"], "  ")).toEqual(["a"]);
  expect(parseRecent('["a",1,"b"]')).toEqual(["a", "b"]);
  expect(parseRecent("{")).toEqual([]);
  expect(parseRecent('{"a":1}')).toEqual([]);
  expect(parseRecent(null)).toEqual([]);
});

test("palette sections: recent and jumps without a query; titles, people and matching jumps with one", () => {
  const t = (key: string) => ({ navHome: "Start", navMovies: "Filme", navShows: "Serien" })[key] ?? key;
  const row = (id: string) => ({ id, label: id, caption: "", href: `/${id}` });
  const found = { recent: [row("r")], titles: [row("ti")], people: [row("pe")] };
  const empty = quickSections("", found, t as never);
  expect(empty.map((s) => s.title)).toEqual(["quickRecent", "quickJump"]);
  expect(empty[1]?.rows.map((r) => r.keys?.join(" "))).toEqual(["g f", "g s", "g l", "g w"]);
  const typed = quickSections("film", found, t as never);
  expect(typed.map((s) => s.title)).toEqual(["quickTitles", "quickPeople", "quickJump"]);
  expect(typed[2]?.rows.map((r) => r.href)).toEqual(["/browse/movie", "/search?q=film"]);
  // Nothing found: no empty sections, only the way to the search page.
  const none = quickSections("a&b", { recent: [], titles: [], people: [] }, t as never);
  expect(none.flatMap((s) => s.rows.map((r) => r.href))).toEqual(["/search?q=a%26b"]);
  expect(fold("Penélope")).toBe("penelope");
});

test("arrow keys wrap around the rows", () => {
  expect(moveSel(0, 1, 3)).toBe(1);
  expect(moveSel(2, 1, 3)).toBe(0);
  expect(moveSel(0, -1, 3)).toBe(2);
  expect(moveSel(0, 1, 0)).toBe(-1);
});

test("a page key bound before its handler exists works once the handler arrives (cold load)", () => {
  let keys: PageKeys = {};
  const unbind = bindPageKeys(() => keys);
  expect(runPageKey("p")).toBe(false);
  let played = 0;
  keys = { p: () => played++ };
  expect(runPageKey("p")).toBe(true);
  expect(played).toBe(1);
  expect(runPageKey("m")).toBe(false);
  unbind();
  expect(runPageKey("p")).toBe(false);
});

test("an older screen's unbind leaves the newer binding alone", () => {
  let played = 0;
  const unbindOld = bindPageKeys(() => ({ p: () => {} }));
  const unbindNew = bindPageKeys(() => ({ p: () => played++ }));
  unbindOld();
  expect(runPageKey("p")).toBe(true);
  expect(played).toBe(1);
  unbindNew();
});
