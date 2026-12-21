import { expect, test } from "bun:test";
import { bytesText, failureReason, jobLine, jobName, restoreCommand, spaceLine, spaceLow } from "./admin.ts";

const NOW = Date.parse("2026-11-27T12:00:00.000Z");
const job = (o: Partial<Parameters<typeof jobLine>[0]>) => ({
  state: "running",
  error: null,
  progress: null,
  startedAt: "2026-11-27T11:48:00.000Z",
  ...o,
});

test("jobs have plain names; an unknown kind shows as it is", () => {
  expect(jobName("transcode.probe", "en")).toBe("Reading a video file");
  expect(jobName("backup.nightly", "de")).toBe("Sicherung");
  expect(jobName("transcode.frame", "en")).toBe("Picture for Continue watching");
  expect(jobName("markers.scan", "en")).toBe("Finding intros and credits");
  expect(jobName("files.scan-all", "en")).toBe("Scanning a library");
  expect(jobName("x.thing", "en")).toBe("x.thing");
});

test("a job line: progress and start while running, the reason when failed", () => {
  expect(jobLine(job({ progress: { done: 120, total: 480 } }), NOW, "en")).toBe("120 of 480 · Started 12 min ago");
  expect(jobLine(job({ state: "failed", error: "backup.dump-failed" }), NOW, "en")).toBe(
    "Failed: backup.dump-failed · Started 12 min ago",
  );
  expect(jobLine(job({ state: "failed", error: "errorGeneric" }), NOW, "en")).toContain("Something went wrong");
  expect(jobLine(job({ state: "queued", startedAt: null }), NOW, "en")).toBe("");
  expect(failureReason(null, "en")).toBeNull();
});

test("free space reads in decimal units and warns below 5 % (or 20 GB on a big disk)", () => {
  expect(bytesText(1_200_000_000)).toBe("1.2 GB");
  expect(bytesText(4e12)).toBe("4.0 TB");
  expect(bytesText(48_213)).toBe("48 kB");
  expect(spaceLine({ freeBytes: 1.2e12, totalBytes: 4e12 }, "en")).toBe("1.2 TB free of 4.0 TB");
  expect(spaceLow({ freeBytes: 50e9, totalBytes: 4e12 })).toBe(false);
  expect(spaceLow({ freeBytes: 15e9, totalBytes: 4e12 })).toBe(true);
  expect(spaceLow({ freeBytes: 2e9, totalBytes: 100e9 })).toBe(true);
});

test("the restore commands name the service, the compose file and the backup", () => {
  expect(restoreCommand("catodi", "/data/backups/", "catodi-20261127-031500.dump").split("\n")).toEqual([
    "docker compose stop catodi",
    "docker compose run --rm catodi bun cli.js restore /data/backups/catodi-20261127-031500.dump",
    "docker compose up -d catodi",
  ]);
  expect(restoreCommand("catodi-music", "/data/backups", "x.dump")).toContain(
    "docker compose -f compose.music.yaml run --rm catodi-music bun cli.js restore /data/backups/x.dump",
  );
});
