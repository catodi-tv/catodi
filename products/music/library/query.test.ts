import { expect, test } from "bun:test";
import { closestFirst, editDistance, letterStarts, oneCopyEach, queueIds } from "./query.ts";

const row = (
  id: string,
  title: string,
  trackNumber: number | null,
  q: Partial<Parameters<typeof oneCopyEach>[0][0]> = {},
) => ({
  id,
  title,
  discNumber: 1,
  trackNumber,
  lossless: true,
  bitDepth: 16,
  sampleRate: 44100,
  bitrateKbps: 900,
  ...q,
});

test("two copies of a song on one album are one song: the best copy, in album order (MUS-15)", () => {
  const rows = [
    row("a16", "Diamond Heart", 1),
    row("a24", "Diamond Heart", 1, { bitDepth: 24, sampleRate: 88200 }),
    row("b16", "A-YO", 2),
    row("bmp3", "a-yo", 2, { lossless: false, bitDepth: null, bitrateKbps: 320 }),
    row("c1", "Joanne", 3),
    row("c2", "Joanne", 3),
    row("d", "Joanne", 4),
    row("e", "Joanne", 3, { discNumber: 2 }),
  ];
  expect(oneCopyEach(rows).map((r) => r.id)).toEqual(["a24", "b16", "c1", "d", "e"]);
});

test("a queue takes the whole list; of a longer one what is around the song, or a random pick from everywhere", () => {
  const all = Array.from({ length: 1000 }, (_, i) => `t${i}`);
  expect(queueIds(all, { at: 700 }, 1000)).toEqual({ ids: all, at: 700 });
  // From the song on, with some before it for Back; near the end the queue is still full.
  const mid = queueIds(all, { at: 400 }, 300);
  expect([mid.ids.length, mid.ids[0], mid.ids[mid.at]]).toEqual([300, "t300", "t400"]);
  const end = queueIds(all, { at: 990 }, 300);
  expect([end.ids.length, end.ids[end.at], end.ids.at(-1)]).toEqual([300, "t990", "t999"]);
  expect(queueIds([], { at: 3 }, 300)).toEqual({ ids: [], at: 0 });
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const pick = queueIds(all, { at: 0, shuffle: true }, 300, random);
  expect([pick.ids.length, new Set(pick.ids).size]).toEqual([300, 300]);
  // As many from the last third as from the first, give or take.
  const last = pick.ids.filter((id) => Number(id.slice(1)) >= 667).length;
  expect(last).toBeGreaterThan(70);
  expect(last).toBeLessThan(130);
});

test("where each letter starts: signs and digits, a to z, other scripts, and no name last", () => {
  const at = letterStarts([
    { c: null, n: 2 },
    { c: "b", n: 4 },
    { c: "か", n: 3 },
    { c: "1", n: 5 },
    { c: "a", n: 10 },
    { c: "(", n: 1 },
  ]);
  expect(at).toEqual({ total: 25, letters: { "#": 0, A: 6, B: 16 } });
  // Only other scripts: their start is the "#".
  expect(
    letterStarts([
      { c: "か", n: 3 },
      { c: "z", n: 1 },
    ]).letters,
  ).toEqual({ Z: 0, "#": 1 });
});

test("a typo puts the name it misspells first: one swap beats look-alikes (MUS-4)", () => {
  const rows = ["bj beatz", "sweater beats", "pd beats", "the beatles", "beat happening"].map((search) => ({ search }));
  expect(closestFirst("beatels", rows).map((r) => r.search)[0]).toBe("the beatles");
  expect(closestFirst("michael jakson", [{ search: "michael bolton" }, { search: "michael jackson" }])[0]?.search).toBe(
    "michael jackson",
  );
  expect(editDistance("beatels", "beatles")).toBe(1);
  expect(editDistance("", "abc")).toBe(3);
});
