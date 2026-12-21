// video.markers against a real Postgres schema (spec.md, Tests): generated episode audio with a shared intro after
// cold opens of different lengths and shared credits, hashed in process with packages/fingerprint, as a worker's
// job result. Markers land within 2 s; a film and an episode alone in its season get none.
import { afterAll, expect, test } from "bun:test";
import { mediaChapter, mediaFile } from "@catodi/files";
import { fingerprint, RATE } from "@catodi/fingerprint";
import { music } from "@catodi/fingerprint/testkit";
import { catalogueId, keys } from "@catodi/ids";
import { createJobs, job } from "@catodi/jobs";
import { createLogger } from "@catodi/kernel";
import { createEvents } from "@catodi/kernel/events";
import { type FingerprintResult, fingerprintWindows } from "@catodi/transcode";
import { eq } from "drizzle-orm";
import { videoKit } from "../catalog/testkit.ts";
import { chapterMarkers, createMarkers, FINGERPRINT, WINDOWS } from "./markers.ts";
import { audioFingerprint, marker, markerKind } from "./schema.ts";

const k = await videoKit({ schema: { audioFingerprint, marker, markerKind } });
afterAll(() => k.close());

k.write(
  "it/Il Padrino (1972) [tmdbid-238]/Il.Padrino.1972.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E02.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E03.mkv",
  "it/Grand Voyage (1999) [tvdbid-900101]/Season 1/Grand.Voyage.S01E01.mkv",
);
const lib = await k.library("it", "it");
await k.scan(lib.id);
await k.refreshAll();
const viewer = await k.catalog.viewer(k.me());
const friends = (await k.catalog.seasonItems(viewer, catalogueId("ti", keys.tmdb("tv", 1668)), 1)).filter(
  (e) => e.available,
);
const [op] = (await k.catalog.seasonItems(viewer, catalogueId("ti", keys.tmdb("tv", 30001)), 1)).filter(
  (e) => e.available,
);
const film = catalogueId("it", keys.tmdb("movie", 238));
const fileOf = async (itemId: string) => {
  const [v] = await k.files.versionsOf([itemId]);
  if (!v) throw new Error(`fixture: ${itemId} has no file`);
  return v.id;
};
if (friends.length !== 3 || !op) throw new Error("fixture: the episodes are not placed");
const eps = await Promise.all(friends.map((e) => fileOf(e.id)));
const [e1, e2, e3] = eps as [string, string, string];
const single = await fileOf(op.id);
const movie = await fileOf(film);
for (const id of [...eps, single, movie]) {
  await k.streams(id, ["it"]);
  await k.db.db.update(mediaFile).set({ probedAt: new Date() }).where(eq(mediaFile.id, id));
}

const log = createLogger("error", () => {});
const events = createEvents({ db: k.db, log });
const jobs = createJobs({ db: k.db, events, log, kinds: new Map([[FINGERPRINT, {}]]) });
const m = createMarkers({ db: k.db, jobs });

// Episode audio: cold open, the 40 s intro, a body, the 30 s credits; the worker hashes 90 s of head, 60 s of tail.
const INTRO = music(100, 40);
const CREDITS = music(200, 30);
const HEAD_S = 90;
const TAIL_S = 60;
function result(cold: number, seed: number, withIntro = true): FingerprintResult {
  return hashed([music(seed, cold), ...(withIntro ? [INTRO] : []), music(seed + 1, 120), CREDITS], HEAD_S, TAIL_S);
}
/** The job's result for an episode made of `parts`, with the worker's windows. */
function hashed(parts: Int16Array[], headS: number, tailS: number): FingerprintResult {
  const pcm = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    pcm.set(p, at);
    at += p.length;
  }
  const w = fingerprintWindows(pcm.length / RATE, headS, tailS);
  const tailFrom = Math.round(w.tailFromS * RATE);
  return {
    head: fingerprint(pcm.subarray(0, Math.round(w.headS * RATE))),
    tail: fingerprint(pcm.subarray(tailFrom)),
    tailStartMs: Math.round((tailFrom / RATE) * 1000),
    durationMs: Math.round((pcm.length / RATE) * 1000),
  };
}
const durationS = (cold: number, withIntro = true) => cold + (withIntro ? 40 : 0) + 120 + 30;

/** Runs the queued fingerprint job of a file as a worker would: claim, complete with the result (or fail). The scan
 *  queues every job in the same millisecond and ids within one millisecond sort at random, so the job goes to the
 *  front of the queue first. */
async function work(fileId: string, r: FingerprintResult | "fail") {
  const [row] = await k.db.db.select().from(job).where(eq(job.dedupeKey, fileId));
  if (!row) throw new Error(`no job for ${fileId}`);
  await jobs.runNow(row.id);
  const c = await jobs.claim({ kinds: [FINGERPRINT], by: "wk_test" });
  expect(c?.id).toBe(row.id);
  if (r === "fail") await jobs.fail(row.id, row.attempt + 1, { code: "fingerprint.unreadable", retryable: false });
  else await jobs.complete(row.id, row.attempt + 1, r);
  await m.jobFinished(row.id);
}
const near = (ms: number | undefined, s: number) => expect(Math.abs((ms ?? -1e9) - s * 1000)).toBeLessThan(2000);

test("a scan queues a fingerprint for every episode file with audio, once, and none for the film", async () => {
  expect(await m.scan()).toEqual({ queued: 4 });
  const rows = await k.db.db.select().from(job).where(eq(job.kind, FINGERPRINT));
  expect(rows.map((r) => r.dedupeKey).sort()).toEqual([...eps, single].sort());
  expect(rows[0]?.payload).toMatchObject({ kind: "fingerprint", track: 0, ...WINDOWS });
  // Queued jobs are deduplicated per file.
  await m.scan();
  expect((await k.db.db.select().from(job).where(eq(job.kind, FINGERPRINT))).length).toBe(4);
});

test("the first episode alone gets no markers; the second brings both their intro and credits within 2 s", async () => {
  await work(e1, result(7.3, 10));
  expect(await m.forVersion(e1)).toEqual([]);
  await work(e2, result(21.77, 20));
  for (const [id, cold] of [
    [e1, 7.3],
    [e2, 21.77],
  ] as const) {
    const ms = await m.forVersion(id);
    expect(ms.map((x) => x.kind)).toEqual(["intro", "credits"]);
    expect(ms.every((x) => x.source === "fingerprint")).toBe(true);
    near(ms[0]?.startMs, cold);
    near(ms[0]?.endMs, cold + 40);
    near(ms[1]?.startMs, durationS(cold) - 30);
    near(ms[1]?.endMs, durationS(cold));
  }
});

test("an episode without the intro (a cold open into the story) still gets its credits, but no intro", async () => {
  await work(e3, result(5, 30, false));
  const ms = await m.forVersion(e3);
  expect(ms.map((x) => x.kind)).toEqual(["credits"]);
  near(ms[0]?.startMs, durationS(5, false) - 30);
});

test("an episode alone in its season and a failed job get none; the failure is not queued again", async () => {
  await work(single, "fail");
  expect(await m.forVersion(single)).toEqual([]);
  expect(await m.forVersion(movie)).toEqual([]);
  expect(await m.scan()).toEqual({ queued: 0 });
  const status = await m.ofItem(op?.id ?? "");
  expect(status).toEqual([{ versionId: single, path: expect.any(String), fingerprint: "failed", markers: [] }]);
  expect((await m.ofItem(film))[0]?.fingerprint).toBe("none");
  expect((await m.ofItem(friends[0]?.id ?? ""))[0]?.markers.length).toBe(2);
});

test("the same head twice (a duplicate episode) is longer than an intro and gives none; credits stay", async () => {
  const head = fingerprint(music(5, 300));
  await k.db.db.update(audioFingerprint).set({ head }).where(eq(audioFingerprint.fileId, e1));
  await k.db.db.update(audioFingerprint).set({ head: [] }).where(eq(audioFingerprint.fileId, e3));
  // e2's job comes back with the same head (jobFinished stores the job's result).
  const [row] = await k.db.db.select().from(job).where(eq(job.dedupeKey, e2));
  await k.db.db
    .update(job)
    .set({ result: { ...(row?.result as FingerprintResult), head } })
    .where(eq(job.id, row?.id ?? ""));
  await m.jobFinished(row?.id ?? "");
  expect((await m.forVersion(e2)).map((x) => x.kind)).toEqual(["credits"]);
});

test("a trashed file's fingerprint and markers are dropped by the next scan", async () => {
  await k.db.db.update(mediaFile).set({ trashedAt: new Date() }).where(eq(mediaFile.id, e3));
  await m.scan();
  expect(await k.db.db.select().from(audioFingerprint).where(eq(audioFingerprint.fileId, e3))).toEqual([]);
  expect(await m.forVersion(e3)).toEqual([]);
});

test("a short episode (3.5 min, intro shorter than credits) keeps intro and credits apart", async () => {
  // With the scan's 300 s head and 180 s tail, an unclamped head would hold the 40 s credits too and win over the
  // 20 s intro; the windows stop at half the episode.
  const intro = music(300, 20);
  const credits = music(400, 40);
  const ep = (cold: number, seed: number) =>
    hashed([music(seed, cold), intro, music(seed + 1, 150), credits], WINDOWS.headS, WINDOWS.tailS);
  for (const [id, cold, seed] of [
    [e1, 5, 50],
    [e2, 9, 60],
  ] as const) {
    const [row] = await k.db.db.select().from(job).where(eq(job.dedupeKey, id));
    await k.db.db
      .update(job)
      .set({ result: ep(cold, seed) })
      .where(eq(job.id, row?.id ?? ""));
    await m.jobFinished(row?.id ?? "");
  }
  for (const [id, cold] of [
    [e1, 5],
    [e2, 9],
  ] as const) {
    const ms = await m.forVersion(id);
    expect(ms.map((x) => x.kind)).toEqual(["intro", "credits"]);
    near(ms[0]?.startMs, cold);
    near(ms[0]?.endMs, cold + 20);
    near(ms[1]?.startMs, cold + 170);
    near(ms[1]?.endMs, cold + 210);
  }
});

test("a 20 min episode with a 4 min cold open: the scan's windows still hold the intro and the credits", async () => {
  // The intro ends at 4:50, inside the 300 s head; the credits start 40 s before the end, inside the 180 s tail.
  const intro = music(500, 40);
  const credits = music(600, 30);
  const ep = (cold: number, seed: number) =>
    hashed(
      [music(seed, cold), intro, music(seed + 1, 900), credits, music(seed + 2, 10)],
      WINDOWS.headS,
      WINDOWS.tailS,
    );
  for (const [id, cold, seed] of [
    [e1, 250, 70],
    [e2, 238, 80],
  ] as const) {
    const [row] = await k.db.db.select().from(job).where(eq(job.dedupeKey, id));
    await k.db.db
      .update(job)
      .set({ result: ep(cold, seed) })
      .where(eq(job.id, row?.id ?? ""));
    await m.jobFinished(row?.id ?? "");
  }
  for (const [id, cold] of [
    [e1, 250],
    [e2, 238],
  ] as const) {
    const ms = await m.forVersion(id);
    expect(ms.map((x) => x.kind)).toEqual(["intro", "credits"]);
    near(ms[0]?.startMs, cold);
    near(ms[0]?.endMs, cold + 40);
    near(ms[1]?.startMs, cold + 940);
    near(ms[1]?.endMs, cold + 970);
  }
}, 60_000);

test("chapters named opening or ending become skip points: whole names only, an intro under 4 minutes", () => {
  const c = (title: string, startMs: number, endMs: number) => ({ title, startMs, endMs });
  expect(
    chapterMarkers([c("Opening 2", 0, 90_000), c("Part A", 90_000, 600_000), c("Ending", 600_000, 690_000)]),
  ).toEqual([
    { kind: "intro", startMs: 0, endMs: 90_000, source: "chapter" },
    { kind: "credits", startMs: 600_000, endMs: 690_000, source: "chapter" },
  ]);
  expect(chapterMarkers([c("Vorspann", 5000, 60_000), c("Abspann", 70_000, 80_000)]).map((m) => m.kind)).toEqual([
    "intro",
    "credits",
  ]);
  // "Introduction to the Don" is a scene; a 10 minute "Intro" is the cold open; "Chapter 1" says nothing.
  expect(
    chapterMarkers([c("Introduction to the Don", 0, 60_000), c("Intro", 60_000, 700_000), c("Chapter 1", 0, 9)]),
  ).toEqual([]);
  expect(chapterMarkers([])).toEqual([]);
});

test("a file's own chapters are stored in order, serve as chapters and win over a fingerprint for the kind they name", async () => {
  const fp = await m.forVersion(e2);
  expect(fp.some((x) => x.kind === "intro" && x.source === "fingerprint")).toBe(true);
  expect(await m.chapters(e2)).toEqual([]);
  await k.db.db.insert(mediaChapter).values([
    { fileId: e2, idx: 1, startMs: 80_000, endMs: 3_000_000, title: "Episode" },
    { fileId: e2, idx: 0, startMs: 0, endMs: 80_000, title: "Opening" },
  ]);
  expect(await m.chapters(e2)).toEqual([
    { startMs: 0, endMs: 80_000, title: "Opening" },
    { startMs: 80_000, endMs: 3_000_000, title: "Episode" },
  ]);
  const after = await m.forVersion(e2);
  expect(after.filter((x) => x.kind === "intro")).toEqual([
    { kind: "intro", startMs: 0, endMs: 80_000, source: "chapter" },
  ]);
  // The credits kind has no named chapter: the fingerprint's stays.
  expect(after.filter((x) => x.kind === "credits").map((x) => x.source)).toEqual(
    fp.filter((x) => x.kind === "credits").map((x) => x.source),
  );
  // A film's chapters need no fingerprint.
  await k.db.db.insert(mediaChapter).values({ fileId: movie, idx: 0, startMs: 0, endMs: 5000, title: "Credits" });
  expect(await m.forVersion(movie)).toEqual([{ kind: "credits", startMs: 0, endMs: 5000, source: "chapter" }]);
});

test("fingerprints of one season finishing at once store each file's markers without a duplicate key", async () => {
  // Staging, 28 Nov 2026: concurrent hooks both re-detected a sibling without markers; both deletes saw nothing and
  // the second insert hit marker_pkey.
  const ids = await Promise.all(
    [e1, e2].map(async (id) => (await k.db.db.select().from(job).where(eq(job.dedupeKey, id)))[0]?.id ?? ""),
  );
  for (let i = 0; i < 5; i++) {
    await k.db.db.delete(marker);
    await Promise.all([...ids, ...ids].map((id) => m.jobFinished(id)));
  }
  expect((await m.forVersion(e1)).map((x) => x.kind)).toEqual(["intro", "credits"]);
}, 60_000);
