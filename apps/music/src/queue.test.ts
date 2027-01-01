import { expect, test } from "bun:test";
import {
  addSimilar,
  addToQueue,
  around,
  cleared,
  clearUpcoming,
  clock,
  contextItems,
  dropSimilar,
  EMPTY,
  fill,
  grow,
  heard,
  isListen,
  jumpKind,
  jumpTo,
  key,
  keyMove,
  lineAt,
  MAX_QUEUE,
  markHeard,
  move,
  nextIndex,
  playNext,
  playNow,
  prevIndex,
  type Queue,
  reinsert,
  remove,
  setShuffle,
  skipsFailed,
  skipTarget,
  start,
  unclear,
  upcoming,
} from "./queue.ts";

let seed = 7;
const random = () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};
const tracks = ["a", "b", "c", "d", "e"];
const names = (q: { items: { track: string }[] }) => q.items.map((i) => i.track).join("");

test("start: from the chosen track; shuffle plays it first and keeps every other once", () => {
  const q = start(tracks, 2, null);
  expect(q.at).toBe(2);
  const s = start(tracks, 2, null, { shuffle: true, random });
  expect(s.at).toBe(0);
  expect(s.items[0]?.track).toBe("c");
  expect([...names(s)].sort().join("")).toBe("abcde");
});

test("next and back with the repeat modes", () => {
  const q = start(tracks, 4, null);
  expect(nextIndex(q, true)).toBeNull();
  expect(nextIndex({ ...q, repeat: "all" }, true)).toBe(0);
  expect(nextIndex({ ...q, repeat: "one" }, true)).toBe(4);
  expect(nextIndex({ ...q, repeat: "one" }, false)).toBeNull(); // skipping leaves a repeated track
  expect(prevIndex(q, 5000)).toBe(4);
  expect(prevIndex(q, 1000)).toBe(3);
  expect(prevIndex(start(tracks, 0, null), 0)).toBe(0);
});

test("play next goes first, add to queue after what was queued, both before the context", () => {
  let q = start(tracks, 0, null);
  q = addToQueue(q, ["x"]);
  q = addToQueue(q, ["y"]);
  q = playNext(q, ["z"]);
  expect(names(q)).toBe("azxybcde");
  const u = upcoming(q);
  expect(u.mine.map((m) => m.item.track).join("")).toBe("zxy");
  expect(u.rest.map((m) => m.item.track).join("")).toBe("bcde");
});

test("an episode played now from a full queue is the one that plays", () => {
  const full = start(
    Array.from({ length: MAX_QUEUE }, (_, i) => ({ id: `${i}` })),
    10,
    null,
  );
  const q = playNow(full, { id: "e" });
  expect(q.items.length).toBe(MAX_QUEUE);
  expect(q.items[q.at]?.track.id).toBe("e");
});

test("an episode played now keeps the queue: after the current song, the rest follows, never twice", () => {
  const song = (id: string) => ({ id });
  const ids = (q: Queue<{ id: string }>) => q.items.map((i) => i.track.id).join("");
  let q = addToQueue(start(["a", "b", "c"].map(song), 0, null), [song("x")]);
  q = addToQueue(q, [song("e")]);
  q = playNow(q, song("e"));
  expect(ids(q)).toBe("aexbc");
  expect(q.items[q.at]?.track.id).toBe("e");
  expect(ids(playNow(q, song("f")))).toBe("aefxbc");
  expect(ids(playNow(EMPTY, song("e")))).toBe("e");
  expect(playNow(EMPTY, song("e")).at).toBe(0);
});

test("remove and move keep the current item current", () => {
  let q = start(tracks, 2, null);
  q = remove(q, 0);
  expect(q.items[q.at]?.track).toBe("c");
  q = move(q, 3, 0); // e to the front
  expect(names(q)).toBe("ebcd");
  expect(q.items[q.at]?.track).toBe("c");
  const cur = remove(q, q.at); // removing the current: the next one is current
  expect(cur.items[cur.at]?.track).toBe("d");
  expect(names(clearUpcoming(q))).toBe("ebc");
});

test("Clear's undo brings the cleared items back after the current one, ahead of anything queued since", () => {
  const before = setShuffle(start(tracks, 1, null), true, random);
  const cleared = clearUpcoming(before);
  const back = unclear(cleared, before);
  expect(names(back)).toBe(names(before));
  expect(back.plain).toBe(before.plain);
  const added = addToQueue(cleared, ["x"]);
  const back2 = unclear(added, before);
  expect(names(back2)).toBe(`${names(before)}x`);
  expect(back2.plain).toBeNull();
});

test("shuffle on keeps queued items first; off restores the context's order around them", () => {
  let q = start(tracks, 1, null);
  q = playNext(q, ["x"]);
  q = setShuffle(q, true, random);
  expect(q.items[q.at]?.track).toBe("b");
  expect(q.items[q.at + 1]?.track).toBe("x");
  q = setShuffle(q, false);
  expect(names(q)).toBe("abxcde");
  expect(q.items[q.at]?.track).toBe("b");
});

const upNext = (q: { items: { track: string }[]; at: number }) =>
  q.items
    .slice(q.at + 1)
    .map((i) => i.track)
    .join("");

test("Max's album: started at 3 of 5, shuffle plays 3, then 1, 2, 4, 5 in a random order; off goes on 4, 5", () => {
  const album = ["1", "2", "3", "4", "5"];
  let q = start(album, 2, { kind: "album", id: "al", title: "Album" });
  const order = [0.1, 0.9, 0.4, 0.6];
  let n = 0;
  q = setShuffle(q, true, () => order[n++ % order.length] as number);
  expect(q.items[q.at]?.track).toBe("3");
  expect(q.at).toBe(0);
  expect([...upNext(q)].sort().join("")).toBe("1245");
  expect(upNext(q)).not.toBe("1245"); // the injected order shuffled them
  q = setShuffle(q, false);
  expect(q.items[q.at]?.track).toBe("3");
  expect(upNext(q)).toBe("45");
  expect(names(q)).toBe("12345");
});

test("Max's correction: off while 1 plays (after 3 was heard) goes 1, 2, 3, 4, 5, never back before 1", () => {
  const album = ["1", "2", "3", "4", "5"];
  let q = start(album, 2, { kind: "album", id: "al", title: "Album" });
  q = markHeard(q, q.items[2]?.key as string); // 3 played through
  // Draws near 1 make the shuffle swap nothing: 3, then 1, 2, 4, 5.
  const draws = [0.99, 0.99, 0.99];
  let n = 0;
  q = setShuffle(q, true, () => draws[n++] as number);
  expect(q.items[q.at + 1]?.track).toBe("1");
  q = { ...q, at: q.at + 1 }; // next: 1 plays
  q = setShuffle(q, false);
  expect(q.items[q.at]?.track).toBe("1");
  expect(names(q).slice(q.at)).toBe("12345");
});

test("shuffle leaves out what was heard in this session, before and after the current", () => {
  let q = start(tracks, 0, null);
  q = markHeard(q, q.items[0]?.key as string); // a heard
  q = { ...q, at: 1 }; // b skipped by next, not heard
  q = { ...q, at: 2 }; // c playing
  q = markHeard(q, q.items[4]?.key as string); // e heard earlier (jumped to, then back)
  q = setShuffle(q, true, random);
  expect(q.items[q.at]?.track).toBe("c");
  expect([...upNext(q)].sort().join("")).toBe("bd");
  expect(names(q).slice(0, q.at)).toBe("ae"); // heard ones stay behind, back reaches them
  expect(markHeard(q, "nope")).toBe(q);
});

test("shuffle keeps what the person queued, right after the current; off keeps it there too", () => {
  let q = start(tracks, 2, null);
  q = addToQueue(playNext(q, ["x"]), ["y"]);
  q = setShuffle(q, true, random);
  expect(q.items[q.at]?.track).toBe("c");
  expect(upNext(q).slice(0, 2)).toBe("xy");
  expect([...upNext(q).slice(2)].sort().join("")).toBe("abde");
  q = setShuffle(q, false);
  expect(upNext(q)).toBe("xyde");
});

test("off keeps heard marks; a queued track playing goes on in plain order after the one before it", () => {
  let q = setShuffle(start(tracks, 2, null), true, random);
  q = markHeard(q, q.items[q.at]?.key as string);
  q = setShuffle(q, false);
  expect(q.items[q.at]?.heard).toBe(true);
  let r = setShuffle(start(tracks, 0, null), true, random);
  r = playNext(r, ["x"]);
  r = { ...r, at: 1 };
  const off = setShuffle(r, false);
  expect(off.shuffle).toBe(false);
  expect(names(off)).toBe("axbcde");
  expect(off.items[off.at]?.track).toBe("x");
});

test("off keeps every queued track, played or dragged below the context, and never after the context", () => {
  let q = setShuffle(start(tracks, 0, null), true, random);
  q = playNext(q, ["x"]);
  q = { ...q, at: 1 }; // x played
  q = { ...q, at: 2 }; // a shuffled track plays
  q = addToQueue(q, ["y"]);
  q = move(q, q.at + 1, q.items.length - 1); // y dragged to the end
  const playing = q.items[q.at]?.track as string;
  const off = setShuffle(q, false);
  expect(off.items[off.at]?.track).toBe(playing);
  expect([...names(off)].sort().join("")).toBe("abcdexy");
  expect(off.items[off.at + 1]?.track).toBe("y");
  expect(names(off).slice(0, off.at)).toContain("x");
  expect(off.items.slice(off.at + 2).every((i) => i.origin === "context")).toBe(true);
});

// Keep playing: an album of a, b, c with b playing, and the similar songs x, y, z behind it.
const song = (id: string) => ({ id });
const kept = () =>
  addSimilar(
    start([..."abc"].map(song), 1, { kind: "album", id: "al_1", title: "A" }),
    contextItems([..."xyz"].map(song)),
  );
const ids = (items: readonly { track: { id: string } }[]) => items.map((i) => i.track.id).join("");
const parts = (q: Queue<{ id: string }>) => {
  const u = upcoming(q);
  return [u.mine, u.rest, u.similar].map((rows) => ids(rows.map((r) => r.item))).join("|");
};

test("similar songs come last, never one the queue has or had; a radio's are its own next songs", () => {
  const q = addSimilar(kept(), contextItems([..."axw"].map(song)));
  expect(parts(q)).toBe("|c|xyzw");
  expect(addSimilar(q, contextItems([song("b")]))).toBe(q);
  const radio = start([song("a")], 0, { kind: "radio", id: "ar_1", title: "R" });
  expect(parts(addSimilar(radio, contextItems([song("x")])))).toBe("|x|");
});

test("what the person queues or brings back goes before the similar songs, also while one of them plays", () => {
  expect(parts(addToQueue(playNext(kept(), [song("p")]), [song("q")]))).toBe("pq|c|xyz");
  const onX = { ...kept(), at: 3 };
  expect(parts(addToQueue(onX, [song("p")]))).toBe("p||yz");
  const q = kept();
  const c = q.items[2] as (typeof q.items)[number];
  expect(parts(reinsert(remove(q, 2), c, 4))).toBe("|c|xyz");
  const y = q.items[4] as (typeof q.items)[number];
  expect(parts(reinsert(remove(q, 4), y, 4))).toBe("|c|xyz");
});

test("a row moved across the heading changes sides", () => {
  const q = kept(); // a b▶ c | x y z
  expect(parts(move(q, 4, 2))).toBe("|yc|xz"); // y up before c
  expect(parts(move(q, 2, 4))).toBe("||xycz"); // c down behind y
  expect(parts(move(q, 5, 3))).toBe("|c|zxy"); // within the similar songs
  expect(parts(move(addToQueue(q, [song("p")]), 6, 2))).toBe("zp|c|xy"); // z to the top, before a queued one
  const last = { ...q, at: 2 };
  expect(parts(move(last, 5, 3))).toBe("||zxy"); // "play next" with nothing else to come
});

test("shuffle mixes the person's own queue only, on and off, with a similar song playing too", () => {
  const q = start([..."abcde"].map(song), 2, { kind: "album", id: "al_1", title: "A" });
  const on = setShuffle(addSimilar(q, contextItems([..."xyz"].map(song))), true, random);
  expect([...(parts(on).split("|")[1] as string)].sort().join("")).toBe("abde");
  expect(parts(on).split("|")[2]).toBe("xyz");
  expect(ids(on.plain ?? [])).toBe("abcde");
  expect(parts(setShuffle(on, false))).toBe("|de|xyz");
  // All of it heard, y plays: nothing of the album comes back.
  const onY = { ...on, at: on.items.findIndex((i) => i.track.id === "y") };
  expect(parts(setShuffle(onY, false))).toBe("||z");
});

test("Clear takes the similar songs too, its undo brings them back in their place", () => {
  const q = kept();
  const none = clearUpcoming(q);
  expect(parts(none)).toBe("||");
  expect(cleared(q, none)).toBe(true);
  expect(cleared(q, { ...q, at: 2 })).toBe(false); // the next song
  expect(cleared(none, none)).toBe(false); // nothing was to come
  expect(parts(unclear(addToQueue(none, [song("p")]), q))).toBe("|cp|xyz");
});

test("the switch off, or repeat: only the similar songs still to come go", () => {
  expect(ids(dropSimilar({ ...kept(), at: 3 }).items)).toBe("abcx");
  const q = start([song("a")], 0, null);
  expect(dropSimilar(q)).toBe(q);
});

test("listening time, listen rule, clock and keys", () => {
  expect(heard(0, 1000, 1250)).toBe(250);
  expect(heard(250, 1250, 60_000)).toBe(250); // a seek
  expect(heard(250, 5000, 4000)).toBe(250); // backwards
  expect(isListen(9_999, false)).toBe(false);
  expect(isListen(10_000, false)).toBe(true);
  expect(isListen(0, true)).toBe(true);
  expect(clock(98_000)).toBe("1:38");
  expect(clock(3_725_000)).toBe("1:02:05");
  expect(key(random)).toMatch(/^[A-Za-z0-9]{16}$/);
});

test("the lyric line at a time", () => {
  const lines = [{ ms: 1000 }, { ms: 5000 }, { ms: 9000 }];
  expect(lineAt(lines, 0)).toBe(-1);
  expect(lineAt(lines, 5000)).toBe(1);
  expect(lineAt(lines, 99_000)).toBe(2);
});

test("Alt+arrows move an upcoming row one place and stop at the current item and the end", () => {
  expect(keyMove("ArrowDown", 3, 1, 6)).toBe(4);
  expect(keyMove("ArrowUp", 3, 1, 6)).toBe(2);
  expect(keyMove("ArrowUp", 2, 1, 6)).toBeNull();
  expect(keyMove("ArrowDown", 5, 1, 6)).toBeNull();
  expect(keyMove("Enter", 3, 1, 6)).toBeNull();
});

// Round 3: disliking the LAST track stopped mid-track and left it showing, paused at 0:44. "Next" at the queue's end
// now ends it as a finished queue does (paused, back at the start), and the Undo returns to the place, playing.
test("next at the queue's end ends it like the last track ending; Undo seeks back on the same item", () => {
  const q = start(["a", "b", "c"], 2, null);
  expect(skipTarget(q)).toBe("end");
  expect(nextIndex(q, true)).toBeNull(); // the same end as the track ending by itself
  expect(skipTarget({ ...q, repeat: "all" })).toBe(0);
  expect(skipTarget(start(["a", "b"], 0, null))).toBe(1);
  expect(skipTarget(start([], 0, null))).toBeNull();
  // Undo after the end: the same item with its place → seek and play; another item loads; no place → nothing.
  expect(jumpKind(q, 2, 44_000)).toBe("seek");
  expect(jumpKind(q, 1, 44_000)).toBe("load");
  expect(jumpKind(q, 2)).toBe("none");
});

test("jumping ahead keeps what the person queued, right after the new current item", () => {
  let q = start(["a", "b", "c", "d"], 0, null);
  q = playNext(q, ["mine"]);
  // a ▶ · mine · b c d → jump to c: mine still comes next, b is passed.
  const j = jumpTo(q, 3);
  expect(j.items.map((i) => i.track)).toEqual(["a", "b", "c", "mine", "d"]);
  expect(j.items[j.at]?.track).toBe("c");
  expect(nextIndex(j, false)).toBe(j.at + 1);
  // Next, Back and a jump without queued items in between only move `at`.
  expect(jumpTo(q, 1)).toEqual({ ...q, at: 1 });
  expect(jumpTo(j, 0).items).toBe(j.items);
});

test("a failed item: the next starts by itself, unless the server is out of reach or three failed in a row", () => {
  expect(skipsFailed("music.stream-unavailable", 1)).toBe(true);
  expect(skipsFailed("media-4", 2)).toBe(true);
  expect(skipsFailed("media-4", 3)).toBe(false);
  expect(skipsFailed("network", 1)).toBe(false);
  expect(skipsFailed("timeout", 1)).toBe(false);
});

test("a removed row comes back where it was, after the current item, and only once", () => {
  const q = start(["a", "b", "c", "d"], 0, null);
  const c = q.items[2] as NonNullable<(typeof q.items)[number]>;
  const gone = remove(q, 2);
  const back = reinsert(gone, c, 2);
  expect(back.items.map((i) => i.track)).toEqual(["a", "b", "c", "d"]);
  expect(reinsert(back, c, 2)).toBe(back);
  // The queue moved on past that place meanwhile: it comes back right after the current item.
  expect(reinsert({ ...gone, at: 2 }, c, 1).items.map((i) => i.track)).toEqual(["a", "b", "d", "c"]);
});

test("the rest of a list grows around what plays; with shuffle on it comes mixed at the end", () => {
  const q = playNext(start(["c", "d"], 1, null), ["x"]);
  const all = grow(q, contextItems(["a", "b"]), contextItems(["e", "f"]));
  expect(names(all)).toBe("abcdxef");
  expect(all.items[all.at]?.track).toBe("d");
  const s = grow(setShuffle(start(["c", "d"], 1, null), true), contextItems(["a", "b"]), contextItems(["e", "f"]));
  expect(s.items[s.at]?.track).toBe("d");
  expect([...names(s)].sort().join("")).toBe("abcdef");
  expect(names(setShuffle(s, false))).toBe("abcdef");
});

test("a full queue takes more: what has played goes first, then the end", () => {
  const long = Array.from({ length: MAX_QUEUE }, (_, i) => i);
  const q = playNext(start(long, 2, null), [-1, -2, -3]);
  expect(q.items.length).toBe(MAX_QUEUE);
  expect(q.items.slice(0, 5).map((i) => i.track)).toEqual([2, -1, -2, -3, 3]);
  expect(q.items.at(-1)?.track).toBe(MAX_QUEUE - 2);
  expect(q.at).toBe(0);
});

test("looked-up tracks fill their items; gone ones leave, except the current", () => {
  const of = (id: string, title = "") => ({ id, title });
  const q = start([of("a"), of("b"), of("c"), of("d")], 2, null);
  const got = new Map([["b", of("b", "B")]]);
  const f = fill(q, got, new Set(["a", "b", "c"]));
  expect(f.items.map((i) => i.track)).toEqual([of("b", "B"), of("c"), of("d")]);
  expect(f.at).toBe(1);
  expect(f.items[1]?.key).toBe(q.items[2]?.key as string);
  // Only the current one asked, and gone: the same queue, or its change would ask again for ever.
  expect(fill(f, new Map(), new Set(["c"]))).toBe(f);
});

const songs = (ids: string) => [...ids].map((id) => ({ id }));
const split = (ids: string, shown: string, first: number, at: number) => {
  const r = around({ ids: [...ids], at }, songs(shown), first);
  return [r.before.join(""), r.after.join("")];
};

test("what is loaded is not queued twice: the rest is what stands before and after it", () => {
  expect(split("abcdefgh", "cde", 1, 3)).toEqual(["ab", "fgh"]);
  expect(split("abcdefgh", "abc", 2, 2)).toEqual(["", "defgh"]);
});

test("a list that moved, or has the song more than once: its nearest place counts", () => {
  expect(split("xabcdef", "abc", 0, 0)).toEqual(["x", "def"]);
  expect(split("abacad", "aca", 0, 2)).toEqual(["ab", "d"]);
});
