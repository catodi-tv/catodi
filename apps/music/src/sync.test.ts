import { expect, test } from "bun:test";
import { playback } from "@catodi/contract/music";
import { addSimilar, addToQueue, contextItems, MAX_QUEUE, markHeard, setShuffle, start } from "./queue.ts";
import {
  freshAfter,
  fromServer,
  opsFor,
  remoteAt,
  remoteOf,
  replaceOp,
  reportedMs,
  resumesAfterReload,
  type ServerQueue,
  type Snapshot,
  shownActive,
  skipsThere,
} from "./sync.ts";

const tracks = ["tr_a", "tr_b", "tr_c", "tr_d"].map((id) => ({ id }));
const seq = (() => {
  let n = 0;
  return () => {
    n = (n * 9301 + 49297) % 233280;
    return n / 233280;
  };
})();

test("a queue goes up as one replace op and comes back the same", () => {
  let q = start(tracks, 1, { kind: "album", id: "al_x", title: "X" }, { random: seq });
  q = addToQueue(q, [{ id: "tr_e" }], seq);
  const op = replaceOp(q);
  expect(op.type).toBe("replace");
  if (op.type !== "replace") return;
  expect(op.currentId).toBe(q.items[1]?.key ?? null);
  expect(op.items.map((i) => i.trackId)).toEqual(["tr_a", "tr_b", "tr_e", "tr_c", "tr_d"]);
  expect(op.items[2]?.origin).toBe("user");
  const server: ServerQueue = {
    version: 3,
    items: op.items.map((i) => ({ ...i, index: i.index ?? 0 })),
    currentId: op.currentId,
    shuffle: false,
    repeat: "off",
    context: op.context,
  };
  const all = new Map([...tracks, { id: "tr_e" }].map((t) => [t.id, t]));
  const back = fromServer(server, (id) => all.get(id));
  expect(opsFor(back, q)).toEqual([]);
  expect(back.at).toBe(1);
});

test("the next song goes up alone, an edit as the whole queue, a looked-up track not at all", () => {
  const was = start(tracks, 1, null, { random: seq });
  const key = (i: number) => was.items[i]?.key as string;
  const next = { ...markHeard(was, key(1)), at: 2 };
  expect(opsFor(was, next)).toEqual([{ type: "setCurrent", id: key(2), heard: [key(1)] }]);
  expect(opsFor(was, { ...was, repeat: "all" })).toEqual([{ type: "setModes", repeat: "all" }]);
  const edited = addToQueue(was, [{ id: "tr_e" }], seq);
  expect(opsFor(was, edited)).toEqual([replaceOp(edited)]);
  const looked = { ...was, items: was.items.map((i) => ({ ...i, track: { ...i.track, title: "X" } })) };
  expect(opsFor<{ id: string }>(was, looked)).toEqual([]);
  expect(MAX_QUEUE).toBe(playback.MAX_QUEUE_ITEMS);
});

test("shuffle keeps the context's order through the server, so turning it off restores it", () => {
  const q = setShuffle(start(tracks, 0, null, { random: seq }), true, seq);
  const op = replaceOp(q);
  if (op.type !== "replace") throw new Error("replace");
  const server: ServerQueue = {
    version: 1,
    items: op.items.map((i) => ({ ...i, index: i.index ?? 0 })),
    currentId: op.currentId,
    shuffle: true,
    repeat: "all",
    context: null,
  };
  const back = fromServer(server, (id) => tracks.find((t) => t.id === id));
  expect(back.plain?.map((i) => i.track.id)).toEqual(["tr_a", "tr_b", "tr_c", "tr_d"]);
  expect(setShuffle(back, false).items.map((i) => i.track.id)).toEqual(["tr_a", "tr_b", "tr_c", "tr_d"]);
});

test("similar songs stay similar songs on the person's other devices, and out of the order shuffle goes back to", () => {
  const more = contextItems([{ id: "tr_x" }, { id: "tr_y" }], seq);
  const album = start(tracks, 0, { kind: "album", id: "al_x", title: "X" }, { random: seq });
  const q = addSimilar(setShuffle(album, true, seq), more);
  const op = replaceOp(q);
  if (op.type !== "replace") throw new Error("replace");
  const items = op.items.map((i) => ({ ...i, index: i.index ?? 0 }));
  const server: ServerQueue = { ...op, version: 1, items, shuffle: true, repeat: "off" };
  const back = fromServer(server, (id) => ({ id }));
  expect(opsFor(back, q)).toEqual([]);
  expect(back.items.slice(-2).map((i) => i.origin)).toEqual(["autoplay", "autoplay"]);
  expect(setShuffle(back, false).items.map((i) => i.track.id)).toEqual([
    ...["tr_a", "tr_b", "tr_c", "tr_d"],
    ...["tr_x", "tr_y"],
  ]);
});

test("tracks the server no longer has are left out; a lost current falls back to the first", () => {
  const server: ServerQueue = {
    version: 1,
    items: [
      { id: "k_aaaaaaaa", trackId: "tr_gone", origin: "context", index: 0 },
      { id: "k_bbbbbbbb", trackId: "tr_b", origin: "autoplay", index: 1 },
    ],
    currentId: "k_aaaaaaaa",
    shuffle: false,
    repeat: "off",
    context: null,
  };
  const back = fromServer(server, (id) => (id === "tr_b" ? { id } : undefined));
  expect(back.items.map((i) => [i.track.id, i.origin])).toEqual([["tr_b", "autoplay"]]);
  expect(back.at).toBe(0);
  expect(fromServer({ ...server, items: [] }, () => undefined).at).toBe(-1);
});

test("a reload goes on playing only in the browser, on the device that played the same track", () => {
  const pb = { activeDeviceId: "dv_a", itemId: "qi_1", playing: true };
  expect(resumesAfterReload(pb, "dv_a", "qi_1", true)).toBe(true);
  expect(resumesAfterReload(pb, "dv_b", "qi_1", true)).toBe(false);
  expect(resumesAfterReload({ ...pb, playing: false }, "dv_a", "qi_1", true)).toBe(false);
  expect(resumesAfterReload(pb, "dv_a", "qi_2", true)).toBe(false);
  // An app's cold start never sounds by itself (5 Dec 2026): the snapshot said playing while a speaker played.
  expect(resumesAfterReload(pb, "dv_a", "qi_1", false)).toBe(false);
});

test("what was heard goes through the server, so shuffle on another device leaves it out too", () => {
  const ids = ["a", "b", "c", "d"].map((c) => ({ id: `tr_${c.repeat(16)}` }));
  const q = start(ids, 1, null, { random: seq });
  const heardQ = markHeard(q, q.items[0]?.key as string);
  const op = replaceOp(heardQ);
  if (op.type !== "replace") throw new Error("replace");
  expect(op.items.map((i) => i.heard ?? false)).toEqual([true, false, false, false]);
  const server = playback.QueueState.parse({ version: 1, ...op, repeat: "off" });
  const back = fromServer(server, (id) => ids.find((t) => t.id === id));
  expect(opsFor(back, heardQ)).toEqual([]);
  const s = setShuffle(back, true, seq);
  expect(
    s.items
      .slice(s.at + 1)
      .map((i) => i.track.id[3])
      .sort(),
  ).toEqual(["c", "d"]);
});

test("MUS-1: a page load reports the restored place, not the empty element's 0", () => {
  const resume = { key: "qi_1", ms: 11_818 };
  // The server's place is known, the stream is still on its way: that place goes up.
  expect(reportedMs({ currentKey: "qi_1", loadedKey: null, elementMs: 0, resume, shownMs: 0 })).toBe(11_818);
  // The stream came (the resume is used up), the element has no metadata yet: the place shown.
  expect(reportedMs({ currentKey: "qi_1", loadedKey: null, elementMs: 0, resume: null, shownMs: 11_818 })).toBe(11_818);
  // Loaded: the element's own place.
  expect(reportedMs({ currentKey: "qi_1", loadedKey: "qi_1", elementMs: 12_400, resume: null, shownMs: 11_818 })).toBe(
    12_400,
  );
  // A resume kept for another item is not this one's place.
  expect(reportedMs({ currentKey: "qi_2", loadedKey: null, elementMs: 0, resume, shownMs: 0 })).toBe(0);
});

const snap = (pb: Partial<Snapshot["playback"]>, devices = ["dv_a", "dv_b"]): Snapshot => ({
  profileId: "pr_1",
  queue: { version: 1, items: [], currentId: null, context: null, shuffle: false, repeat: "off" } as never,
  playback: {
    activeDeviceId: "dv_b",
    itemId: "qi_1",
    positionMs: 3650,
    playing: true,
    at: "2026-12-13T01:00:00.000Z",
    ...pb,
  },
  devices: devices.map((id) => ({ id, name: "Phone", platform: "android", signedInAt: "2026-12-01T10:00:00.000Z" })),
  now: "2026-12-13T01:00:02.000Z",
});

test("MUS-16: another device playing shows its place moving on this device's clock", () => {
  // This device's clock runs an hour off the server's: only the report's age counts.
  const here = 1_000_000;
  const r = remoteOf(snap({}), "dv_a", here);
  expect(r).toEqual({ itemId: "qi_1", positionMs: 3650, playing: true, at: here - 2000 });
  if (!r) return;
  expect(remoteAt(r, here, 272_000)).toBe(5650);
  expect(remoteAt(r, here + 10_000, 272_000)).toBe(15_650);
  // Never past the end.
  expect(remoteAt(r, here + 999_000, 272_000)).toBe(272_000);
  // Paused there: the place stands.
  const p = remoteOf(snap({ playing: false }), "dv_a", here);
  expect(p && remoteAt(p, here + 10_000, 272_000)).toBe(3650);
});

test("MUS-16/13: no remote state for this device, none active, or an active device that has gone", () => {
  expect(remoteOf(snap({ activeDeviceId: "dv_a" }), "dv_a", 0)).toBeNull();
  expect(remoteOf(snap({ activeDeviceId: null }), "dv_a", 0)).toBeNull();
  expect(remoteOf(snap({}, ["dv_a"]), "dv_a", 0)).toBeNull();
  expect(remoteOf(snap({}), null, 0)).toBeNull();
});

test("at the start this device is the output while another plays; it follows once it plays or picks (AND-13, MUS-16)", () => {
  const now = Date.parse("2026-12-13T01:00:05.000Z"); // the injected clock
  const s = snap({ activeDeviceId: "dv_b", playing: true });
  const remote = remoteOf(s, "dv_a", now);
  expect(remote).not.toBeNull(); // dv_b is here and plays, undisturbed
  let fresh = freshAfter(null, { start: "dv_a" });
  expect(shownActive(s.playback.activeDeviceId, "dv_a", fresh)).toBe("dv_a");
  expect(skipsThere(remote, shownActive(s.playback.activeDeviceId, "dv_a", fresh), "dv_a", false)).toBe(false);
  // Another report from dv_b changes nothing.
  fresh = freshAfter(fresh, { active: "dv_b" });
  expect(fresh).toBe("dv_a");
  // Picking dv_b in Play on: it is the output again, and Next goes there, paused or playing.
  const picked = freshAfter(fresh, { picked: "dv_b", deviceId: "dv_a" });
  expect(shownActive("dv_b", "dv_a", picked)).toBe("dv_b");
  const paused = remoteOf(snap({ activeDeviceId: "dv_b", playing: false }), "dv_a", now);
  expect(skipsThere(paused, "dv_b", "dv_a", false)).toBe(true);
  expect(skipsThere(remote, "dv_b", "dv_a", false)).toBe(true);
  // Picking itself keeps the mark until it plays; playing makes it the server's active one, and the mark is over.
  expect(freshAfter(fresh, { picked: "dv_a", deviceId: "dv_a" })).toBe("dv_a");
  expect(freshAfter(fresh, { active: "dv_a" })).toBeNull();
});

test("Next goes to the other device only while it is the output and here (MUS-16)", () => {
  const now = Date.parse("2026-12-13T01:00:05.000Z");
  // Gone from presence: no longer the output, skips stay here.
  const gone = remoteOf(snap({ activeDeviceId: "dv_b" }, ["dv_a"]), "dv_a", now);
  expect(skipsThere(gone, "dv_b", "dv_a", false)).toBe(false);
  // This device is the active one, or casts to a speaker: here.
  expect(skipsThere(remoteOf(snap({ activeDeviceId: "dv_a" }), "dv_a", now), "dv_a", "dv_a", false)).toBe(false);
  expect(skipsThere(remoteOf(snap({}), "dv_a", now), "dv_b", "dv_a", true)).toBe(false);
});

test("a device marked fresh shows itself as the output, not the device already playing (AND-13)", () => {
  expect(shownActive("dv_other", "dv_me", "dv_me")).toBe("dv_me");
  // No mark (it played, or picked another), or the mark of an earlier session: follows.
  expect(shownActive("dv_other", "dv_me", null)).toBe("dv_other");
  expect(shownActive("dv_other", "dv_me", "dv_old")).toBe("dv_other");
  expect(shownActive(null, null, null)).toBeNull();
});
