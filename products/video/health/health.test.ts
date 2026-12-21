// Library health and the trash view on a temp media root with the fake TMDB (spec.md, acceptance W4.8): a removed
// file shows as missing and returns on remount under the same ID; an unreadable file counts; unmatched titles are
// listed; trash then restore on a temp copy keeps the ID and the item.
import { afterAll, expect, test } from "bun:test";
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { health as contract } from "@catodi/contract";
import { mediaFile, mediaStream } from "@catodi/files";
import { job } from "@catodi/jobs";
import { eq } from "drizzle-orm";
import { item, title } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";
import { audioFingerprint } from "../markers/schema.ts";
import { playbackExtract, playbackKeyframes } from "../playback/schema.ts";
import { createHealth, fileRowName, parsedName } from "./health.ts";

const k = await videoKit({ schema: { playbackKeyframes, playbackExtract, audioFingerprint } });
afterAll(() => k.close());
const health = createHealth({ db: k.db, files: k.files, relanguage: (ids) => k.catalog.relanguage(ids) });

const fileAt = async (rel: string) =>
  (
    await k.db.db
      .select()
      .from(mediaFile)
      .where(eq(mediaFile.path, join(k.media, rel)))
  )[0];

test("missing on unmount and back on remount, probe failures, unmatched titles, trash and restore", async () => {
  k.write(
    "movies/The Godfather (1972)/The.Godfather.1972.mkv",
    "movies/disk2/Totally Unknown Film (2003)/Totally.Unknown.Film.2003.mkv",
    "movies/Ziemlich beste Freunde (2011)/Ziemlich beste Freunde 2011.mkv",
  );
  const lb = await k.library("movies", "de");
  await k.scan(lb.id);
  await k.refreshAll();
  const unknown = await fileAt("movies/disk2/Totally Unknown Film (2003)/Totally.Unknown.Film.2003.mkv");
  const godfather = await fileAt("movies/The Godfather (1972)/The.Godfather.1972.mkv");
  const friends = await fileAt("movies/Ziemlich beste Freunde (2011)/Ziemlich beste Freunde 2011.mkv");
  if (!unknown || !godfather || !friends) throw new Error("not scanned");

  let h = await health.library();
  expect(h.libraries).toMatchObject([{ id: lb.id, files: 3, missing: 0, unmatched: 1, probeFailed: 0, trashed: 0 }]);
  expect(h.totals.unmatched).toBe(1);
  expect(h.requestTargets).toEqual([]);
  expect((await health.issues({ kind: "unmatched", limit: 10 })).items).toMatchObject([
    {
      kind: "unmatched",
      libraryId: lb.id,
      fileId: unknown.id,
      path: "disk2/Totally Unknown Film (2003)/Totally.Unknown.Film.2003.mkv",
    },
  ]);

  // The second disk goes away: its file is missing at once; back on remount under the same ID.
  renameSync(join(k.media, "movies/disk2"), join(k.media, "disk2-unmounted"));
  await k.scan(lb.id);
  h = await health.library();
  expect(h.libraries[0]).toMatchObject({ files: 2, missing: 1 });
  expect((await health.issues({ kind: "missing", library: lb.id, limit: 10 })).items).toMatchObject([
    { kind: "missing", fileId: unknown.id, path: "disk2/Totally Unknown Film (2003)/Totally.Unknown.Film.2003.mkv" },
  ]);
  renameSync(join(k.media, "disk2-unmounted"), join(k.media, "movies/disk2"));
  await k.scan(lb.id);
  expect((await health.library()).libraries[0]).toMatchObject({ files: 3, missing: 0 });
  expect((await fileAt("movies/disk2/Totally Unknown Film (2003)/Totally.Unknown.Film.2003.mkv"))?.id).toBe(unknown.id);

  // An unreadable file counts as a probe failure, named by its title.
  await k.db.db.update(mediaFile).set({ probeError: "probe.unreadable" }).where(eq(mediaFile.id, godfather.id));
  expect((await health.library()).libraries[0]?.probeFailed).toBe(1);
  const [pf] = (await health.issues({ kind: "probe-failed", limit: 10 })).items;
  expect(pf).toMatchObject({ fileId: godfather.id, code: "probe.unreadable", name: "The Godfather" });

  // Trash and restore (the media root is a temp folder: these are copies, never the test library).
  await k.files.trash(friends.id, "us_x");
  expect((await health.library()).libraries[0]).toMatchObject({ files: 2, trashed: 1 });
  const t = await health.trash({ limit: 10 });
  expect(t.items).toMatchObject([{ id: friends.id, titleId: expect.any(String), name: "The Intouchables" }]);
  expect(
    existsSync(
      join(k.media, `movies/.catodi-trash/${friends.id}/Ziemlich beste Freunde (2011)/Ziemlich beste Freunde 2011.mkv`),
    ),
  ).toBe(true);
  expect(await k.files.restore(friends.id, "us_x")).toMatchObject({ itemId: friends.itemId });
  expect(await fileAt("movies/Ziemlich beste Freunde (2011)/Ziemlich beste Freunde 2011.mkv")).toMatchObject({
    id: friends.id,
    itemId: friends.itemId,
    trashedAt: null,
  });
  expect((await health.library()).libraries[0]).toMatchObject({ files: 3, trashed: 0 });
  expect(await k.scan(lb.id)).toMatchObject({ placed: 0 });

  // The title goes away while its only file is in the trash: the restored file is placed anew, not left dangling.
  await k.files.trash(friends.id, "us_x");
  const [gone] = await k.db.db
    .select({ titleId: item.titleId })
    .from(item)
    .where(eq(item.id, friends.itemId ?? ""));
  await k.db.db.delete(title).where(eq(title.id, gone?.titleId ?? ""));
  await health.restore(friends.id, "us_x");
  expect((await fileAt("movies/Ziemlich beste Freunde (2011)/Ziemlich beste Freunde 2011.mkv"))?.itemId).toBeNull();
  expect(await k.scan(lb.id)).toMatchObject({ placed: 1 });
  const again = await fileAt("movies/Ziemlich beste Freunde (2011)/Ziemlich beste Freunde 2011.mkv");
  expect(again?.id).toBe(friends.id);
  expect(
    await k.db.db
      .select()
      .from(item)
      .where(eq(item.id, again?.itemId ?? "")),
  ).toHaveLength(1);
});

test("a Blu-ray image says so, unmatched rows show the parsed name, two parts of a film are no duplicate", async () => {
  k.write(
    "w106/The Glow (2013)/The.Glow.2013.MULTi.COMPLETE.BLURAY-NOGRP.iso",
    "w106/Nobody Knows This (2004)/Nobody.Knows.This.2004.1080p.mkv",
    "w106/Totally Unknown Film (2003)/Totally.Unknown.Film.2003.cd1.mkv",
    "w106/Totally Unknown Film (2003)/Totally.Unknown.Film.2003.cd2.mkv",
  );
  const lb = await k.library("w106", "en");
  await k.scan(lb.id);
  const iso = await fileAt("w106/The Glow (2013)/The.Glow.2013.MULTi.COMPLETE.BLURAY-NOGRP.iso");
  await k.db.db
    .update(mediaFile)
    .set({ probeError: "probe.unreadable" })
    .where(eq(mediaFile.id, iso?.id ?? ""));
  const failed = (await health.issues({ kind: "probe-failed", library: lb.id, limit: 10 })).items;
  expect(failed).toMatchObject([{ fileId: iso?.id, code: "probe.bluray-iso", name: "The Glow" }]);
  // One the worker cannot find says so: its kind is not the reason.
  await k.db.db
    .update(mediaFile)
    .set({ probeError: "probe.file-not-found" })
    .where(eq(mediaFile.id, iso?.id ?? ""));
  expect((await health.issues({ kind: "probe-failed", library: lb.id, limit: 10 })).items[0]?.code).toBe(
    "probe.file-not-found",
  );
  const un = (await health.issues({ kind: "unmatched", library: lb.id, limit: 10 })).items;
  expect(un.map((i) => i.name).toSorted()).toEqual([
    "Nobody Knows This (2004)",
    "The Glow (2013)",
    "Totally Unknown Film (2003)",
  ]);
  expect(await k.files.duplicates(lb.id)).toEqual([]);
});

test("analysis: probed, keyframes and thumbnails done of total per library, and the queue line", async () => {
  const files = await k.db.db.select().from(mediaFile).orderBy(mediaFile.path);
  const [a, b, c] = files;
  if (!a || !b || !c) throw new Error("three files expected");
  const before = (await health.library()).analysisQueue;
  const at = new Date();
  // a: probed, 10 minutes, keyframes and sprites done. b: probed, short. c: not probed yet.
  await k.db.db
    .update(mediaFile)
    .set({ probedAt: at, probeError: null, durationMs: 600_000 })
    .where(eq(mediaFile.id, a.id));
  await k.db.db
    .update(mediaFile)
    .set({ probedAt: at, probeError: null, durationMs: 90_000 })
    .where(eq(mediaFile.id, b.id));
  await k.db.db.update(mediaFile).set({ probedAt: null, probeError: null }).where(eq(mediaFile.id, c.id));
  await k.db.db.insert(playbackKeyframes).values({ fileId: a.id, timesMs: [0, 2000] });
  // Sprites want a video stream too.
  await k.db.db.insert(mediaStream).values({ fileId: a.id, index: 0, kind: "video", codec: "h264" });
  const row = { kind: "transcode.trickplay", runAt: at, maxAttempts: 3, createdAt: at };
  await k.db.db.insert(job).values({ ...row, id: "jb_done", state: "done" });
  await k.db.db.insert(job).values([
    { ...row, id: "jb_q", state: "queued" },
    { ...row, id: "jb_r", kind: "transcode.probe", state: "running" },
    { ...row, id: "jb_live", kind: "transcode.live", state: "queued" },
  ]);
  await k.db.db.insert(playbackExtract).values({ fileId: a.id, kind: "trickplay", jobId: "jb_done" });
  const h = await health.library();
  expect(h.libraries[0]?.analysis).toEqual({
    probed: { done: 2, total: 3 },
    keyframes: { done: 1, total: 2 },
    thumbnails: { done: 1, total: 1 },
    fingerprints: { done: 0, total: 0 },
  });
  expect(h.analysisQueue).toEqual({ queued: before.queued + 1, running: before.running + 1 });
  // The household line (Health, the MCP tool): the same numbers summed over the libraries.
  expect(h.thumbnails).toEqual({ done: 1, total: 1 });
});

test("free space per media folder, and 'try reading again' clears the mark and queues a scan", async () => {
  const h = await health.library();
  const lb = h.libraries[0]?.id ?? "";
  expect(h.folders.length).toBeGreaterThan(0);
  expect(h.folders[0]).toMatchObject({ libraryId: lb });
  expect(h.folders[0]?.totalBytes).toBeGreaterThan(0);
  expect(h.folders[0]?.freeBytes).toBeLessThanOrEqual(h.folders[0]?.totalBytes ?? 0);

  const [f] = await k.db.db.select().from(mediaFile).where(eq(mediaFile.libraryId, lb));
  if (!f) throw new Error("a file expected");
  await k.db.db
    .update(mediaFile)
    .set({ probeError: "probe.unreadable", missingSince: null })
    .where(eq(mediaFile.id, f.id));
  const before = (await health.library()).totals.probeFailed;
  expect(before).toBeGreaterThan(0);
  expect(await health.retryUnreadable("us_test")).toBe(before);
  expect((await health.library()).totals.probeFailed).toBe(0);
  expect(await health.retryUnreadable("us_test")).toBe(0);
});

test("fingerprints: probed episode files with audio, done once their fingerprint is stored", async () => {
  k.write("fp/Friends/Season 1/Friends S01E01.mkv", "fp/Friends/Season 1/Friends S01E02.mkv");
  const lb = await k.library("fp", "en");
  await k.scan(lb.id);
  await k.refreshAll();
  const e1 = await fileAt("fp/Friends/Season 1/Friends S01E01.mkv");
  const e2 = await fileAt("fp/Friends/Season 1/Friends S01E02.mkv");
  if (!e1?.itemId || !e2?.itemId) throw new Error("episodes not placed");
  const at = new Date();
  for (const f of [e1, e2]) {
    await k.db.db.update(mediaFile).set({ probedAt: at, probeError: null }).where(eq(mediaFile.id, f.id));
    await k.db.db.insert(mediaStream).values({ fileId: f.id, index: 1, kind: "audio", codec: "aac" });
  }
  const of = async () => (await health.library()).libraries.find((l) => l.id === lb.id)?.analysis.fingerprints;
  expect(await of()).toEqual({ done: 0, total: 2 });
  // A failed fingerprint is stored empty and counts as done too (it is not queued again).
  await k.db.db
    .insert(audioFingerprint)
    .values({ fileId: e1.id, head: [], tail: [], tailStartMs: 0, durationMs: 0, at });
  expect(await of()).toEqual({ done: 1, total: 2 });
});

test("request targets: the last call's result and time survive the contract", async () => {
  const at = "2026-11-28T10:00:00.000Z";
  const withTargets = createHealth({
    db: k.db,
    files: k.files,
    relanguage: async () => {},
    targets: async () => [
      {
        id: "tg_01jdq3m8x2v7c4n6p0r5s9t1w3",
        name: "Radarr",
        enabled: true,
        ok: false,
        code: "request.target-unreachable",
        checkedAt: at,
      },
      { id: "tg_01jdq3m8x2v7c4n6p0r5s9t1w4", name: "Sonarr", enabled: false, ok: null, code: null, checkedAt: null },
    ],
  });
  const h = contract.LibraryHealth.parse(await withTargets.library());
  expect(h.requestTargets).toEqual([
    {
      id: "tg_01jdq3m8x2v7c4n6p0r5s9t1w3",
      name: "Radarr",
      enabled: true,
      ok: false,
      code: "request.target-unreachable",
      checkedAt: at,
    },
    { id: "tg_01jdq3m8x2v7c4n6p0r5s9t1w4", name: "Sonarr", enabled: false, ok: null, code: null, checkedAt: null },
  ]);
});

test("row names: parsed with year and episode, a numbered file takes its folder, never a season or disc folder", () => {
  expect(parsedName("Friends (1994)/Season 01/Friends - S01E01 - Pilot.mkv")).toBe("Friends (1994) S01E01");
  expect(parsedName("Friends (1994)/Season 01/Friends - S01E01 - Pilot.mkv", false)).toBe("Friends (1994)");
  expect(parsedName("Friends/Season 1/01.mkv")).toBe("Friends");
  expect(parsedName("Some Film (2001)/BDMV/STREAM/00001.m2ts")).toBe("Some Film (2001)");
  expect(parsedName("Season 1/S01E01.mkv")).toBe("S01E01");
  expect(parsedName("Monster (2022)/Monster.2022.1080p.mkv")).toBe("Monster (2022)");
});

test("VAPP-32: a file's row numbers its episode as the file does, not as the catalog", () => {
  const ep = { name: "Bleach S02E50", title: "Bleach", episode: true };
  expect(fileRowName(ep, "Bleach/Season 17/Bleach - S17E50 - 0416 - DEATH & STRAWBERRY.mkv")).toBe("Bleach S17E50");
  // A file without numbers keeps the catalog's; a film is its name.
  expect(fileRowName(ep, "Bleach/Extras/Something.mkv")).toBe("Bleach S02E50");
  expect(fileRowName({ name: "Aliens", title: "Aliens", episode: false }, "Aliens (1986)/Aliens.mkv")).toBe("Aliens");
});
