// music.taste on the test Postgres with the fake library: set and read, per profile, favourites order and kids
// filter, and the autoplay rule (dislikes of a track, its album or its main artist; explicit for kids).
import { afterAll, expect, test } from "bun:test";
import { Problem } from "@catodi/kernel";
import { musicTaste, musicTasteKind } from "./schema.ts";
import { cardPage } from "./sources.ts";
import { createTaste, type FavouriteSort } from "./taste.ts";
import { ADULT, fakeSources, KID, musicDb, OTHER, track } from "./testkit.ts";

const db = await musicDb({ musicTaste, musicTasteKind });
afterAll(() => db.drop());
let clock = Date.parse("2026-11-20T10:00:00Z");
const taste = createTaste({ db, now: () => clock++ });
const lib = [
  track("t1", { albumId: "al-a", main: ["ar-a"] }),
  track("t2", { albumId: "al-a", main: ["ar-a"] }),
  track("t3", { albumId: "al-b", main: ["ar-b"], featured: ["ar-a"] }),
  track("t4", { albumId: "al-b", main: ["ar-b"], explicit: true }),
  track("t5", { albumId: "al-c", main: ["ar-c"] }),
];
taste.useSources(fakeSources(lib).sources);
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => (e instanceof Problem ? e.def.code : String(e)),
  );

test("favourite and disliked exclude each other; a rating stays; no opinion reads as none", async () => {
  expect(await taste.set(ADULT, "track", "t1", { favourite: true, rating: 4 })).toEqual({
    favourite: true,
    disliked: false,
    rating: 4,
  });
  expect(await taste.set(ADULT, "track", "t1", { disliked: true })).toEqual({
    favourite: false,
    disliked: true,
    rating: 4,
  });
  expect(await code(taste.set(ADULT, "track", "t1", { favourite: true, disliked: true }))).toBe("taste.conflict");
  expect(await code(taste.set(ADULT, "track", "nope", { favourite: true }))).toBe("taste.not-found");
  await taste.set(ADULT, "track", "t1", { disliked: false, rating: null });
  expect(await taste.lookup(ADULT, [{ kind: "track", id: "t1" }])).toEqual([]);
  expect(await taste.read(ADULT, "track", "t1")).toEqual({ favourite: false, disliked: false, rating: null });
  await db.db.delete(musicTaste);
});

test("offline changes: each part is taken only when made after it last changed here; a tie keeps the server's", async () => {
  const at = (iso: string) => new Date(iso);
  const off = async (change: Parameters<typeof taste.set>[3], iso: string, id = "t5") => {
    const write = await taste.offline(ADULT, "track", id, change, at(iso));
    return db.db.transaction(write);
  };
  // Online now (10:00 on the test clock): a heart and a rating of 2.
  await taste.set(ADULT, "track", "t5", { favourite: true, rating: 2 });
  const server = (await db.db.select().from(musicTaste))[0]?.prefAt as Date;
  // Made offline earlier: loses. Made at the same moment: the server's stays.
  expect(await off({ favourite: false }, "2026-11-20T09:00:00Z")).toBe("stale");
  expect(await off({ favourite: false }, server.toISOString())).toBe("stale");
  // The rating changed online at 13:00; an offline change from 11:00 takes the heart part only.
  clock = Date.parse("2026-11-20T13:00:00Z");
  await taste.set(ADULT, "track", "t5", { rating: 3 });
  expect(await off({ rating: 5, favourite: false }, "2026-11-20T11:00:00Z")).toBe("applied");
  expect(await taste.read(ADULT, "track", "t5")).toEqual({ favourite: false, disliked: false, rating: 3 });
  // No opinion left online: the empty row keeps the times, so an older offline heart stays out.
  await taste.set(ADULT, "track", "t5", { favourite: false, rating: null });
  expect(await off({ favourite: true }, "2026-11-20T12:00:00Z")).toBe("stale");
  expect(await taste.read(ADULT, "track", "t5")).toEqual({ favourite: false, disliked: false, rating: null });
  // A dislike made later wins; an unknown track is refused.
  expect(await off({ disliked: true }, "2026-11-21T00:00:00Z")).toBe("applied");
  expect(await taste.read(ADULT, "track", "t5")).toMatchObject({ disliked: true, favourite: false });
  expect(await code(off({ favourite: true }, "2026-11-23T00:00:00Z", "nope"))).toBe("taste.not-found");
  await db.db.delete(musicTaste);
});

test("per profile; lookup answers only what has an opinion; a kids profile cannot rate what it may not see", async () => {
  await taste.set(ADULT, "album", "al-a", { rating: 5 });
  await taste.set(OTHER, "album", "al-a", { rating: 1 });
  expect(
    await taste.lookup(ADULT, [
      { kind: "album", id: "al-a" },
      { kind: "track", id: "t2" },
    ]),
  ).toEqual([{ kind: "album", id: "al-a", favourite: false, disliked: false, rating: 5 }]);
  expect((await taste.read(OTHER, "album", "al-a")).rating).toBe(1);
  expect(await code(taste.set(KID, "track", "t4", { favourite: true }))).toBe("taste.not-found");
});

test("favourites newest first, paged, kids filter applied", async () => {
  for (const id of ["t2", "t4", "t5"]) await taste.set(ADULT, "track", id, { favourite: true });
  const first = await taste.favourites(ADULT, "track", { limit: 2 });
  expect(first.items.map((c) => c.id)).toEqual(["t5", "t4"]);
  expect(
    (await taste.favourites(ADULT, "track", { limit: 2, cursor: first.nextCursor ?? "" })).items.map((c) => c.id),
  ).toEqual(["t2"]);
  // Kids have their own profile; the adult's favourites are not theirs.
  expect((await taste.favourites(KID, "track", { limit: 10 })).items).toEqual([]);
  await taste.set(KID, "track", "t5", { favourite: true });
  expect((await taste.favourites(KID, "track", { limit: 10 })).items.map((c) => c.id)).toEqual(["t5"]);
});

test("autoplay leaves out disliked tracks, albums and main artists, explicit for kids, unknown IDs", async () => {
  const all = ["t1", "t2", "t3", "t4", "t5", "zz"];
  expect(await taste.autoplay(ADULT, all)).toEqual(["t1", "t2", "t3", "t4", "t5"]);
  expect(await taste.autoplay(KID, all)).toEqual(["t1", "t2", "t3", "t5"]);
  await taste.set(ADULT, "track", "t5", { disliked: true });
  await taste.set(ADULT, "album", "al-a", { disliked: true });
  // A disliked artist only counts as main artist: t3 has ar-a featured and still plays.
  await taste.set(ADULT, "artist", "ar-a", { disliked: true });
  expect(await taste.autoplay(ADULT, all)).toEqual(["t3", "t4"]);
  expect(await taste.autoplay(OTHER, all)).toEqual(["t1", "t2", "t3", "t4", "t5"]);
});

test("cardPage: pages over what has a card, asks only for the stretch it needs, cursor into the rows", async () => {
  const rows = ["a", "hidden", "b", "a", "c", "hidden", "hidden"];
  const asked: string[][] = [];
  const cards = async (ids: string[]) => {
    asked.push(ids);
    return ids.filter((id) => id !== "hidden").map((id) => ({ id }));
  };
  const first = await cardPage(rows, (r) => r, cards, { limit: 2 });
  expect(first.items.map(([, c]) => c.id)).toEqual(["a", "b"]);
  expect(first.nextCursor).toBe("3");
  // Chunks of limit + 1 rows; an ID is asked once.
  expect(asked).toEqual([["a", "hidden", "b"], ["c"]]);
  const second = await cardPage(rows, (r) => r, cards, { limit: 2, cursor: first.nextCursor ?? "" });
  // The rest hides: no next page, though rows are left.
  expect(second.items.map(([, c]) => c.id)).toEqual(["a", "c"]);
  expect(second.nextCursor).toBeNull();
});

test("favourites by sort: key, then newest liked; the cursor is a row's key, so changes between pages shift nothing", async () => {
  const fake = fakeSources([
    track("s1", { title: "B song", year: 2001 }),
    track("s2", { title: "A song", year: null }),
    track("s3", { title: "C song", year: 2020 }),
    track("s4", { title: "A song", year: 2001 }),
    track("s5", { title: "D song", year: 1990 }),
  ]);
  for (const [id, n] of [
    ["s1", 3],
    ["s2", 1],
    ["s3", 3],
    ["s5", 2],
  ] as const)
    for (let i = 0; i < n; i++) fake.play({ profileId: OTHER.profileId, trackId: id, startedAt: 0, playedMs: 1 });
  // Someone else's plays do not count.
  for (let i = 0; i < 5; i++) fake.play({ profileId: ADULT.profileId, trackId: "s4", startedAt: 0, playedMs: 1 });
  const mine = createTaste({ db, now: () => clock++ });
  mine.useSources(fake.sources);
  for (const id of ["s1", "s2", "s3", "s4"]) await mine.set(OTHER, "track", id, { favourite: true });
  fake.listeners.set("s2", 40).set("s4", 0);
  const all = async (sort: FavouriteSort) => {
    const out: string[] = [];
    let cursor: string | undefined;
    do {
      const p = await mine.favourites(OTHER, "track", { limit: 1, sort, cursor });
      out.push(...p.items.map((c) => c.id));
      cursor = p.nextCursor ?? undefined;
    } while (cursor);
    expect(await mine.favouriteTrackIds(OTHER, sort)).toEqual(out);
    return out;
  };
  expect(await all("liked")).toEqual(["s4", "s3", "s2", "s1"]);
  expect(await all("played")).toEqual(["s3", "s1", "s2", "s4"]);
  expect(await all("popular")).toEqual(["s2", "s4", "s3", "s1"]);
  expect(await all("released")).toEqual(["s3", "s4", "s1", "s2"]);
  expect(await all("title")).toEqual(["s4", "s2", "s1", "s3"]);

  const first = await mine.favourites(OTHER, "track", { limit: 1, sort: "played" });
  expect(first.items.map((c) => c.id)).toEqual(["s3"]);
  // Between pages: the page's own row is unliked and a new one liked; the next page goes on after s3's place.
  await mine.set(OTHER, "track", "s3", { favourite: false });
  await mine.set(OTHER, "track", "s5", { favourite: true });
  const rest = await mine.favourites(OTHER, "track", { limit: 10, sort: "played", cursor: first.nextCursor ?? "" });
  expect(rest.items.map((c) => c.id)).toEqual(["s1", "s5", "s2", "s4"]);
  // A cursor of another sort, or none of ours, starts over.
  expect(
    (await mine.favourites(OTHER, "track", { limit: 1, sort: "title", cursor: first.nextCursor ?? "" })).items,
  ).toEqual([{ id: "s4", title: "A song", explicit: false }]);
  expect((await mine.favourites(OTHER, "track", { limit: 1, cursor: "3" })).items.map((c) => c.id)).toEqual(["s5"]);
});
