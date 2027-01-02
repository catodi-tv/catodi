// The real sources port on the scanned fixture library (needs ffmpeg on PATH): track facts, names, cards, listens,
// and the day's mixes made from what the scan found.
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mediaFile } from "@catodi/files";
import { eq } from "drizzle-orm";
import { createRadio } from "../discover/radio.ts";
import * as discoverSchema from "../discover/schema.ts";
import * as enrichSchema from "../enrich/schema.ts";
import { libraryQueries } from "../library/query.ts";
import * as librarySchema from "../library/schema.ts";
import * as queueSchema from "../queue/schema.ts";
import { hasFfmpeg } from "../scan/fixtures.ts";
import { sortKey } from "../scan/names.ts";
import { album, track } from "../scan/schema.ts";
import { type MusicKit, musicKit } from "../scan/testkit.ts";
import { librarySources } from "./library.ts";
import * as tasteSchema from "./schema.ts";
import { createTaste } from "./taste.ts";
import { ADULT, KID, OTHER, PEOPLE_TABLES, seedPeople } from "./testkit.ts";

const t = test.skipIf(!hasFfmpeg);
const NOW = Date.parse("2026-11-25T12:00:00Z");
let k: MusicKit;
let src: ReturnType<typeof librarySources>;

beforeAll(async () => {
  if (!hasFfmpeg) return;
  k = await musicKit({
    schema: { ...PEOPLE_TABLES, ...librarySchema, ...enrichSchema, ...queueSchema, ...tasteSchema, ...discoverSchema },
  });
  await k.scan();
  await seedPeople(k.db);
  // The fixtures are 2 s tones; a listen counts from 30 s, so give them song lengths.
  await k.db.db.update(track).set({ durationMs: 200_000 });
  // OTHER may only see a library the fixtures are not in.
  src = librarySources(
    k.db,
    libraryQueries(k.db, (id) => `/s/x/art/${id}`),
    async (id) => (id === OTHER.personId ? ["lb_other"] : null),
  );
}, 60_000);
afterAll(async () => {
  if (hasFfmpeg) await k.close();
});

t("track facts: album, main and featured artists with names, genres; names and cards by kind", async () => {
  const all = await src.tracks();
  expect(all.length).toBeGreaterThan(10);
  const volt = all.find((x) => x.album === "High Current");
  expect(volt).toMatchObject({ artists: ["Volt/Amp"], durationMs: 200_000 });
  expect(volt?.genres.length).toBeGreaterThan(0);
  expect(volt?.main).toHaveLength(1);
  expect(typeof volt?.addedAt).toBe("number");
  const some = all.slice(0, 2).map((x) => x.id);
  expect((await src.tracks(some)).map((x) => x.id)).toEqual(some);
  const v = volt as NonNullable<typeof volt>;
  expect((await src.names("album", [v.albumId])).get(v.albumId)).toBe("High Current");
  expect((await src.names("artist", v.main)).get(v.main[0] as string)).toBe("Volt/Amp");
  const cards = await src.cards("album", [v.albumId, "al_nope"], ADULT);
  expect(cards.map((c) => c.id)).toEqual([v.albumId]);
  // A kids card leaves out the explicit fixture track.
  const explicit = all.find((x) => x.explicit);
  if (explicit) expect(await src.cards("track", [explicit.id], KID)).toEqual([]);
});

t("MusicBrainz IDs: enrichment's fills in where the tags have none", async () => {
  const v = (await src.tracks()).find((x) => x.album === "High Current") as { main: string[] };
  const id = v.main[0] as string;
  const tagged = (await src.mbids()).get(id);
  const found = "00000000-0000-4000-8000-000000000001";
  await k.db.db.insert(enrichSchema.artistInfo).values({ artistId: id, mbid: found }).onConflictDoNothing();
  expect((await src.mbids()).get(id)).toBe(tagged ?? found);
  expect(tagged).toBeUndefined();
});

t("new albums of artists: the album that came in after `since`, by main credit", async () => {
  const v = (await src.tracks()).find((x) => x.album === "High Current") as {
    albumId: string;
    main: string[];
    addedAt: number;
  };
  expect(await src.newAlbums(v.main, v.addedAt - 1000)).toContain(v.albumId);
  expect(await src.newAlbums(v.main, v.addedAt + 60_000)).toEqual([]);
  expect(await src.newAlbums([], 0)).toEqual([]);
});

t("listens per profile (none = the first), in time order, and after a cursor in arrival order", async () => {
  const ids = (await src.tracks()).map((x) => x.id);
  await k.db.db.insert(queueSchema.musicPlay).values(
    Array.from({ length: 14 }, (_, i) => ({
      personId: ADULT.personId,
      id: `ev${i}`,
      trackId: ids[i % ids.length] as string,
      startedAt: new Date(NOW - (20 - i) * 3_600_000),
      playedMs: 180_000,
      completed: true,
    })),
  );
  const mine = await src.plays({ profileId: ADULT.profileId });
  expect(mine).toHaveLength(14);
  expect(mine.every((p) => p.profileId === ADULT.profileId)).toBe(true);
  expect(await src.plays({ profileId: KID.profileId })).toEqual([]);
  expect(await src.plays({ profileId: OTHER.profileId })).toEqual([]);
  expect(await src.plays({ from: NOW - 10 * 3_600_000, to: NOW })).toHaveLength(4);
  const first = await src.playsAfter(0, 5);
  expect(first.map((p) => p.id)).toEqual(["ev0", "ev1", "ev2", "ev3", "ev4"]);
  const cursor = (await src.playsAfter(0, 100)).at(-1)?.seq as number;
  // The kid's profile listened offline a day ago; it arrives now: its own, and past the cursor although older.
  await k.db.db.insert(queueSchema.musicPlay).values({
    personId: ADULT.personId,
    profileId: KID.profileId,
    id: "late",
    trackId: ids[0] as string,
    startedAt: new Date(NOW - 24 * 3_600_000),
    playedMs: 180_000,
    completed: true,
  });
  expect((await src.plays({ profileId: KID.profileId })).map((p) => p.id)).toEqual(["late"]);
  expect(await src.plays({ profileId: ADULT.profileId })).toHaveLength(14);
  expect(await src.playsAfter(cursor, 100)).toMatchObject([{ id: "late", profileId: KID.profileId }]);
  expect(await src.listens(KID.profileId)).toBe(1);
});

t("the day's mixes come from the scanned library", async () => {
  const taste = createTaste({ db: k.db, now: () => NOW });
  taste.useSources(src);
  const radio = createRadio({ db: k.db, taste, now: () => NOW, random: () => 0.5 });
  const mixes = await radio.mixes(ADULT);
  expect(mixes.length).toBeGreaterThan(0);
  const known = new Set((await src.tracks()).map((x) => x.id));
  for (const m of mixes) {
    const full = await radio.mix(ADULT, m.id);
    expect(full.tracks.length).toBeGreaterThanOrEqual(10);
    expect(full.tracks.every((c) => known.has(c.id))).toBe(true);
  }
  expect(await radio.mixes(OTHER)).toEqual([]); // no listens, no mixes
});

t("a person limited to another library gets no track, card, mix or radio track from this one", async () => {
  const all = await src.tracks();
  const one = all[0] as (typeof all)[number];
  expect(await src.tracks(undefined, OTHER)).toEqual([]);
  expect(await src.tracks([one.id], OTHER)).toEqual([]);
  expect((await src.tracks([one.id], ADULT)).map((x) => x.id)).toEqual([one.id]);
  expect(await src.cards("track", [one.id], OTHER)).toEqual([]);
  expect(await src.cards("album", [one.albumId], OTHER)).toEqual([]);
  expect(await src.cards("artist", one.main, OTHER)).toEqual([]);

  // Even with listens of its own on these tracks, OTHER's mixes and radio stay empty.
  await k.db.db.insert(queueSchema.musicPlay).values(
    all.slice(0, 12).map((x, i) => ({
      personId: OTHER.personId,
      id: `ov${i}`,
      trackId: x.id,
      startedAt: new Date(NOW - (12 - i) * 3_600_000),
      playedMs: 180_000,
      completed: true,
    })),
  );
  const taste = createTaste({ db: k.db, now: () => NOW });
  taste.useSources(src);
  const radio = createRadio({ db: k.db, taste, now: () => NOW, random: () => 0.5 });
  expect(await radio.mixes(OTHER)).toEqual([]);
  expect(await taste.autoplay(OTHER, [one.id])).toEqual([]);
  await expect(radio.radio(OTHER, { kind: "track", id: one.id }, 10)).rejects.toThrow();
  expect((await radio.radio(OTHER, { kind: "decade", year: 2020 }, 10)).trackIds).toEqual([]);
});

t(
  "the kept facts: asked for once, right at once for who may see what and for a file gone, new tags after `forget`",
  async () => {
    const all = await src.tracks();
    const one = all[0] as (typeof all)[number];
    const has = async (who = ADULT) => (await src.tracks(undefined, who)).some((x) => x.id === one.id);
    const spy = spyOn(k.db.db, "execute");
    expect(await src.tracks(undefined, ADULT)).toEqual(all);
    expect(spy).toHaveBeenCalledTimes(1); // which tracks there are, no facts
    spy.mockRestore();
    expect([await has(ADULT), await has(OTHER)]).toEqual([true, false]);

    const file = (await k.db.db.select({ id: track.fileId }).from(track).where(eq(track.id, one.id)))[0]?.id as string;
    for (const gone of ["missingSince", "trashedAt"] as const) {
      await k.db.db
        .update(mediaFile)
        .set({ [gone]: new Date(NOW) })
        .where(eq(mediaFile.id, file));
      expect(await has()).toBe(false);
      await k.db.db
        .update(mediaFile)
        .set({ [gone]: null })
        .where(eq(mediaFile.id, file));
      expect(await has()).toBe(true);
    }

    const title = async () => (await src.tracks()).find((x) => x.id === one.id)?.title;
    await k.db.db.update(track).set({ title: "Retagged" }).where(eq(track.id, one.id));
    src.forget();
    expect(await title()).toBe("Retagged");
    await k.db.db.update(track).set({ title: one.title }).where(eq(track.id, one.id));
    // A read still running when the scan says so keeps nothing of what it read before.
    src.forget();
    const running = src.tracks();
    src.forget();
    await running;
    expect(await title()).toBe(one.title);
  },
);

t("an album called [] does not stand in for the empty lists of the tracks read after it", async () => {
  const one = (await src.tracks()).find((x) => !x.featured.length) as { albumId: string; album: string };
  await k.db.db.update(album).set({ title: "[]" }).where(eq(album.id, one.albumId));
  src.forget();
  const all = await src.tracks();
  expect(all.find((x) => x.albumId === one.albumId)?.album).toBe("[]");
  for (const x of all) for (const l of [x.main, x.featured, x.artists, x.genres]) expect(l).toBeArray();
  await k.db.db.update(album).set({ title: one.album }).where(eq(album.id, one.albumId));
  src.forget();
});

t("favourites sort keys: sort title, album year, this profile's plays per track, album and main artist", async () => {
  const all = await src.tracks();
  const byId = new Map(all.map((x) => [x.id, x]));
  const mine = await src.plays({ profileId: ADULT.profileId });
  const count = (keep: (trackId: string) => boolean) => mine.filter((p) => keep(p.trackId)).length;
  // A track the profile listened to (the listens test above).
  const one = byId.get((mine[0] as (typeof mine)[number]).trackId) as (typeof all)[number];
  const [album] = await src.cards("album", [one.albumId], ADULT);
  await k.db.db.insert(discoverSchema.musicPopularity).values({ id: one.id, listeners: 12, checkedAt: new Date(NOW) });
  const track = (await src.sortKeys("track", [one.id, "tr_nope"], ADULT.profileId)).get(one.id);
  expect(track).toEqual({
    title: expect.any(String),
    year: one.year,
    plays: count((id) => id === one.id),
    listeners: 12,
  });
  expect((await src.sortKeys("track", [one.id], ADULT.profileId)).size).toBe(1);
  expect(await src.sortKeys("album", [one.albumId], ADULT.profileId)).toEqual(
    new Map([
      [
        one.albumId,
        {
          title: sortKey(String(album?.title)),
          year: one.year,
          plays: count((id) => byId.get(id)?.albumId === one.albumId),
          listeners: null,
        },
      ],
    ]),
  );
  const artist = one.main[0] as string;
  expect((await src.sortKeys("artist", [artist], ADULT.profileId)).get(artist)).toMatchObject({
    year: null,
    plays: count((id) => byId.get(id)?.main.includes(artist) ?? false),
  });
  expect((await src.sortKeys("album", [one.albumId], OTHER.profileId)).get(one.albumId)?.plays).toBe(
    (await src.plays({ profileId: OTHER.profileId })).filter((p) => byId.get(p.trackId)?.albumId === one.albumId)
      .length,
  );
  expect(await src.sortKeys("track", [], ADULT.profileId)).toEqual(new Map());
});
