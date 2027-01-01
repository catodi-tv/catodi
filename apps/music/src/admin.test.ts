import { expect, test } from "bun:test";
import { ago, healthLines, jobName, progressText, splitJobs, tidyJobs } from "./admin.ts";

test("progress reads as done of total; none without a total", () => {
  expect(progressText({ done: 1204, total: 1880 }, "en")).toBe("1,204 of 1,880");
  expect(progressText({ done: 0, total: 0 }, "en")).toBeNull();
  expect(progressText(null, "en")).toBeNull();
});

test("when a job started: now, minutes, hours, then the date", () => {
  const now = Date.parse("2026-11-26T12:00:00.000Z");
  expect(ago(null, now, "en")).toBe("—");
  expect(ago("2026-11-26T11:59:40.000Z", now, "en")).toBe("just now");
  expect(ago("2026-11-26T11:48:00.000Z", now, "en")).toBe("12 min ago");
  expect(ago("2026-11-26T09:00:00.000Z", now, "en")).toBe("3 h ago");
  expect(ago("2026-11-20T09:00:00.000Z", now, "en")).toBe(
    new Date("2026-11-20T09:00:00.000Z").toLocaleDateString("en"),
  );
});

test("job names come from the language files; unknown kinds show as they are", () => {
  expect(jobName("audit.prune", "de")).toBe("Aufräumen");
  expect(jobName("music.podcasts.refresh", "en")).toContain("podcasts");
  expect(jobName("library.scan", "it")).toBe("Scansione di una libreria");
  expect(jobName("x.thing", "en")).toBe("x.thing");
});

test("the job list keeps open and failed jobs and the newest finished one per kind", () => {
  const j = (kind: string, state: string, n: number) => ({ kind, state, n });
  const out = tidyJobs([
    j("a", "done", 1),
    j("a", "done", 2),
    j("a", "running", 3),
    j("b", "failed", 4),
    j("b", "done", 5),
  ]);
  expect(out.map((x) => x.n)).toEqual([1, 3, 4, 5]);
  expect(jobName("music.enrich", "en")).not.toBe("music.enrich");
});

test("tasks split into what comes up, soonest first and one of a kind, and what runs or ended", () => {
  const job = (id: string, kind: string, state: string, hour = 0) => ({
    id,
    kind,
    state,
    runAt: new Date(Date.UTC(2027, 0, 1, hour)).toISOString(),
  });
  const { coming, recent } = splitJobs([
    job("a", "backup.nightly", "queued", 4),
    job("b", "music.scan", "done"),
    job("c", "music.enrich", "queued", 9),
    job("d", "music.enrich", "queued", 2),
    job("e", "music.scan", "done"),
    job("f", "music.loudness", "running"),
  ]);
  expect(coming.map((j) => j.id)).toEqual(["d", "a"]);
  expect(recent.map((j) => j.id)).toEqual(["f", "b"]);
});

test("a health issue names its file, its album's folder or its playlist", () => {
  const issue = (kind: string, paths: string[], detail: string[] = []) =>
    healthLines({ id: "x", kind, albumId: null, detail, files: paths.map((path) => ({ path })) });
  expect(issue("untagged", ["a/1.flac"], ["title"])).toEqual({ title: "a/1.flac", codes: ["title"], lines: [] });
  expect(issue("missing-art", ["a/b/1.flac", "a/b/cd2/2.flac"])).toEqual({
    title: "a/b",
    codes: [],
    lines: ["1.flac", "cd2/2.flac"],
  });
  expect(issue("missing-art", ["a/1.flac", "b/2.flac"])).toEqual({ title: "a/1.flac", codes: [], lines: ["b/2.flac"] });
  expect(issue("missing-art", ["1.flac"])).toEqual({ title: "1.flac", codes: [], lines: [] });
  expect(issue("duplicate", ["a/1.flac", "b/1.flac"], ["same-audio"]).lines).toEqual(["b/1.flac"]);
  expect(issue("playlist-entry", [], ["lists/road.m3u", "x.mp3"])).toEqual({
    title: "lists/road.m3u",
    codes: [],
    lines: ["x.mp3"],
  });
});
