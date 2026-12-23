// Files that arrive after their series' last refresh (spec.md "Refresh"), against the fake TMDB.
import { afterAll, beforeEach, expect, test } from "bun:test";
import type { FakeShow } from "@catodi/fake-tmdb";
import { job } from "@catodi/jobs";
import { eq } from "drizzle-orm";
import { REFRESH } from "./catalog.ts";
import { externalId } from "./schema.ts";
import { videoKit } from "./testkit.ts";

const show = (id: number, name: string): FakeShow => ({
  id,
  name,
  original: name,
  originalLanguage: "en",
  date: "2020-01-01",
  genres: [35],
  popularity: 1,
  imdb: null,
  tvdb: null,
  text: { en: { name } },
  ratings: {},
  posters: [],
  backdrops: [],
  cast: [],
  seasons: { 1: 2, 2: 2, 3: 2, 4: 2 },
  episodeNames: {
    en: { "1x1": "Pilot", "1x2": "Second", "2x1": "Return", "2x2": "Again", "3x1": "Third", "4x1": "Four" },
  },
});
const shows = [show(91001, "Harbour Lights"), show(91002, "Paper Lanterns"), show(91003, "Quiet Orbit")];
const k = await videoKit({ fake: { shows } });
afterAll(() => k.close());
beforeEach(() => k.tick(60_000));

const ep = (id: number, name: string, s: number, e: number) =>
  `tv/${name} (2020) [tmdbid-${id}]/Season ${s}/${name}.S0${s}E0${e}.mkv`;
const lb = await k.library("tv", "en");
const titleOf = async (id: number) =>
  (
    await k.db.db
      .select()
      .from(externalId)
      .where(eq(externalId.value, `tv:${id}`))
  )[0]?.owner ?? "";
const queued = async () =>
  (await k.db.db.select().from(job).where(eq(job.kind, REFRESH))).map(
    (j) => (j.payload as { titleId: string }).titleId,
  );
const refresh = async () => {
  k.tick(1000);
  await k.refreshAll();
  k.tick(1000);
};
const viewer = await k.catalog.viewer(k.me());

test("a season that arrives later gets its names and stills; one refresh however many seasons and files come", async () => {
  k.write(ep(91001, "Harbour Lights", 1, 1));
  await k.scan(lb.id);
  await refresh();
  const ti = await titleOf(91001);
  k.write(...[2, 3, 4].flatMap((s) => [ep(91001, "Harbour Lights", s, 1), ep(91001, "Harbour Lights", s, 2)]));
  await k.scan(lb.id);
  expect(await queued()).toEqual([ti]);
  await refresh();
  const eps = await k.catalog.seasonItems(viewer, ti, 2);
  expect(eps.map((e) => e.name)).toEqual(["Return", "Again"]);
  expect(eps.every((e) => e.still)).toBe(true);
  // Season 3's second episode has no name on TMDB: asked once, not with every scan.
  await k.scan(lb.id);
  expect(await queued()).toEqual([]);
});

test("a new file for an episode whose details are known queues nothing", async () => {
  k.write(ep(91001, "Harbour Lights", 1, 2));
  await k.scan(lb.id);
  expect(await queued()).toEqual([]);
});

test("an episode or a whole show TMDB does not have is asked for once", async () => {
  k.write(ep(91002, "Paper Lanterns", 1, 1));
  await k.scan(lb.id);
  await refresh();
  const ti = await titleOf(91002);
  k.write(ep(91002, "Paper Lanterns", 1, 9));
  await k.scan(lb.id);
  expect(await queued()).toEqual([ti]);
  await refresh();
  await k.scan(lb.id);
  expect(await queued()).toEqual([]);

  k.write(ep(91002, "Paper Lanterns", 2, 1));
  await k.scan(lb.id);
  expect(await queued()).toEqual([ti]);
  const [gone] = shows.splice(1, 1);
  await refresh();
  await k.scan(lb.id);
  expect(await queued()).toEqual([]);
  if (gone) shows.push(gone);
});

test("a season placed while its title's refresh runs is fetched after the next scan", async () => {
  k.write(ep(91003, "Quiet Orbit", 1, 1));
  await k.scan(lb.id);
  const ti = await titleOf(91003);
  await k.db.db.delete(job);
  const running = k.catalog.tmdb;
  if (!running) throw new Error("no fake TMDB");
  const season = running.season;
  running.season = async (...a) => {
    running.season = season;
    k.tick(1000);
    k.write(ep(91003, "Quiet Orbit", 2, 1));
    await k.scan(lb.id);
    k.tick(1000);
    return season(...a);
  };
  await k.catalog.refreshNow(ti);
  await k.db.db.delete(job);
  await k.scan(lb.id);
  expect(await queued()).toEqual([ti]);
  await refresh();
  expect((await k.catalog.seasonItems(viewer, ti, 2))[0]?.name).toBe("Return");
});
