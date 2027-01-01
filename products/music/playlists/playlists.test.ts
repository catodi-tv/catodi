// music.playlists on the test Postgres with the fake library: plain playlists (order, sharing, collaboration, item
// IDs, kids filter), smart ones (rules per profile, dislikes, preview) and the pure edit and rule functions.
import { afterAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { library as filesLibrary } from "@catodi/files";
import { Problem } from "@catodi/kernel";
import { musicTaste, musicTasteKind } from "../taste/schema.ts";
import { createTaste } from "../taste/taste.ts";
import { ADULT, fakeSources, KID, library, musicDb, OTHER, track } from "../taste/testkit.ts";
import { applyEdit, type Item } from "./edit.ts";
import { createPlaylists } from "./playlists.ts";
import { countPlays, matchRules, type Own, type SmartRules, seededShuffle } from "./rules.ts";
import { musicPlaylist, musicPlaylistItem, musicPlaylistKind } from "./schema.ts";

const db = await musicDb({
  library: filesLibrary,
  musicTaste,
  musicTasteKind,
  musicPlaylist,
  musicPlaylistItem,
  musicPlaylistKind,
});
afterAll(() => db.drop());
const NOW = Date.parse("2026-11-20T12:00:00Z");
let clock = NOW;
const taste = createTaste({ db, now: () => clock });
const fake = fakeSources(library(NOW));
taste.useSources(fake.sources);
const p = createPlaylists({ db, taste, now: () => (clock += 1000) });
const code = (x: Promise<unknown>) =>
  x.then(
    () => "ok",
    (e) => (e instanceof Problem ? e.def.code : String(e)),
  );
const ids = async (v = ADULT, ls: string) => {
  const listed = (await p.items(v, ls, { limit: 200 })).items.map((i) => i.track.id);
  // What a play queue takes is always the list as it reads.
  expect(await p.trackIds(v, ls)).toEqual(listed);
  return listed;
};
beforeEach(async () => {
  await db.db.delete(musicPlaylist);
  await db.db.delete(musicTaste);
});

describe("plain playlists", () => {
  test("create with items, read back in order with who added them; repeated item IDs keep the first", async () => {
    const pl = await p.create(ADULT, {
      name: "Road",
      kind: "plain",
      shared: false,
      collaborative: false,
      items: [
        { id: "i1", trackId: "ada-1" },
        { id: "i2", trackId: "bram-1" },
        { id: "i2", trackId: "cleo-1" },
        { id: "i3", trackId: "nope" },
      ],
    });
    expect([pl.trackCount, pl.albumIds, pl.canEdit, pl.isOwner]).toEqual([2, ["al-ada", "al-bram"], true, true]);
    const page = await p.items(ADULT, pl.id, { limit: 10 });
    expect(page.items.map((i) => [i.id, i.track.id, i.addedBy?.name])).toEqual([
      ["i1", "ada-1", "Anna"],
      ["i2", "bram-1", "Anna"],
    ]);
  });

  test("private is invisible to others; shared: others see it but cannot change it", async () => {
    const pl = await p.create(ADULT, { name: "Mine", kind: "plain", shared: false, collaborative: false });
    expect(await code(p.get(OTHER, pl.id))).toBe("playlist.not-found");
    expect(await p.list(OTHER)).toEqual([]);
    await p.update(ADULT, pl.id, { shared: true });
    const seen = await p.get(OTHER, pl.id);
    expect([seen.canEdit, seen.isOwner, seen.owner?.name]).toEqual([false, false, "Anna"]);
    expect(await code(p.edit(OTHER, pl.id, { type: "add", items: [{ id: "x", trackId: "ada-1" }] }))).toBe(
      "playlist.not-editable",
    );
    expect(await code(p.update(OTHER, pl.id, { name: "Ha" }))).toBe("playlist.not-owner");
    expect(await code(p.remove(OTHER, pl.id))).toBe("playlist.not-owner");
  });

  test("collaborative: two people edit one playlist and both see the result; unsharing ends it", async () => {
    const pl = await p.create(ADULT, { name: "Party", kind: "plain", shared: false, collaborative: true });
    expect(pl.shared).toBe(true);
    await p.edit(ADULT, pl.id, { type: "add", items: [{ id: "a", trackId: "ada-1" }] });
    await p.edit(OTHER, pl.id, { type: "add", items: [{ id: "b", trackId: "bram-2" }], afterId: null });
    await p.edit(OTHER, pl.id, { type: "move", id: "b", afterId: "a" });
    expect(await ids(ADULT, pl.id)).toEqual(["ada-1", "bram-2"]);
    expect(await ids(OTHER, pl.id)).toEqual(["ada-1", "bram-2"]);
    const after = await p.update(ADULT, pl.id, { shared: false });
    expect([after.shared, after.collaborative]).toEqual([false, false]);
  });

  test("the kids filter hides explicit items; a track can be there twice; another list's item ID is not taken", async () => {
    const pl = await p.create(ADULT, {
      name: "Mix",
      kind: "plain",
      shared: true,
      collaborative: false,
      items: [
        { id: "k1", trackId: "t-x" },
        { id: "k2", trackId: "ada-1" },
        { id: "k3", trackId: "ada-1" },
      ],
    });
    expect(await ids(ADULT, pl.id)).toEqual(["t-x", "ada-1", "ada-1"]);
    expect(await ids(KID, pl.id)).toEqual(["ada-1", "ada-1"]);
    expect((await p.get(KID, pl.id)).trackCount).toBe(2);
    const other = await p.create(OTHER, { name: "B", kind: "plain", shared: false, collaborative: false });
    await p.edit(OTHER, other.id, { type: "add", items: [{ id: "k2", trackId: "cleo-1" }] });
    expect(await ids(OTHER, other.id)).toEqual([]);
  });

  test("adding a track it has says so but adds it; a resent add is no repeat; removing one copy keeps the other", async () => {
    const pl = await p.create(ADULT, { name: "Dup", kind: "plain", shared: false, collaborative: false });
    const op = { type: "add" as const, items: [{ id: "d1", trackId: "ada-1" }] };
    expect((await p.edit(ADULT, pl.id, op)).repeats).toBe(0);
    expect((await p.edit(ADULT, pl.id, op)).repeats).toBe(0);
    await p.edit(ADULT, pl.id, { type: "add", items: [{ id: "d2", trackId: "bram-2" }] });
    const again = await p.edit(ADULT, pl.id, { type: "add", items: [{ id: "d3", trackId: "ada-1" }] });
    expect(again.repeats).toBe(1);
    expect(await ids(ADULT, pl.id)).toEqual(["ada-1", "bram-2", "ada-1"]);
    await p.edit(ADULT, pl.id, { type: "remove", ids: ["d3"] });
    expect((await p.items(ADULT, pl.id, { limit: 200 })).items.map((i) => i.id)).toEqual(["d1", "d2"]);
    await p.edit(ADULT, pl.id, { type: "move", id: "d1", afterId: "d2" });
    expect(await ids(ADULT, pl.id)).toEqual(["bram-2", "ada-1"]);
  });

  test("the owner deletes; it is gone with its items", async () => {
    const pl = await p.create(ADULT, {
      name: "Gone",
      kind: "plain",
      shared: false,
      collaborative: false,
      items: [{ id: "g1", trackId: "ada-1" }],
    });
    await p.remove(ADULT, pl.id);
    expect(await code(p.get(ADULT, pl.id))).toBe("playlist.not-found");
    expect(await db.db.select().from(musicPlaylistItem)).toEqual([]);
  });
});

describe("smart playlists", () => {
  const rules: SmartRules = {
    match: "all",
    rules: [{ field: "genre", op: "is", value: "ge-rock" }],
    sort: "title",
    order: "asc",
    limit: 200,
  };

  test("rules are required for smart and refused for plain; smart is never collaborative or edited", async () => {
    expect(await code(p.create(ADULT, { name: "x", kind: "smart", shared: false, collaborative: false }))).toBe(
      "playlist.invalid",
    );
    expect(await code(p.create(ADULT, { name: "x", kind: "plain", rules, shared: false, collaborative: false }))).toBe(
      "playlist.invalid",
    );
    expect(await code(p.create(ADULT, { name: "x", kind: "smart", rules, shared: false, collaborative: true }))).toBe(
      "playlist.invalid",
    );
    const s = await p.create(ADULT, { name: "Rock", kind: "smart", rules, shared: true, collaborative: false });
    expect(s.canEdit).toBe(false);
    expect(await code(p.edit(ADULT, s.id, { type: "remove", ids: ["x"] }))).toBe("playlist.not-editable");
  });

  test("evaluated for whoever opens it: kids filter and their own dislikes", async () => {
    const s = await p.create(ADULT, { name: "Rock", kind: "smart", rules, shared: true, collaborative: false });
    expect((await p.get(ADULT, s.id)).trackCount).toBe(9);
    expect((await p.get(KID, s.id)).trackCount).toBe(8);
    await taste.set(OTHER, "track", "bram-1", { disliked: true });
    expect(await ids(OTHER, s.id)).not.toContain("bram-1");
    expect(await ids(ADULT, s.id)).toContain("bram-1");
  });

  test("a list call loads the library once for all its smart playlists", async () => {
    await p.create(ADULT, { name: "Rock", kind: "smart", rules, shared: false, collaborative: false });
    await p.create(ADULT, { name: "Rock 2", kind: "smart", rules, shared: false, collaborative: false });
    const spy = spyOn(fake.sources, "tracks");
    try {
      expect((await p.list(ADULT)).map((x) => x.trackCount)).toEqual([9, 9]);
      expect(spy.mock.calls.filter(([ids]) => !ids)).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  test("the profile's listens are read only for rules or a sort that count them", async () => {
    const spy = spyOn(fake.sources, "plays");
    try {
      await p.preview(ADULT, rules);
      expect(spy).not.toHaveBeenCalled();
      await p.preview(ADULT, { ...rules, sort: "plays" });
      await p.preview(ADULT, { ...rules, rules: [{ field: "plays", op: "gte", value: 1 }] });
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  test("preview answers the matches before saving; the owner changes the rules", async () => {
    const pre = await p.preview(ADULT, { ...rules, rules: [{ field: "year", op: "lte", value: 1970 }] });
    expect(pre.total).toBe(8);
    const s = await p.create(ADULT, { name: "Rock", kind: "smart", rules, shared: false, collaborative: false });
    const changed = await p.update(ADULT, s.id, {
      rules: { ...rules, rules: [{ field: "addedAt", op: "inLast", value: 30 }] },
    });
    expect(changed.trackCount).toBe(4);
    expect(await code(p.update(ADULT, s.id, { collaborative: true }))).toBe("playlist.invalid");
  });
});

describe("rules", () => {
  const lib = [
    track("a", { genres: ["g1"], year: 1990, addedAt: NOW - 2 * 86_400_000, title: "b-side" }),
    track("b", { genres: ["g2"], year: 2000, addedAt: NOW - 40 * 86_400_000, title: "Alpha" }),
    track("c", { genres: ["g1", "g2"], year: null, addedAt: NOW, title: "charlie", durationMs: 20_000 }),
  ];
  const none: Own = { plays: new Map(), rating: new Map(), favourite: new Set() };
  const all = (r: SmartRules["rules"], over: Partial<SmartRules> = {}) =>
    matchRules(lib, { match: "all", rules: r, sort: "title", order: "asc", limit: 200, ...over }, none, NOW);

  test("genre is and is not; year compares and an unknown year never matches; all and any", () => {
    expect(all([{ field: "genre", op: "is", value: "g1" }])).toEqual(["a", "c"]);
    expect(all([{ field: "genre", op: "isNot", value: "g1" }])).toEqual(["b"]);
    expect(all([{ field: "year", op: "gte", value: 1995 }])).toEqual(["b"]);
    const two = [
      { field: "genre", op: "is", value: "g2" },
      { field: "year", op: "lte", value: 1990 },
    ] as SmartRules["rules"];
    expect(all(two)).toEqual([]);
    expect(all(two, { match: "any" })).toEqual(["b", "a", "c"]);
  });

  test("plays count like scrobbles; rating: an unrated track only matches lte; added in the last N days", () => {
    const facts = new Map(lib.map((t) => [t.id, t]));
    // c is shorter than 30 s: never a listen. a: one full play and one of 10 s.
    const plays = countPlays(
      [
        { trackId: "a", playedMs: 200_000 },
        { trackId: "a", playedMs: 10_000 },
        { trackId: "c", playedMs: 20_000 },
      ],
      facts,
    );
    expect(plays).toEqual(new Map([["a", 1]]));
    const own: Own = { plays, rating: new Map([["b", 4]]), favourite: new Set(["c"]) };
    const run = (r: SmartRules["rules"]) =>
      matchRules(lib, { match: "all", rules: r, sort: "title", order: "asc", limit: 200 }, own, NOW);
    expect(run([{ field: "plays", op: "gte", value: 1 }])).toEqual(["a"]);
    expect(run([{ field: "rating", op: "lte", value: 2 }])).toEqual(["a", "c"]);
    expect(run([{ field: "rating", op: "gte", value: 0 }])).toEqual(["b"]);
    expect(run([{ field: "addedAt", op: "inLast", value: 30 }])).toEqual(["a", "c"]);
    expect(run([{ field: "addedAt", op: "notInLast", value: 30 }])).toEqual(["b"]);
    expect(run([{ field: "favourite", op: "is", value: true }])).toEqual(["c"]);
  });

  test("sort and order, nulls last; random is stable for one seed and keeps every track", () => {
    const year = all([{ field: "genre", op: "isNot", value: "zz" }], { sort: "year", order: "desc" });
    expect(year).toEqual(["b", "a", "c"]);
    expect(all([{ field: "genre", op: "isNot", value: "zz" }], { sort: "year", order: "asc" })).toEqual([
      "a",
      "b",
      "c",
    ]);
    const items = Array.from({ length: 30 }, (_, i) => `t${i}`);
    expect(seededShuffle(items, "s")).toEqual(seededShuffle(items, "s"));
    expect(seededShuffle(items, "s")).not.toEqual(items);
    expect(seededShuffle(items, "s").toSorted()).toEqual(items.toSorted());
  });
});

describe("edits", () => {
  const at = new Date(0);
  const it = (id: string): Item => ({ id, trackId: `t-${id}`, addedBy: null, addedAt: at });
  const order = (items: Item[]) => items.map((i) => i.id);

  test("add at the end, at the start, after an item, after a gone item; twice changes nothing", () => {
    const base = [it("a"), it("b")];
    const add = (afterId?: string | null) => applyEdit(base, { type: "add", items: [], afterId }, [it("x")]);
    expect(order(add())).toEqual(["a", "b", "x"]);
    expect(order(add(null))).toEqual(["x", "a", "b"]);
    expect(order(add("a"))).toEqual(["a", "x", "b"]);
    expect(order(add("gone"))).toEqual(["a", "b", "x"]);
    const once = add("a");
    expect(order(applyEdit(once, { type: "add", items: [], afterId: "a" }, [it("x")]))).toEqual(order(once));
  });

  test("remove and move; moving a gone item is a no-op; two people's edits converge in either order", () => {
    const base = [it("a"), it("b"), it("c")];
    expect(order(applyEdit(base, { type: "remove", ids: ["b", "zz"] }))).toEqual(["a", "c"]);
    expect(order(applyEdit(base, { type: "move", id: "c", afterId: null }))).toEqual(["c", "a", "b"]);
    expect(order(applyEdit(base, { type: "move", id: "zz", afterId: null }))).toEqual(["a", "b", "c"]);
    const one = (l: Item[]) => applyEdit(l, { type: "remove", ids: ["b"] });
    const two = (l: Item[]) => applyEdit(l, { type: "add", items: [], afterId: "a" }, [it("x")]);
    expect(order(two(one(base)))).toEqual(["a", "x", "c"]);
    expect(order(one(two(base)))).toEqual(["a", "x", "c"]);
  });
});
