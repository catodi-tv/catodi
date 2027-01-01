import { expect, test } from "bun:test";
import type { Track } from "./api.ts";
import {
  albumLinkOf,
  COVER_GROUNDS,
  groundOf,
  initialsOf,
  moveOp,
  movePages,
  oneAtATime,
  playingRow,
  releaseGroups,
  rowPress,
  sharePath,
  shuffleStart,
  trackActions,
} from "./browse.ts";
import { start } from "./queue.ts";

const tr = (albumId: string, role: "main" | "featured" = "main", id = "tr_a") =>
  ({ id, albumId, artists: [{ artistId: "ar_x", name: "X", role }] }) as unknown as Pick<
    Track,
    "id" | "albumId" | "artists"
  >;

test("the track menu keeps the designer's order and leaves out what does not apply", () => {
  expect(trackActions(tr("al_a"))).toEqual([
    ["next", "queue"],
    ["playlist"],
    ["radio"],
    ["album", "artist", "credits"],
    ["share"],
    ["dislike"],
  ]);
  expect(trackActions(tr("al_a"), "al_a")[3]).toEqual(["artist", "credits"]);
  expect(trackActions(tr("al_a", "featured"))[3]).toEqual(["album", "credits"]);
  expect(trackActions(tr("al_a"), undefined, true).slice(4)).toEqual([["share"], ["again"], ["dislike"]]);
  expect(trackActions(tr("al_a"), undefined, false, true).slice(4)).toEqual([["share"], ["dislike"], ["trash"]]);
  expect(trackActions(tr("pc_a", "main", "ep_a"), undefined, true, true)).toEqual([
    ["next", "queue"],
    ["album"],
    ["share"],
  ]);
});

test("a shared song leads to its album with the song marked, an episode to its show", () => {
  expect(sharePath({ id: "tr_a", albumId: "al_a" })).toBe("/album/al_a?song=tr_a");
  expect(sharePath({ id: "ep_a", albumId: "pc_a" })).toBe("/podcast/pc_a");
});

test("shuffle starts anywhere in the list, never past its end", () => {
  expect(shuffleStart(10, () => 0)).toBe(0);
  expect(shuffleStart(10, () => 0.55)).toBe(5);
  expect(shuffleStart(10, () => 0.9999999)).toBe(9);
  expect(shuffleStart(0)).toBe(0);
});

test("initials", () => {
  expect(initialsOf("Halden Vey")).toBe("HV");
  expect(initialsOf("Mirela")).toBe("M");
  expect(initialsOf("  ")).toBe("");
});

test("a track row plays on a double-click with a mouse, at once on touch, keys and screen readers", () => {
  // Mouse: the first click selects, the second (a double-click) plays, a third click does not play again.
  expect(rowPress(true, 1)).toBe("select");
  expect(rowPress(true, 2)).toBe("play");
  expect(rowPress(true, 3)).toBe("select");
  // Enter, Space and a screen reader's activation carry detail 0: they play.
  expect(rowPress(true, 0)).toBe("play");
  expect(rowPress(true, undefined)).toBe("play");
  // Touch (no hover): one tap plays.
  expect(rowPress(false, 1)).toBe("play");
  expect(rowPress(false, undefined)).toBe("play");
});

test("a moved playlist row names entries: a second copy moves alone; up, down, to the top", () => {
  const ids = ["e1", "e2", "e3", "e4"];
  expect(moveOp(ids, 3, 1)).toEqual({ type: "move", id: "e4", afterId: "e1" });
  expect(moveOp(ids, 1, 0)).toEqual({ type: "move", id: "e2", afterId: null });
  expect(moveOp(ids, 0, 1)).toEqual({ type: "move", id: "e1", afterId: "e2" });
  expect(moveOp(ids, 2, 3)).toEqual({ type: "move", id: "e3", afterId: "e4" });
});

test("the shown pages move one row and keep their lengths", () => {
  const pages = [{ items: ["a", "b"], nextCursor: "2" }, { items: ["c"] }];
  expect(movePages(pages, 2, 0)).toEqual([{ items: ["c", "a"], nextCursor: "2" }, { items: ["b"] }]);
  expect(movePages(pages, 9, 0)).toBe(pages);
});

test("a song twice in a playlist lights only the copy that plays, also shuffled; another list lights the first", () => {
  const rows = ["a", "b", "a", "c"].map((id) => ({ track: { id } }));
  const tracks = rows.map((r) => r.track);
  const ctx = { kind: "playlist" as const, id: "ls_1", title: "Mine" };
  expect(playingRow(rows, start(tracks, 2, ctx), ctx)).toBe(2);
  expect(playingRow(rows, start(tracks, 0, ctx), ctx)).toBe(0);
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const mixed = start(tracks, 2, ctx, { shuffle: true, random });
  expect(playingRow(rows, mixed, ctx)).toBe(2);
  expect(playingRow(rows, start(tracks, 2, { ...ctx, id: "ls_2" }), ctx)).toBe(0);
  expect(playingRow(rows, start([{ id: "z" }], 0, ctx), ctx)).toBe(-1);
});

test("one run at a time: a second press while the first is on its way sends nothing; after it, it runs again", async () => {
  const sent: number[] = [];
  const states: boolean[] = [];
  let finish = () => {};
  const running = { current: false };
  const go = oneAtATime(
    (n: number) => {
      sent.push(n);
      return new Promise<void>((r) => {
        finish = r;
      });
    },
    running,
    (b) => states.push(b),
  );
  const first = go(1);
  void go(2);
  finish();
  await first;
  expect(sent).toEqual([1]);
  expect(states).toEqual([true, false]);
  const failing = oneAtATime(
    () => Promise.reject(new Error("refused")),
    running,
    () => {},
  );
  await expect(failing()).rejects.toThrow("refused");
  expect(running.current).toBe(false);
});

test("albumLinkOf: the album under a song, none on its own page or for an episode", () => {
  const tr = { id: "tr_1", albumId: "al_1", albumTitle: "Northern Lights" };
  expect(albumLinkOf(tr)).toEqual({ id: "al_1", title: "Northern Lights" });
  expect(albumLinkOf(tr, "al_1")).toBeNull();
  expect(albumLinkOf(tr, "al_2")).toEqual({ id: "al_1", title: "Northern Lights" });
  expect(albumLinkOf({ ...tr, id: "ep_1" })).toBeNull();
  expect(albumLinkOf({ ...tr, albumTitle: "" })).toBeNull();
});

test("groundOf: a missing cover's ground is the same for a title every time, never the mixes' amber", () => {
  expect(groundOf("Fivelandia")).toBe(groundOf("Fivelandia"));
  const seen = new Set(
    ["Fivelandia", "D-DAY", "ARIRANG", "Abbey Road", "Kind of Blue", "Thriller", "a", ""].map(groundOf),
  );
  expect(seen.size).toBeGreaterThan(1);
  for (const g of seen) expect(COVER_GROUNDS).toContain(g);
});

test("an artist's releases by type: no type is an album, a soundtrack goes with the compilations", () => {
  const al = (
    id: string,
    type: "album" | "single" | "ep" | "live" | "compilation" | "soundtrack" | "other" | null,
  ) => ({
    id,
    type,
  });
  const g = releaseGroups([al("a", "single"), al("b", null), al("c", "live"), al("d", "soundtrack"), al("e", "ep")]);
  expect([g.albums, g.singles, g.live, g.more].map((x) => x.map((a) => a.id).join(""))).toEqual(["b", "ae", "c", "d"]);
});
