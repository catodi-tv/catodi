import { expect, test } from "bun:test";
import type { View } from "./library.tsx";
import { LONG_OK_MS, okPress, playViews } from "./options.ts";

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
