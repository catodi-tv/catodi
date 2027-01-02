// Popularity on the scanned fixture library (needs ffmpeg on PATH) with an invented ListenBrainz (spec.md).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import * as enrichSchema from "../enrich/schema.ts";
import { albumInfo, artistInfo } from "../enrich/schema.ts";
import { libraryQueries } from "../library/query.ts";
import * as librarySchema from "../library/schema.ts";
import { hasFfmpeg } from "../scan/fixtures.ts";
import { artist, track } from "../scan/schema.ts";
import { type MusicKit, musicKit } from "../scan/testkit.ts";
import { PEOPLE_TABLES } from "../taste/testkit.ts";
import { COUNT_TTL_MS, createPopularity, MISS_TTL_MS, parseListeners, sameSong } from "./popularity.ts";
import * as discoverSchema from "./schema.ts";
import { musicPopularity } from "./schema.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const hit = (n: number, recording_name: string, artist_credit_name: string) => ({
  recording_mbid: id(n),
  recording_name,
  artist_credit_name,
});

test("a search answer's recordings of this song: by its artist, whatever the edition, no cover and no live take", () => {
  const song = { title: "Glass Harbour (feat. Bram Oake) - Remastered 2011", artists: ["Ada Vale"] };
  const answer = [
    hit(1, "Glass Harbour", "Ada Vale"),
    hit(2, "Glass harbour (2011 remaster)", "Ada Vale feat. Bram Oake"),
    hit(3, "Glass Harbour", "Bram Oake & Ada Vale"),
    hit(4, "Glass Harbour (Ada Vale cover)", "Someone"),
    hit(5, "Glass Harbour", "Ada Vale Tribute Band"),
    hit(6, "Glass Harbour (live)", "Ada Vale"),
    { ...hit(7, "Glass Harbour", "Ada Vale"), recording_mbid: "x" },
    null,
  ];
  expect(sameSong(answer, song)).toEqual([id(1), id(2), id(3)]);
  expect(sameSong([hit(1, "First", "Hikaru Mori")], { title: "First", artists: ["Mori Hikaru"] })).toEqual([id(1)]);
  expect(sameSong([hit(1, "!!!", "???")], { title: "...", artists: ["***"] })).toEqual([]);
  expect(sameSong({ error: "no" }, song)).toEqual([]);
});

test("listeners are people, not plays; an ID nobody played has 0", () => {
  const body = [
    { release_group_mbid: id(1), total_listen_count: 9_000_000, total_user_count: 12 },
    { release_group_mbid: id(2), total_listen_count: null, total_user_count: null },
  ];
  expect(parseListeners(body, "release-group")).toEqual(
    new Map([
      [id(1), 12],
      [id(2), 0],
    ]),
  );
  expect(parseListeners({ code: 401 }, "artist")).toBeNull();
});

const t = test.skipIf(!hasFfmpeg);
let k: MusicKit;
let q: ReturnType<typeof libraryQueries>;
const all = { libraries: null, kids: false };
beforeAll(async () => {
  if (!hasFfmpeg) return;
  k = await musicKit({ schema: { ...librarySchema, ...enrichSchema, ...discoverSchema, ...PEOPLE_TABLES } });
  await k.scan();
  q = libraryQueries(k.db, (id) => id);
}, 60_000);
afterAll(async () => {
  if (hasFfmpeg) await k.close();
});

t("the job counts albums, artists and songs; the lists sort by it, a song on two albums once", async () => {
  const d = k.db.db;
  const byTitle = async (title: string) => {
    const [r] = await d.select().from(track).where(eq(track.title, title));
    return r as typeof track.$inferSelect;
  };
  const [live, short, neon] = [await byTitle("Live Wire"), await byTitle("Short Circuit"), await byTitle("Neon Mile")];
  const ada = await byTitle("Room 1.1");
  // "Live Wire" is on a compilation too; the other album is the more popular one.
  await d.update(track).set({ title: "Live Wire (Remastered 2011)" }).where(eq(track.id, neon.id));
  const [volt] = await d.select().from(artist).where(eq(artist.name, "Volt/Amp"));
  const [vale] = await d.select().from(artist).where(eq(artist.name, "Ada Vale"));
  const at = new Date(0);
  await d.insert(albumInfo).values([
    { albumId: live.albumId, releaseGroupMbid: id(1), fetchedAt: at },
    { albumId: ada.albumId, releaseGroupMbid: id(2), fetchedAt: at },
  ]);
  await d.insert(artistInfo).values([
    { artistId: volt?.id ?? "", mbid: id(3), fetchedAt: at },
    { artistId: vale?.id ?? "", mbid: id(4), fetchedAt: at },
  ]);

  const known = new Map([1, 2, 3, 4, 11, 12, 13].map((n, i) => [id(n), [50, 900, 7000, 20, 300, 4000, 90][i]]));
  const answers: Record<string, unknown[]> = {
    // The first hit is a recording few know.
    "Volt/Amp Live Wire": [hit(11, "Live Wire", "Volt/Amp"), hit(12, "Live Wire", "Volt/Amp")],
    "Ada Vale Room 1.1": [hit(13, "Room 1.1", "Ada Vale")],
  };
  let clock = Date.parse("2026-11-20T12:00:00Z");
  let searched: string[] = [];
  let counts = 0;
  let down = true;
  let enabled = false;
  const pop = createPopularity({
    db: k.db,
    enabled: () => enabled,
    now: () => clock,
    listenbrainz: {
      searchRecordings: async (query) => {
        searched.push(query);
        return answers[query] ?? [];
      },
      listeners: async (kind, mbids) => {
        counts++;
        const field = `${kind.replace("-", "_")}_mbid`;
        return down ? null : mbids.map((m) => ({ [field]: m, total_user_count: known.get(m) ?? null }));
      },
    },
  });
  const run = () => pop.fill(new AbortController().signal, 60_000);

  // Switched off nothing is asked; down, it stops at the first call.
  await run();
  expect(counts).toBe(0);
  enabled = true;
  await run();
  expect([counts, searched]).toEqual([1, []]);
  down = false;
  await run();

  // The most popular artist's songs first, one search for both copies of "Live Wire".
  expect(searched[0]?.startsWith("Volt/Amp ")).toBe(true);
  expect(searched.filter((s) => s === "Volt/Amp Live Wire")).toHaveLength(1);
  const albums = (await q.albums(all, { sort: "popularity", order: "desc", limit: 3 })).items.map((a) => a.id);
  expect(albums.slice(0, 2)).toEqual([ada.albumId, live.albumId]);
  const artists = (await q.artists(all, { sort: "popularity", order: "desc", limit: 2 })).items.map((a) => a.name);
  expect(artists).toEqual(["Volt/Amp", "Ada Vale"]);
  const list = { sort: "popularity", order: "desc" } as const;
  const songs = (await q.tracks(all, { ...list, limit: 100 })).items.map((x) => x.id);
  expect(songs.slice(0, 2)).toEqual([live.id, ada.id]);
  expect(songs).not.toContain(neon.id);
  expect(await q.trackIds(all, list)).toEqual(songs);
  expect(await q.index(all, { of: "tracks", sort: "popularity" })).toEqual({ total: songs.length, letters: {} });
  expect((await q.index(all, { of: "tracks", sort: "title" })).total).toBe(songs.length + 1);
  expect(await q.trackIds(all, { ...list, album: neon.albumId })).toContain(neon.id);
  expect(await pop.top(volt?.id ?? "", 10)).toEqual([live.id]);

  // Nothing new: nothing asked. A week later the counts again, in three calls; the unknown songs after 90 days.
  [searched, counts] = [[], 0];
  await run();
  expect([searched, counts]).toEqual([[], 0]);
  clock += COUNT_TTL_MS + 1;
  known.set(id(1), 1000);
  await run();
  expect([searched, counts]).toEqual([[], 3]);
  expect((await q.albums(all, { sort: "popularity", order: "desc", limit: 1 })).items[0]?.id).toBe(live.albumId);
  clock += MISS_TTL_MS;
  await run();
  expect(searched).toContain("Volt/Amp Short Circuit");
  expect(searched).not.toContain("Volt/Amp Live Wire");

  // An album that is no longer matched loses its count.
  await d.delete(albumInfo).where(eq(albumInfo.albumId, live.albumId));
  await run();
  const left = (await d.select().from(musicPopularity)).map((r) => r.id);
  expect(left).not.toContain(live.albumId);
  expect(left).toContain(short.id);
});
