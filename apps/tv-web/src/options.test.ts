import { expect, test } from "bun:test";
import type { View } from "./library.tsx";
import { heldOn, LONG_OK_MS, marks, okPress, playViews } from "./options.ts";

/** A fake timer: `run()` fires what is pending, as if LONG_OK_MS passed. */
function clock() {
  let pending: (() => void) | null = null;
  let asked = 0;
  return {
    wait: (fn: () => void, ms: number) => {
      asked = ms;
      pending = fn;
      return () => {
        pending = null;
      };
    },
    run: () => pending && pending(),
    asked: () => asked,
  };
}

test("a tapped OK clicks, a held OK opens the options once and its keyup does nothing", () => {
  const log: string[] = [];
  const c = clock();
  okPress(
    () => log.push("tap"),
    () => log.push("hold"),
    c.wait,
  ).up();
  expect(log).toEqual(["tap"]);
  expect(c.asked()).toBe(LONG_OK_MS);
  const held = okPress(
    () => log.push("tap"),
    () => log.push("hold"),
    c.wait,
  );
  c.run();
  held.up();
  c.run(); // cancelled: nothing more
  expect(log).toEqual(["tap", "hold"]);
});

test("playViews: the title page (an episode's season) under the player; on that title page the player alone", () => {
  const home: View = { at: "home" };
  expect(playViews(home, "it_e", "ti_s", 2)).toEqual([
    { at: "title", ti: "ti_s", season: 2 },
    { at: "player", it: "it_e" },
  ]);
  expect(playViews(home, "it_m", "ti_m", null)).toEqual([
    { at: "title", ti: "ti_m" },
    { at: "player", it: "it_m" },
  ]);
  expect(playViews({ at: "title", ti: "ti_s", season: 1 }, "it_e", "ti_s", 2)).toEqual([{ at: "player", it: "it_e" }]);
  // A related title's options on another title page: that one goes under.
  expect(playViews({ at: "title", ti: "ti_x" }, "it_m", "ti_m")).toEqual([
    { at: "title", ti: "ti_m" },
    { at: "player", it: "it_m" },
  ]);
});

/** What is held, read as the key handler does, from the element's attributes. */
const held = (attrs: Record<string, string>) => heldOn((name) => attrs[name] || null);

test("what OK is held on: a card, a continue card, an episode with its language, the title page's button", () => {
  expect(held({ "data-key": "browse/ti_1", "data-ti": "ti_1" })).toMatchObject({ on: "card", ti: "ti_1", it: null });
  expect(held({ "data-key": "up/it_1", "data-ti": "ti_1", "data-it": "it_1" })).toMatchObject({ on: "up", it: "it_1" });
  expect(
    held({ "data-key": "episode/it_3", "data-ti": "ti_1", "data-it": "it_3", "data-season": "2", "data-lang": "it" }),
  ).toEqual({ on: "episode", ti: "ti_1", it: "it_3", season: 2, lang: "it" });
  expect(held({ "data-key": "play", "data-ti": "ti_1", "data-it": "it_1" })).toMatchObject({ on: "page", it: "it_1" });
});

test("marks: an episode watched or not and the season up to it, a film on its page, a continue card's own item", () => {
  const episode = held({ "data-key": "episode/it_3", "data-ti": "ti_1", "data-it": "it_3", "data-season": "2" });
  const third = { kind: "episode", number: 3, available: true };
  expect(marks(episode, false, third)).toEqual([
    { label: "markWatched", path: "/api/v1/me/play-states/it_3/watched", body: { watched: true } },
    {
      label: "markSeasonUpTo",
      path: "/api/v1/me/titles/ti_1/watched",
      body: { watched: true, season: 2, upTo: 3 },
    },
  ]);
  expect(marks(episode, true, third)).toEqual([
    { label: "markUnwatched", path: "/api/v1/me/play-states/it_3/watched", body: { watched: false } },
  ]);
  expect(marks(episode, false, { ...third, number: 1 }).length).toBe(1); // nothing before the first
  expect(marks(episode, false, { ...third, available: false })).toEqual([]); // missing from disk
  const page = held({ "data-key": "play", "data-ti": "ti_1", "data-it": "it_1" });
  expect(marks(page, false, { kind: "movie" })).toEqual([
    { label: "markWatched", path: "/api/v1/me/titles/ti_1/watched", body: { watched: true } },
  ]);
  expect(marks(page, false, { kind: "series" })).toEqual([]); // never a whole series at once
  const up = held({ "data-key": "up/it_3", "data-ti": "ti_1", "data-it": "it_3" });
  expect(marks(up, false, { kind: "series" })).toEqual([
    { label: "markWatched", path: "/api/v1/me/play-states/it_3/watched", body: { watched: true } },
  ]);
});
