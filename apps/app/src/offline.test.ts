import { expect, test } from "bun:test";
import {
  broughtIn,
  bytesText,
  clockOffset,
  defaultAudio,
  defaultPreset,
  flushPlays,
  keepsPosition,
  mine,
  nextRange,
  ours,
  type PlayQueue,
  playStore,
  queuePlay,
  rangeOutcome,
  readQueue,
  type Saved,
  savedItem,
  startFrom,
  startOf,
  type Who,
  whoOf,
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

const ann = { personId: "us_ann" };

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
    ann,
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
    ann,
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
  expect(Object.keys(await flushPlays(q, "https://c", ann, async () => 401, 100))).toHaveLength(4);
});

test("defaults and helpers", () => {
  expect(defaultAudio("de", "en", false)).toEqual(["de", "en"]);
  expect(defaultAudio("de", "en", true)).toEqual(["de"]);
  expect(defaultAudio(null, "it", true)).toEqual(["it"]);
  expect(defaultAudio("de", "de", false)).toEqual(["de"]);
  expect(bytesText(2_988_000_000)).toBe("3.0 GB");
  expect(bytesText(350_400_000)).toBe("350 MB");
  const s = (id: string, personId: string, savedAt: number) => ({ id, server: "x", personId, savedAt }) as Saved;
  expect(
    mine({ a: s("a", "p", 1), b: s("b", "p", 2), c: s("c", "q", 3) }, "x", { personId: "p" }).map((x) => x.id),
  ).toEqual(["b", "a"]);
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
  expect(savedItem(all, "x", { personId: "p" }, "it_1")).toBeUndefined();
  expect(savedItem(all, "x", { personId: "p" }, "it_2")?.id).toBe("c");
  expect(savedItem(all, "y", { personId: "p" }, "it_2")).toBeUndefined();
});

test("a position saved while the queue is being sent stays; what was sent leaves", async () => {
  const disk = new Map<string, string>();
  const store = playStore({ get: async (k) => disk.get(k) ?? null, set: async (k, v) => disk.set(k, v) });
  const save = (itemId: string, positionMs: number, at: number) =>
    store.edit((q) =>
      queuePlay(q, { server: "s", personId: "p", itemId }, { positionMs, at, watched: false, versionId: "v" }),
    );
  await save("it_a", 1000, 1);
  await save("it_b", 1000, 2);
  // While the first PUT is on its way the offline player saves twice.
  await store.send((q) =>
    flushPlays(
      q,
      "s",
      { personId: "p" },
      async (it) => {
        if (it === "it_a") await Promise.all([save("it_a", 9000, 3), save("it_c", 5000, 4)]);
        return 200;
      },
      100,
    ),
  );
  const left = Object.values(readQueue(disk.get("catodi.playQueue") ?? null)).map((e) => e.value);
  expect(left.map((p) => [p.itemId, p.positionMs])).toEqual([
    ["it_a", 9000],
    ["it_c", 5000],
  ]);
});

test("a download cancelled while its last pieces came does not come back as saved", () => {
  const s = (state: Saved["state"]) => ({ id: "dl_1", state }) as Saved;
  const coming = { saved: { dl_1: s("downloading") }, asked: {} };
  expect(broughtIn(coming, s("saved")).saved.dl_1?.state).toBe("saved");
  expect(broughtIn({ saved: {}, asked: {} }, s("saved")).saved).toEqual({});
});

const adult: Who = { personId: "p", profileId: "pr_mum", kids: false };
const other: Who = { personId: "p", profileId: "pr_dad", kids: false };
const kid: Who = { personId: "p", profileId: "pr_kid", kids: true };

test("downloads belong to the profile; one of 1.0.0 (no profile) shows on the grown-up ones, never on a kids one", () => {
  const seen = (r: { personId?: string; profileId?: string }) =>
    [adult, other, kid, null].map((w) => ours({ server: "x", ...r }, "x", w));
  expect(seen({ personId: "p", profileId: "pr_mum" })).toEqual([true, false, false, true]);
  expect(seen({ personId: "p", profileId: "pr_kid" })).toEqual([false, false, true, true]);
  expect(seen({ personId: "p" })).toEqual([true, true, false, true]);
  expect(seen({ personId: "q", profileId: "pr_mum" })).toEqual([false, false, false, true]);
  // Asked before records named their owner.
  expect(seen({})).toEqual([true, true, false, true]);
  expect(ours({ server: "y", personId: "p" }, "x", adult)).toBe(false);
  // No profile chosen yet is the first, a grown-up one.
  expect(whoOf({ person: { id: "p" }, profile: null })).toEqual({ personId: "p", profileId: undefined, kids: false });
  expect(whoOf({ person: { id: "p" }, profile: { id: "pr_kid", kidsMaxAge: 0 } }).kids).toBe(true);
});

test("offline plays go out under their own profile; those of 1.0.0 under a grown-up one, never a kids one", async () => {
  const play = { positionMs: 1, at: 5, watched: false, versionId: "v" };
  let q: PlayQueue = {};
  q = queuePlay(q, { server: "s", personId: "p", profileId: "pr_mum", itemId: "it_1" }, play);
  q = queuePlay(q, { server: "s", personId: "p", profileId: "pr_kid", itemId: "it_1" }, play);
  // As 1.0.0 stored it.
  q = {
    ...q,
    "s|p|it_2": {
      scope: "s|p",
      at: 5,
      tries: 0,
      retryAt: 0,
      value: { ...play, server: "s", personId: "p", itemId: "it_2" },
    },
  };
  const sent = async (w: Who) => {
    const out: string[] = [];
    const left = await flushPlays(q, "s", w, async (it) => out.push(it) && 200, 100);
    return [out, Object.keys(left)];
  };
  expect(await sent(adult)).toEqual([["it_2", "it_1"], ["s|p|pr_kid|it_1"]]);
  expect(await sent(kid)).toEqual([["it_1"], ["s|p|pr_mum|it_1", "s|p|it_2"]]);
  expect(await sent(other)).toEqual([["it_2"], ["s|p|pr_mum|it_1", "s|p|pr_kid|it_1"]]);
});

test("Play starts a download where it was last played here, at 0 once watched, else at the server's place", () => {
  const min = 60_000;
  const at = Date.parse("2026-12-20T20:00:00Z");
  const old = { screens: { player: { resume: { positionMs: 5 * min } } } } as unknown as Saved;
  const here = (ms: number, watched = false): Saved => ({ ...old, position: { ms, at, watched } });
  expect(startOf(old)).toBe(5 * min);
  expect(startOf({ screens: {} } as Saved)).toBe(0);
  // Watched 40 minutes on the plane, closed and opened again.
  expect(startOf(here(40 * min))).toBe(40 * min);
  expect(startOf(here(90 * min, true))).toBe(0);
  // Online, the newer of the two.
  const server = (updatedAt: string, positionMs: number, watched = false) => ({ updatedAt, positionMs, watched });
  expect(startFrom(here(40 * min), server("2026-12-20T21:00:00Z", 70 * min))).toBe(70 * min);
  expect(startFrom(here(40 * min), server("2026-12-20T19:00:00Z", 10 * min))).toBe(40 * min);
  expect(startFrom(here(40 * min), server("2026-12-20T21:00:00Z", 0, true))).toBe(0);
  expect(startFrom(here(40 * min), null)).toBe(40 * min);
  expect(startFrom(old, server("2026-12-20T19:00:00Z", 12 * min))).toBe(12 * min);
  // Opened and closed before the seek landed: 0 replaces no real place, and the end always counts.
  expect(keepsPosition(here(40 * min), { ms: 0, watched: false })).toBe(false);
  expect(keepsPosition(here(40 * min), { ms: 2 * min, watched: false })).toBe(true);
  expect(keepsPosition(here(40 * min), { ms: 0, watched: true })).toBe(true);
  expect(keepsPosition(here(90 * min, true), { ms: 0, watched: false })).toBe(false);
  expect(keepsPosition({ screens: {} } as Saved, { ms: 7000, watched: false })).toBe(true);
});
