// Radio, mixes, Wrapped and history on the test Postgres with the fake library (spec.md).
import { afterAll, describe, expect, test } from "bun:test";
import { createLogger, Problem } from "@catodi/kernel";
import { musicTaste, musicTasteKind } from "../taste/schema.ts";
import { createTaste } from "../taste/taste.ts";
import { ADULT, fakeSources, KID, library, musicDb, OTHER, track } from "../taste/testkit.ts";
import { createCache } from "./cache.ts";
import { createCharts } from "./charts.ts";
import { artistPlay, history, historyTrackIds } from "./index.ts";
import { type Cand, pick } from "./pick.ts";
import { createRadio, RADIO_MEMORY } from "./radio.ts";
import { musicMix, musicMixKind, musicRadioState } from "./schema.ts";
import { createWrapped } from "./wrapped.ts";

const db = await musicDb({ musicTaste, musicTasteKind, musicRadioState, musicMix, musicMixKind });
afterAll(() => db.drop());
const DAY = 86_400_000;
const NOW = Date.parse("2026-11-20T12:00:00Z");
let clock = NOW;
const now = () => clock;
// A seeded random, so a run is the same every time.
let seed = 42;
const random = () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};
const fake = fakeSources(library(NOW));
const taste = createTaste({ db, now });
taste.useSources(fake.sources);
const radio = createRadio({ db, taste, now, random });
const code = (x: Promise<unknown>) =>
  x.then(
    () => "ok",
    (e) => (e instanceof Problem ? e.def.code : String(e)),
  );

describe("radio", () => {
  test("never repeats within its memory, for every kind of seed", async () => {
    for (const s of [
      { kind: "artist", id: "ar-ada" },
      { kind: "track", id: "bram-2" },
      { kind: "album", id: "al-cleo" },
      { kind: "genre", id: "ge-pop" },
      { kind: "decade", year: 1990 },
      { kind: "deepCuts" },
    ] as const) {
      const seen: string[] = [];
      for (let i = 0; i < 3; i++) seen.push(...(await radio.radio(OTHER, s, 4)).trackIds);
      expect(new Set(seen).size).toBe(seen.length);
      // 29 tracks: it goes on instead of running dry, still without the half heard last.
      if (s.kind === "deepCuts") continue;
      for (let i = 0; i < 6; i++) {
        const next = (await radio.radio(OTHER, s, 8)).trackIds;
        expect(next).toHaveLength(8);
        expect(next.filter((id) => seen.slice(-14).includes(id))).toEqual([]);
        seen.push(...next);
      }
    }
    expect(RADIO_MEMORY).toBe(100);
  });

  test("a track radio starts with its track; an artist radio is partly the artist and the rest sounds like it", async () => {
    const r = await radio.radio(ADULT, { kind: "track", id: "cleo-3" }, 10);
    expect(r.trackIds[0]).toBe("cleo-3");
    expect(r.name).toBe("Song cleo-3");
    const a = await radio.radio(ADULT, { kind: "artist", id: "ar-bram" }, 10);
    expect(a.name).toBe("Bram Okafor");
    const own = a.trackIds.filter((id) => id.startsWith("bram-") || id === "t-x");
    expect(own.length).toBeGreaterThanOrEqual(3);
    expect(own.length).toBeLessThan(10);
  });

  test("never plays a dislike (track, album, artist) or, for kids, an explicit track", async () => {
    await taste.set(ADULT, "artist", "ar-ada", { disliked: true });
    await taste.set(ADULT, "album", "al-cleo", { disliked: true });
    await taste.set(ADULT, "track", "dex-1", { disliked: true });
    const got = (await radio.radio(ADULT, { kind: "genre", id: "ge-pop" }, 50)).trackIds;
    expect(got.some((id) => id.startsWith("ada-") || id.startsWith("cleo-") || id === "dex-1")).toBe(false);
    const kid = (await radio.radio(KID, { kind: "artist", id: "ar-bram" }, 50)).trackIds;
    expect(kid).not.toContain("t-x");
    await db.db.delete(musicTaste);
  });

  test("genre and decade radios stay on the seed while it lasts; deep cuts end when nothing unheard is left", async () => {
    const rock = (await radio.radio(OTHER, { kind: "genre", id: "ge-rock" }, 9)).trackIds;
    expect(rock.every((id) => id.startsWith("bram-") || id === "t-x")).toBe(true);
    const sixties = (await radio.radio(OTHER, { kind: "decade", year: 1960 }, 8)).trackIds;
    expect(sixties.every((id) => id.startsWith("cleo-"))).toBe(true);
    // Deep cuts of Dex: four tracks, two heard by this profile.
    for (const id of ["dex-1", "dex-2"])
      fake.play({ profileId: OTHER.profileId, trackId: id, startedAt: NOW - DAY, playedMs: 200_000 });
    const cuts = (await radio.radio(OTHER, { kind: "deepCuts", id: "ar-dex" }, 10)).trackIds;
    expect(cuts.toSorted()).toEqual(["dex-3", "dex-4"]);
    expect((await radio.radio(OTHER, { kind: "deepCuts", id: "ar-dex" }, 10)).trackIds).toEqual([]);
  });

  test("an unknown or hidden seed is not found; one profile's radio does not use up another's", async () => {
    expect(await code(radio.radio(ADULT, { kind: "artist", id: "ar-nobody" }, 5))).toBe("radio.seed-not-found");
    expect(await code(radio.radio(KID, { kind: "track", id: "t-x" }, 5))).toBe("radio.seed-not-found");
    expect(await code(radio.radio(ADULT, { kind: "genre", id: "ge-none" }, 5))).toBe("radio.seed-not-found");
    const a = await radio.radio(ADULT, { kind: "album", id: "al-dex" }, 4);
    const b = await radio.radio(KID, { kind: "album", id: "al-dex" }, 4);
    expect(a.trackIds.filter((id) => id.startsWith("dex-")).length).toBeGreaterThan(0);
    expect(b.trackIds.filter((id) => id.startsWith("dex-")).length).toBeGreaterThan(0);
  });

  test("a 20 000-track library answers within a second", async () => {
    const big = Array.from({ length: 20_000 }, (_, i) =>
      track(`b${i}`, {
        main: [`ar${i % 400}`],
        albumId: `al${i % 2000}`,
        genres: [`g${i % 30}`],
        year: 1960 + (i % 60),
      }),
    );
    const t = createTaste({ db, now });
    t.useSources(fakeSources(big).sources);
    const r = createRadio({ db, taste: t, now, random });
    const start = performance.now();
    const got = await r.radio(OTHER, { kind: "artist", id: "ar7" }, 25);
    expect(got.trackIds).toHaveLength(25);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  // A BTS radio played Eros Ramazzotti (tour M26): a shared "pop" tag or, untagged, the same years made anyone fit.
  test("a rare shared genre beats a common one; untagged, the era alone is not a match but co-listening is", async () => {
    const add = (prefix: string, n: number, over: Partial<Parameters<typeof track>[1]>) =>
      Array.from({ length: n }, (_, i) => track(`${prefix}${i + 1}`, { albumId: `al-${prefix}${i}`, ...over }));
    const lib = [
      ...add("k-", 2, { main: ["ar-k"], genres: ["ge-kpop", "ge-pop"], year: 2026 }),
      ...add("k2-", 4, { main: ["ar-k2"], genres: ["ge-kpop"], year: 2024 }),
      ...add("lat-", 4, { main: ["ar-lat"], genres: ["ge-pop", "ge-latin"], year: 2026 }),
      ...add("fill-", 40, { main: ["ar-fill"], genres: ["ge-pop", "ge-rock"], year: 1960 }),
      ...add("u-", 2, { main: ["ar-u"], genres: [], year: 2026 }),
      ...add("era-", 4, { main: ["ar-era"], genres: [], year: 2025 }),
      ...add("pal-", 4, { main: ["ar-pal"], genres: [], year: 1990 }),
    ];
    // The household plays Pal right after U.
    const plays = [0, 1, 2].flatMap((i) => [
      {
        id: `pl-u${i}`,
        profileId: ADULT.profileId,
        trackId: "u-1",
        startedAt: NOW - DAY + i * 600_000,
        playedMs: 200_000,
        completed: true,
      },
      {
        id: `pl-pal${i}`,
        profileId: ADULT.profileId,
        trackId: `pal-${i + 1}`,
        startedAt: NOW - DAY + i * 600_000 + 200_000,
        playedMs: 200_000,
        completed: true,
      },
    ]);
    const t = createTaste({ db, now });
    t.useSources(fakeSources(lib, plays).sources);
    const r = createRadio({ db, taste: t, now, random });
    const k = (await r.radio(OTHER, { kind: "artist", id: "ar-k" }, 6)).trackIds;
    expect(k.filter((id) => id.startsWith("k2-"))).toHaveLength(4);
    expect(k.some((id) => id.startsWith("lat-"))).toBe(false);
    const u = (await r.radio(OTHER, { kind: "artist", id: "ar-u" }, 6)).trackIds;
    expect(u.filter((id) => id.startsWith("pal-"))).toHaveLength(4);
    expect(u.some((id) => id.startsWith("era-"))).toBe(false);
  });
});

describe("mixes", () => {
  test("none until the profile has ten listens; then a daily mix of what it plays, one track in one mix", async () => {
    expect(await radio.mixes(ADULT)).toEqual([]);
    for (let i = 0; i < 12; i++)
      fake.play({
        profileId: ADULT.profileId,
        trackId: `ada-${(i % 8) + 1}`,
        startedAt: NOW - 3 * DAY + i,
        playedMs: 200_000,
      });
    for (let i = 0; i < 6; i++)
      fake.play({
        profileId: ADULT.profileId,
        trackId: `bram-${i + 1}`,
        startedAt: NOW - 2 * DAY + i,
        playedMs: 200_000,
      });
    clock = NOW + DAY; // the next day: made anew
    const mixes = await radio.mixes(ADULT);
    // The small library fills one daily mix; genre, rediscover and new mixes need ten tracks each to exist.
    expect(mixes.map((m) => m.kind)[0]).toBe("daily");
    const daily = await radio.mix(ADULT, mixes[0]?.id ?? "");
    expect(daily.titleParts.n).toBe(1);
    expect(daily.titleParts.artists?.[0]).toBe("Ada Vale");
    const all = (await Promise.all(mixes.map((m) => radio.mix(ADULT, m.id)))).flatMap((m) => m.tracks.map((t) => t.id));
    expect(new Set(all).size).toBe(all.length);
    expect(await code(radio.mix(OTHER, mixes[0]?.id ?? ""))).toBe("mix.not-found");
  });

  test("the same all day, new the next day; a dislike since then is gone at once", async () => {
    const first = await radio.mixes(ADULT);
    expect((await radio.mixes(ADULT)).map((m) => m.id)).toEqual(first.map((m) => m.id));
    const mix = await radio.mix(ADULT, first[0]?.id ?? "");
    const gone = mix.tracks[0]?.id ?? "";
    await taste.set(ADULT, "track", gone, { disliked: true });
    expect((await radio.mix(ADULT, mix.id)).tracks.map((t) => t.id)).not.toContain(gone);
    clock = NOW + 2 * DAY;
    expect((await radio.mixes(ADULT)).map((m) => m.id)).not.toEqual(first.map((m) => m.id));
    await db.db.delete(musicTaste);
  });
});

describe("pick", () => {
  const c = (id: string, artist: string, album = id): Cand => ({
    id,
    title: id,
    durationMs: 200_000,
    albumId: album,
    year: 2000,
    addedAt: 0,
    main: [artist],
    featured: [],
    genres: ["g"],
  });

  test("the per-artist limit gives way before a batch stays short, and the order spaces artists", () => {
    const cands = [c("a1", "A"), c("a2", "A"), c("a3", "A"), c("a4", "A"), c("b1", "B"), c("b2", "B")];
    const ids = pick({
      cands,
      allowed: new Set(cands.map((x) => x.id)),
      recent: [],
      count: 6,
      plan: { seed: () => true, share: 1, sim: () => 0, widen: false },
      weight: () => 1,
      random: () => 0.5,
    });
    expect(ids).toHaveLength(6);
    // Never the same artist three times in a row.
    for (let i = 2; i < ids.length; i++)
      expect(new Set([ids[i - 2], ids[i - 1], ids[i]].map((x) => x?.[0])).size).toBeGreaterThan(1);
  });

  test("two copies of one song play once, now and in the next batch; another version is another song", () => {
    const cands = [
      c("a1", "A"),
      { ...c("a1-single", "A"), title: "A1", durationMs: 203_000 },
      { ...c("a1-long", "A"), title: "a1", durationMs: 290_000 },
      { ...c("b1", "B"), title: "a1" },
    ];
    const next = (recent: string[]) =>
      pick({
        cands,
        allowed: new Set(cands.map((x) => x.id)),
        recent,
        count: 4,
        plan: { seed: () => true, share: 1, sim: () => 0, widen: false },
        weight: () => 1,
        random: () => 0.5,
      }).sort();
    expect(next([])).toEqual(["a1", "a1-long", "b1"]);
    expect(next(["a1-single"])).toEqual(["a1-long", "b1"]);
  });
});

describe("Wrapped and history", () => {
  const Y = 2025;
  const at = (m: number, d: number, h = 12) => new Date(Y, m, d, h).getTime();
  const w = fakeSources(library(NOW), [
    // Counted: full plays. Not counted: a 10 s play, a play of a track that left, a play in another year.
    { id: "w1", profileId: OTHER.profileId, trackId: "ada-1", startedAt: at(0, 5), playedMs: 200_000, completed: true },
    {
      id: "w2",
      profileId: OTHER.profileId,
      trackId: "ada-1",
      startedAt: at(0, 5, 13),
      playedMs: 200_000,
      completed: true,
    },
    {
      id: "w3",
      profileId: OTHER.profileId,
      trackId: "bram-1",
      startedAt: at(6, 1),
      playedMs: 150_000,
      completed: false,
    },
    { id: "w4", profileId: OTHER.profileId, trackId: "t-x", startedAt: at(6, 2), playedMs: 200_000, completed: true },
    {
      id: "w5",
      profileId: OTHER.profileId,
      trackId: "cleo-1",
      startedAt: at(6, 3),
      playedMs: 10_000,
      completed: false,
    },
    { id: "w6", profileId: OTHER.profileId, trackId: "gone", startedAt: at(6, 3), playedMs: 200_000, completed: true },
    {
      id: "w7",
      profileId: OTHER.profileId,
      trackId: "ada-2",
      startedAt: new Date(2023, 3, 1).getTime(),
      playedMs: 200_000,
      completed: true,
    },
    { id: "w8", profileId: KID.profileId, trackId: "t-x", startedAt: at(1, 1), playedMs: 200_000, completed: true },
    { id: "w9", profileId: KID.profileId, trackId: "ada-3", startedAt: at(1, 1), playedMs: 200_000, completed: true },
  ]);
  const wrapped = createWrapped({ sources: () => w.sources, now: () => Date.parse("2026-06-01T12:00:00Z") });

  test("a year matches the hand count; ties go to listening time then ID", async () => {
    const y = await wrapped.wrapped(OTHER, Y);
    expect([y.plays, y.listenedMs, y.tracks, y.artists, y.albums]).toEqual([4, 750_000, 3, 2, 2]);
    expect(y.topTracks.map((t) => [t.card.id, t.plays])).toEqual([
      ["ada-1", 2],
      ["t-x", 1],
      ["bram-1", 1],
    ]);
    expect(y.topArtists.map((t) => t.card.id)).toEqual(["ar-ada", "ar-bram"]);
    expect(y.topGenres.map((g) => [g.name, g.plays])).toEqual([
      ["Pop", 2],
      ["Rock", 2],
    ]);
    expect(y.months[0]).toBe(400_000);
    expect(y.months[6]).toBe(350_000);
    expect(y.topDay).toEqual({ date: "2025-01-05", listenedMs: 400_000 });
    // Ada was heard in 2023 already; Bram first in 2025. January has the most listening.
    expect(y.newArtists.map((t) => t.card.id)).toEqual(["ar-bram"]);
    expect(y.peakMonth).toBe(0);
    expect((await wrapped.wrapped(OTHER, 2024)).peakMonth).toBeNull();
  });

  test("per profile; the kids filter; a year without plays is zeros; years newest first; not ready yet is 404", async () => {
    const kid = await wrapped.wrapped(KID, Y);
    expect([kid.plays, kid.topTracks.map((t) => t.card.id)]).toEqual([1, ["ada-3"]]);
    const none = await wrapped.wrapped(OTHER, 2024);
    expect([none.plays, none.topDay, none.months.every((m) => m === 0)]).toEqual([0, null, true]);
    expect(await wrapped.years(OTHER)).toEqual([2025, 2023]);
    expect(await code(wrapped.wrapped(OTHER, 2026))).toBe("wrapped.not-ready");
    const december = createWrapped({ sources: () => w.sources, now: () => new Date(2025, 11, 2).getTime() });
    expect(await december.years(OTHER)).toEqual([2025, 2023]);
  });

  test("an artist credited as main and featured on one track counts once per play", async () => {
    const both = fakeSources(
      [track("f1", { main: ["ar-ada"], featured: ["ar-ada", "ar-cleo"] })],
      [{ id: "x", profileId: OTHER.profileId, trackId: "f1", startedAt: at(2, 2), playedMs: 200_000, completed: true }],
    );
    const y = await createWrapped({ sources: () => both.sources, now: () => NOW }).wrapped(OTHER, Y);
    expect(y.topArtists.map((a) => [a.card.id, a.plays])).toEqual([
      ["ar-ada", 1],
      ["ar-cleo", 1],
    ]);
  });

  test("imported listens (IDs import:) stay out of the year review", async () => {
    const play = {
      profileId: OTHER.profileId,
      trackId: "ada-1",
      startedAt: at(2, 2),
      playedMs: 200_000,
      completed: true,
    };
    const f = fakeSources(library(NOW), [
      { ...play, id: "import:abc:1" },
      { ...play, id: "import:abc:2", startedAt: new Date(2023, 3, 1).getTime() },
      { ...play, id: "own" },
    ]);
    const wr = createWrapped({ sources: () => f.sources, now: () => NOW });
    expect((await wr.wrapped(OTHER, Y)).plays).toBe(1);
    expect(await wr.years(OTHER)).toEqual([Y]);
  });

  test("history: newest first, paged, what the profile may not see left out", async () => {
    const first = await history(w.sources, KID, { limit: 1 });
    expect(first.items.map((i) => i.track.id)).toEqual(["ada-3"]);
    expect(first.nextCursor).toBeNull();
    const other = await history(w.sources, OTHER, { limit: 2 });
    expect(other.items.map((i) => i.track.id)).toEqual(["cleo-1", "t-x"]);
    // The cursor points into the plays (a hidden one is skipped, never shown on the next page either).
    expect(other.nextCursor).toBe("3");
    const rest = await history(w.sources, OTHER, { limit: 50, cursor: other.nextCursor ?? "" });
    const whole = await history(w.sources, OTHER, { limit: 50 });
    expect([...other.items, ...rest.items]).toEqual(whole.items);
    expect(await historyTrackIds(w.sources, OTHER)).toEqual(whole.items.map((i) => i.track.id));
  });
});

describe("artist play", () => {
  const plays = (trackId: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `${trackId}-${i}`,
      profileId: OTHER.profileId,
      trackId,
      startedAt: NOW - (i + 1) * DAY,
      playedMs: 200_000,
      completed: true,
    }));
  const world = (p: ReturnType<typeof plays>) => {
    const f = fakeSources(library(NOW), p);
    const t = createTaste({ db, now });
    t.useSources(f.sources);
    const charts = createCharts({
      db,
      cache: createCache({ db, log: createLogger("error", () => {}), now }),
      sources: t.sources,
      listenbrainz: { get: async () => null } as never,
      accounts: { token: async () => null } as never,
      topSongs: async () => [],
      now,
    });
    return { charts, radio: createRadio({ db, taste: t, now, random }), taste: t, sources: t.sources, random };
  };

  test("Beliebt first (most played here), then the artist's radio without repeating them", async () => {
    const d = world([...plays("bram-3", 3), ...plays("bram-5", 2), ...plays("bram-1", 1)]);
    const r = await artistPlay(d, OTHER, "ar-bram", 12);
    expect(r.tracks.slice(0, 3).map((c) => c.id)).toEqual(["bram-3", "bram-5", "bram-1"]);
    expect(r.popular).toBe(3);
    const ids = r.tracks.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(3);
  });

  test("a disliked track is not in Beliebt; without local plays the discography is shuffled", async () => {
    const d = world(plays("cleo-2", 4));
    await d.taste.set(OTHER, "track", "cleo-2", { disliked: true });
    const r = await artistPlay(d, OTHER, "ar-cleo", 20);
    expect(r.popular).toBe(0);
    expect(r.tracks.map((c) => c.id)).not.toContain("cleo-2");
    expect(new Set(r.tracks.map((c) => c.id)).size).toBe(7);
  });
});
