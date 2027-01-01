import { expect, test } from "bun:test";
import { batcher, LIVE_TYPES, staleFor } from "./live.ts";

test("staleFor: requests refresh their lists, arrivals and scans the screens, the rest nothing", () => {
  expect(staleFor("request.approved")).toEqual(["requests"]);
  expect(staleFor("request.available")).toEqual(["requests", "screen"]);
  expect(staleFor("request-target.changed")).toEqual(["requests", "screen"]);
  expect(staleFor("title.added")).toEqual(["screen"]);
  expect(staleFor("library.changed")).toEqual(["screen"]);
  expect(staleFor("play-state.updated")).toEqual(["screen", "season", "next-up", "history"]);
  expect(staleFor("playback.started")).toEqual([]);
  expect(staleFor("reset")).toEqual(["*"]);
  for (const type of LIVE_TYPES) expect(staleFor(type).length).toBeGreaterThan(0);
});

test("batcher: a burst of events flushes once per window, each family once", async () => {
  const flushed: string[][] = [];
  const b = batcher((f) => flushed.push(f.sort()), 10);
  for (let i = 0; i < 100; i++) b.add(staleFor("title.added"));
  b.add(staleFor("request.sent"));
  b.add([]);
  expect(flushed).toEqual([]);
  await new Promise((r) => setTimeout(r, 30));
  expect(flushed).toEqual([["requests", "screen"]]);
  b.add(["screen"]);
  b.stop();
  await new Promise((r) => setTimeout(r, 30));
  expect(flushed.length).toBe(1);
});
