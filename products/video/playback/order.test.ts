// The claim tiers of a file's bulk analysis on a real schema (order.ts): Continue watching, Recently added, the first
// two episodes of a season, the rest; and the queue claims them in that order.
import { afterAll, expect, test } from "bun:test";
import { mediaFile } from "@catodi/files";
import { person } from "@catodi/identity";
import { catalogueId, keys } from "@catodi/ids";
import { createJobs } from "@catodi/jobs";
import { createLogger } from "@catodi/kernel";
import { createEvents } from "@catodi/kernel/events";
import { profile, subtitleMode } from "@catodi/profiles";
import { eq, sql } from "drizzle-orm";
import { videoKit } from "../catalog/testkit.ts";
import { playState } from "../state/schema.ts";
import { analysisPriority, RECENT_MS, TIER } from "./order.ts";

const k = await videoKit({ schema: { person, profile, subtitleMode, playState } });
afterAll(() => k.close());

k.write(
  "it/Il Padrino (1972) [tmdbid-238]/Il.Padrino.1972.mkv",
  "it/Matrix (1999) [tmdbid-603]/Matrix.1999.mkv",
  ...[1, 2, 3, 4, 5].map((n) => `it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E0${n}.mkv`),
);
const lib = await k.library("it", "it");
await k.scan(lib.id);
await k.refreshAll();
const viewer = await k.catalog.viewer(k.me());
const eps = (await k.catalog.seasonItems(viewer, catalogueId("ti", keys.tmdb("tv", 1668)), 1)).filter(
  (e) => e.available,
);
const fileOf = async (itemId: string) => {
  const [v] = await k.files.versionsOf([itemId]);
  if (!v) throw new Error(`fixture: ${itemId} has no file`);
  return v.id;
};
if (eps.length !== 5) throw new Error("fixture: the episodes are not placed");
const e3 = eps[2]?.id as string;
const [f1, f2, f3, f4, f5] = await Promise.all(eps.map((e) => fileOf(e.id)));
const godfather = await fileOf(catalogueId("it", keys.tmdb("movie", 238)));
const matrix = await fileOf(catalogueId("it", keys.tmdb("movie", 603)));
const now = Date.parse("2026-11-27T10:00:00Z");
const old = new Date(now - 2 * RECENT_MS);
await k.db.db.update(mediaFile).set({ mtime: old });
await k.db.db
  .update(mediaFile)
  .set({ mtime: new Date(now - 3600_000) })
  .where(eq(mediaFile.id, matrix));
const me = k.me();
await k.db.db.insert(person).values({ id: me.person.id, name: "Me", language: "it", createdAt: new Date() });
await k.db.db.insert(profile).values({
  id: k.profile.id,
  personId: me.person.id,
  name: "Me",
  audioLanguages: ["it"],
  subtitleLanguages: [],
  subtitleMode: "foreign",
  chips: [],
  createdAt: new Date(),
});
// E3 watched: E4 is next in Continue watching. The Godfather is half watched.
await k.db.db.insert(playState).values([
  { profileId: k.profile.id, itemId: e3, watched: true, updatedAt: new Date() },
  {
    profileId: k.profile.id,
    itemId: catalogueId("it", keys.tmdb("movie", 238)),
    positionMs: 600_000,
    updatedAt: new Date(),
  },
]);

test("tiers: next and half-watched, then recently added, then the first two episodes, then the rest", async () => {
  const all = [f1, f2, f3, f4, f5, godfather, matrix] as string[];
  const p = await analysisPriority(k.db, all, now);
  expect(Object.fromEntries(all.map((f) => [f, p.get(f)]))).toEqual({
    [f1 as string]: TIER.firstEpisodes,
    [f2 as string]: TIER.firstEpisodes,
    [f3 as string]: TIER.rest,
    [f4 as string]: TIER.watching,
    [f5 as string]: TIER.rest,
    [godfather]: TIER.watching,
    [matrix]: TIER.recent,
  });
  expect(await analysisPriority(k.db, [], now)).toEqual(new Map());
  // Without Continue watching (video.markers): the next episode and the half-watched film fall to their own tier.
  const q = await analysisPriority(k.db, [f4, godfather] as string[], now, { watching: false });
  expect([q.get(f4 as string), q.get(godfather)]).toEqual([TIER.rest, TIER.rest]);
});

test("the queue claims a job's own priority before its kind's, and a hurried job before both", async () => {
  const log = createLogger("error", () => {});
  let clock = now;
  const jobs = createJobs({
    db: k.db,
    events: createEvents({ db: k.db, log, now: () => clock }),
    log,
    kinds: new Map([
      ["transcode.keyframes", { concurrency: Number.POSITIVE_INFINITY, priority: 2 }],
      ["transcode.probe", { concurrency: Number.POSITIVE_INFINITY, priority: 1 }],
    ]),
    now: () => clock,
  });
  const p = await analysisPriority(k.db, [f1, f3, f4, matrix] as string[], now);
  for (const f of [f3, f1, matrix, f4] as string[]) {
    clock += 1;
    await jobs.enqueue("transcode.keyframes", null, { dedupeKey: f, priority: p.get(f) });
  }
  clock += 1;
  await jobs.enqueue("transcode.keyframes", null, { dedupeKey: "kind-default" });
  clock += 1;
  await jobs.enqueue("transcode.probe", null, { dedupeKey: "probe" });
  expect(await jobs.hurry([f3 as string])).toBe(1);
  clock += 1;
  const order: (string | null | undefined)[] = [];
  for (let c = await jobs.claim({ kinds: ["transcode.keyframes", "transcode.probe"], by: "w" }); c; ) {
    order.push((await jobs.row(c.id))?.dedupeKey ?? null);
    c = await jobs.claim({ kinds: ["transcode.keyframes", "transcode.probe"], by: "w" });
  }
  // Continue watching ranks like the kind (2), so age decides between them.
  expect(order).toEqual([f3, "probe", f4, "kind-default", matrix, f1]);
});

test("play state has an index that starts with the item: the tiers ask it per file, across profiles", async () => {
  // The primary key starts with the profile, so without it every file queued would scan all of play_state.
  const rows = await k.db.db.execute<{ indexdef: string }>(
    sql`select indexdef from pg_indexes where tablename = 'play_state' and schemaname = current_schema()`,
  );
  expect(rows.some((r) => /\(item_id\)/.test(r.indexdef))).toBe(true);
});
