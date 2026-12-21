import { expect, test } from "bun:test";
import { closestFirst, editDistance, oneCopyEach } from "./query.ts";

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

test("a typo puts the name it misspells first: one swap beats look-alikes (MUS-4)", () => {
  const rows = ["bj beatz", "sweater beats", "pd beats", "the beatles", "beat happening"].map((search) => ({ search }));
  expect(closestFirst("beatels", rows).map((r) => r.search)[0]).toBe("the beatles");
  expect(closestFirst("michael jakson", [{ search: "michael bolton" }, { search: "michael jackson" }])[0]?.search).toBe(
    "michael jackson",
  );
  expect(editDistance("beatels", "beatles")).toBe(1);
  expect(editDistance("", "abc")).toBe(3);
});
