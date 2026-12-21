import { expect, test } from "bun:test";
import {
  bytesText,
  clockOffset,
  defaultAudio,
  defaultPreset,
  flushPlays,
  mine,
  nextRange,
  type PlayQueue,
  queuePlay,
  rangeOutcome,
  readQueue,
  type Saved,
  savedItem,
} from "./offline.ts";

test("ranges: pieces up to the end; 206 appends, 200 starts over, 416 past the end is done", () => {
  expect(nextRange(0, 100, 40)).toBe("bytes=0-39");
  expect(nextRange(80, 100, 40)).toBe("bytes=80-99");
  expect(rangeOutcome(206, 10, 100)).toBe("append");
  expect(rangeOutcome(200, 10, 100)).toBe("restart");
  expect(rangeOutcome(416, 100, 100)).toBe("done");
  expect(rangeOutcome(416, 10, 100)).toBe("error");
  expect(rangeOutcome(404, 10, 100)).toBe("error");
});

test("the clock offset comes from the Date header at the request's midpoint", () => {
  const sent = Date.parse("2026-11-24T20:00:00.000Z");
  // The device runs 30 s behind; the header has whole seconds, so up to a second is lost (+500 ms centres it).
  expect(clockOffset("Tue, 24 Nov 2026 20:00:30 GMT", sent, sent + 200)).toBe(30_400);
  expect(clockOffset(null, sent, sent)).toBe(0);
  expect(clockOffset("nonsense", sent, sent)).toBe(0);
});

test("the play queue: one entry per item, newest wins; sent oldest first; 404 drops, a failure keeps the rest", async () => {
  const who = (itemId: string, personId = "us_ann") => ({ server: "https://c", personId, itemId });
  let q: PlayQueue = {};
  q = queuePlay(q, who("it_a"), { positionMs: 1000, at: 30, watched: false, versionId: "mf_a" });
  q = queuePlay(q, who("it_a"), { positionMs: 5000, at: 50, watched: false, versionId: "mf_a" });
  q = queuePlay(q, who("it_b"), { positionMs: 9000, at: 10, watched: true, versionId: "mf_b" });
  q = queuePlay(q, who("it_c"), { positionMs: 1, at: 20, watched: false, versionId: "mf_c" });
  q = queuePlay(q, who("it_a", "us_bob"), { positionMs: 7, at: 1, watched: false, versionId: "mf_a" });
  expect(Object.keys(q)).toHaveLength(4);
  const sent: string[] = [];
  const left = await flushPlays(
    q,
    "https://c",
    "us_ann",
    async (it, p) => {
      sent.push(`${it}@${p.positionMs}`);
      return it === "it_c" ? 404 : 200;
    },
    100,
  );
  expect(sent).toEqual(["it_b@9000", "it_c@1", "it_a@5000"]);
  expect(Object.values(left).map((e) => e.value.personId)).toEqual(["us_bob"]);

  let n = 0;
  const offline = await flushPlays(
    q,
    "https://c",
    "us_ann",
    async () => {
      if (n++ === 1) throw new Error("network");
      return 200;
    },
    100,
  );
  expect(
    Object.values(offline)
      .map((e) => e.value.itemId)
      .sort(),
  ).toEqual(["it_a", "it_a", "it_c"]);
  // Signed out: nothing is dropped.
  expect(Object.keys(await flushPlays(q, "https://c", "us_ann", async () => 401, 100))).toHaveLength(4);
});

test("defaults and helpers", () => {
  expect(defaultAudio("de", "en", false)).toEqual(["de", "en"]);
  expect(defaultAudio("de", "en", true)).toEqual(["de"]);
  expect(defaultAudio(null, "it", true)).toEqual(["it"]);
  expect(defaultAudio("de", "de", false)).toEqual(["de"]);
  expect(bytesText(2_988_000_000)).toBe("3.0 GB");
  expect(bytesText(350_400_000)).toBe("350 MB");
  const s = (id: string, personId: string, savedAt: number) => ({ id, server: "x", personId, savedAt }) as Saved;
  expect(mine({ a: s("a", "p", 1), b: s("b", "p", 2), c: s("c", "q", 3) }, "x", "p").map((x) => x.id)).toEqual([
    "b",
    "a",
  ]);
});

test("a broken stored play queue reads as empty, so later plays still queue and sync", () => {
  for (const raw of [null, "", '{"a|b', "[1,2]", "null", "7"]) expect(readQueue(raw)).toEqual({});
  const q = queuePlay(
    {},
    { server: "s", personId: "p", itemId: "i" },
    { positionMs: 1, at: 2, watched: false, versionId: "v" },
  );
  expect(readQueue(JSON.stringify(q))).toEqual(q);
});

test("the quality choice starts on HD, else the lower bitrate, else what there is", () => {
  expect(defaultPreset(["original", "lower", "hd", "sd"])).toBe("hd");
  expect(defaultPreset(["original", "lower", "sd"])).toBe("lower");
  expect(defaultPreset(["original"])).toBe("original");
  expect(defaultPreset([])).toBeNull();
});

test("Play finds the person's finished download of the item, not a running one or another person's (AND-17)", () => {
  const s = (id: string, personId: string, itemId: string, state: Saved["state"]) =>
    ({ id, server: "x", personId, itemId, state, savedAt: 1 }) as Saved;
  const all = {
    a: s("a", "p", "it_1", "downloading"),
    b: s("b", "q", "it_2", "saved"),
    c: s("c", "p", "it_2", "saved"),
  };
  expect(savedItem(all, "x", "p", "it_1")).toBeUndefined();
  expect(savedItem(all, "x", "p", "it_2")?.id).toBe("c");
  expect(savedItem(all, "y", "p", "it_2")).toBeUndefined();
});
