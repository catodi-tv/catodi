// Similar artists on the test Postgres with an invented library and an invented ListenBrainz (spec.md).
import { afterAll, beforeEach, expect, test } from "bun:test";
import { createLogger } from "@catodi/kernel";
import { musicTaste, musicTasteKind } from "../taste/schema.ts";
import type { TrackFact } from "../taste/sources.ts";
import { createTaste } from "../taste/taste.ts";
import { ADULT, fakeSources, KID, musicDb, track } from "../taste/testkit.ts";
import { createCache } from "./cache.ts";
import { createRadio } from "./radio.ts";
import { musicDiscoverCache, musicMix, musicMixKind, musicRadioState } from "./schema.ts";
import { createSimilar, parseSimilar, SIMILAR_TTL_MS } from "./similar.ts";

const db = await musicDb({
  musicDiscoverCache,
  musicTaste,
  musicTasteKind,
  musicRadioState,
  musicMix,
  musicMixKind,
});
afterAll(() => db.drop());

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number, score: number) => ({ artist_mbid: id(n), name: `Artist ${n}`, score });
/** Ten untagged tracks each of artists 1 to 9, all from the same year: nothing in the files tells them apart. */
const facts: TrackFact[] = Array.from({ length: 90 }, (_, i) => {
  const a = Math.floor(i / 10) + 1;
  return track(`t${a}-${i % 10}`, {
    main: [`ar-${a}`],
    albumId: `al-${i % 45}`,
    genres: [],
    artistMbids: a === 9 ? [] : [id(a)],
  });
});
/** 1 is like 2 and 3 (and 50, not in the library); 3 is like 4. */
const answers: Record<string, unknown> = {
  [id(1)]: [row(2, 1000), row(50, 800), row(3, 500), row(1, 400)],
  [id(3)]: [row(4, 90)],
};
let clock = Date.parse("2026-11-20T12:00:00Z");
let asked: string[] = [];
let down = false;
let enabled = true;
const now = () => clock;
function make() {
  const sources = fakeSources(facts).sources;
  const similar = createSimilar({
    db,
    cache: createCache({ db, log: createLogger("error", () => {}), now }),
    sources: () => sources,
    ask: async (mbid) => {
      asked.push(mbid);
      return down ? null : (answers[mbid] ?? []);
    },
    enabled: () => enabled,
    now,
  });
  return { sources, similar };
}
beforeEach(async () => {
  await db.db.delete(musicDiscoverCache);
  asked = [];
  down = false;
  enabled = true;
});

test("an answer is read best first, scores against the closest, without the artist itself, stand-ins or broken rows", () => {
  const nobody = { ...row(8, 2000), name: "[unknown]" };
  expect(
    parseSimilar([row(3, 500), row(1, 900), row(2, 1000), { artist_mbid: "x", score: 1 }, null, nobody], id(1)),
  ).toEqual([
    { mbid: id(2), name: "Artist 2", score: 1 },
    { mbid: id(3), name: "Artist 3", score: 0.5 },
  ]);
  expect(parseSimilar({ error: "no" }, id(1))).toBeNull();
});

test("the page names the library's own first and what it lacks; asked once in 30 days; a kid sees nothing to request", async () => {
  const { similar } = make();
  const page = await similar.page(ADULT, "ar-1");
  expect(page.artists.map((a) => a.id)).toEqual(["ar-2", "ar-3"]);
  expect(page.missing).toEqual([{ mbid: id(50), name: "Artist 50" }]);
  expect((await similar.page(KID, "ar-1")).missing).toEqual([]);
  expect(asked).toEqual([id(1)]);
  // No MusicBrainz ID: nobody to ask about.
  expect(await similar.page(ADULT, "ar-9")).toEqual({ artists: [], missing: [] });
  // Old answers stay while ListenBrainz is down.
  clock += SIMILAR_TTL_MS + 1;
  down = true;
  expect((await similar.page(ADULT, "ar-1")).artists).toHaveLength(2);
});

test("switched off, nothing is asked", async () => {
  enabled = false;
  const { similar } = make();
  expect(await similar.page(ADULT, "ar-1")).toEqual({ artists: [], missing: [] });
  await similar.fill(new AbortController().signal, 60_000);
  expect(asked).toEqual([]);
});

test("the job asks once about each artist, and stops for now when ListenBrainz is down", async () => {
  const { similar } = make();
  const run = () => similar.fill(new AbortController().signal, 60_000);
  down = true;
  await run();
  expect(asked).toHaveLength(1);
  down = false;
  await run();
  await run();
  expect(asked.slice(1).toSorted()).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map(id));
});

test("an untagged artist's radio plays who is similar, then who is similar to those", async () => {
  const { sources, similar } = make();
  await similar.fill(new AbortController().signal, 60_000);
  const near = (await similar.near(["ar-1"])).get("ar-1");
  expect([...(near ?? [])].map(([a]) => a)).toEqual(["ar-2", "ar-3", "ar-4"]);
  expect(near?.get("ar-4")).toBeLessThan(near?.get("ar-3") ?? 0);
  const taste = createTaste({ db, now });
  taste.useSources(sources);
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const radio = createRadio({ db, taste, near: similar.near, now, random });
  const got = (await radio.radio(ADULT, { kind: "artist", id: "ar-1" }, 9)).trackIds;
  expect(new Set(got.map((t) => t.split("-")[0]))).toEqual(new Set(["t1", "t2", "t3", "t4"]));
});
