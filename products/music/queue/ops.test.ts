import { expect, test } from "bun:test";
import type { playback } from "@catodi/contract/music";
import { applyQueueOp, EMPTY_QUEUE } from "./ops.ts";

type QueueItem = playback.QueueItem;
type QueueOp = playback.QueueOp;
type QueueOrigin = playback.QueueOrigin;
type QueueState = playback.QueueState;

const item = (n: string, origin: QueueOrigin = "context", index = 0): QueueItem => ({
  id: `item-000${n}`,
  trackId: `tr_${n}`,
  origin,
  index,
});
const order = (q: QueueState | null) => q?.items.map((i) => i.id.slice(-1)).join("");
const start = applyQueueOp(EMPTY_QUEUE, {
  type: "replace",
  items: ["a", "b", "c", "d"].map((n, i) => item(n, "context", i)),
  currentId: "item-000b",
  context: { kind: "album", id: "al_1", title: "Album" },
}) as QueueState;

test("insert: by hand lands in Next up, before the context, and twice is once", () => {
  const op: QueueOp = { type: "insert", items: [item("x", "user")], afterId: "item-000d" };
  const q = applyQueueOp(start, op) as QueueState;
  expect(order(q)).toBe("abxcd");
  expect(order(applyQueueOp(q, op))).toBe("abxcd");
});

test("remove: the current item hands over to the next; the last one leaves nothing current", () => {
  const q = applyQueueOp(start, { type: "remove", ids: ["item-000b", "item-000c"] }) as QueueState;
  expect([order(q), q.currentId]).toEqual(["ad", "item-000d"]);
  expect(applyQueueOp(q, { type: "remove", ids: ["item-000d"] })?.currentId).toBeNull();
});

test("move and order rearrange what is to come; history stays", () => {
  expect(order(applyQueueOp(start, { type: "order", ids: ["item-000d", "item-000c"] }))).toBe("abdc");
  const up = applyQueueOp(start, { type: "move", ids: ["item-000d"], afterId: "item-000b", origin: "user" });
  expect([order(up), up?.items[2]?.origin]).toEqual(["abdc", "user"]);
  expect(applyQueueOp(start, { type: "move", ids: ["item-000d"], afterId: "item-000d" })).toBeNull();
  expect(order(applyQueueOp(start, { type: "move", ids: ["item-000d"], afterId: null }))).toBe("dabc");
});

test("similar songs (autoplay) stay behind what is queued or moved", () => {
  const more = applyQueueOp(start, {
    type: "insert",
    items: [item("x", "autoplay")],
    afterId: "item-000d",
  }) as QueueState;
  const q = applyQueueOp(more, { type: "insert", items: [item("u", "user")], afterId: "item-000x" }) as QueueState;
  expect(order(q)).toBe("abucdx");
  expect(order(applyQueueOp(q, { type: "move", ids: ["item-000c"], afterId: "item-000x" }))).toBe("abudcx");
});

test("the next song: the ones heard are ticked off, the rest of the queue stays", () => {
  const q = applyQueueOp(start, { type: "setCurrent", id: "item-000c", heard: ["item-000b"] }) as QueueState;
  expect([order(q), q.currentId, q.items.map((i) => !!i.heard)]).toEqual([
    "abcd",
    "item-000c",
    [false, true, false, false],
  ]);
});

test("refused: a current item that is not there, or more than the cap", () => {
  expect(applyQueueOp(start, { type: "setCurrent", id: "item-nope" })).toBeNull();
  expect(applyQueueOp(start, { type: "replace", items: [], currentId: "item-000a", context: null })).toBeNull();
  const many = Array.from({ length: 4998 }, (_, i) => ({ ...item("z"), id: `many-${i}-item` }));
  expect(applyQueueOp(start, { type: "insert", items: many, afterId: null })).toBeNull();
});

test("two devices: the same ops in the same order give the same queue", () => {
  const ops: QueueOp[] = [
    { type: "insert", items: [item("x", "user")], afterId: "item-000b" },
    { type: "remove", ids: ["item-000c"] },
    { type: "setCurrent", id: "item-000x" },
    { type: "setModes", repeat: "all" },
  ];
  const run = () => ops.reduce<QueueState>((q, op) => applyQueueOp(q, op) ?? q, start);
  expect(run()).toEqual(run());
  expect([order(run()), run().currentId, run().repeat]).toEqual(["abxd", "item-000x", "all"]);
});
