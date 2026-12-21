import { expect, test } from "bun:test";
import { ago, jobName, progressText, tidyJobs } from "./admin.ts";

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
