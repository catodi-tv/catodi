// core/backup admin routes (core/backup spec): the backups in the folder and "back up now", for the admin page and MCP.
// The schedule and how many to keep are settings (`backup.every`, `backup.keep`), changed through the settings routes.
import { createRoute, z } from "@hono/zod-openapi";
import { admin, id, json, time } from "./common.ts";

export const BackupFile = z
  .object({
    name: z.string().openapi({ example: "catodi-20261127-031500.dump" }),
    kind: z
      .enum(["bundle", "dump"])
      .openapi({ description: "bundle: the household data (.json); dump: the database (.dump)." }),
    bytes: z.int().min(0),
    at: time(),
  })
  .openapi("BackupFile");

export const Backups = z
  .object({
    folder: z.string(),
    every: z.enum(["daily", "weekly"]),
    keep: z.int().min(1),
    files: z.array(BackupFile).openapi({ description: "Newest first." }),
  })
  .openapi("Backups");

export const listBackups = createRoute({
  method: "get",
  path: "/api/v1/backups",
  operationId: "listBackups",
  tags: ["backups"],
  summary: "The backup folder, the schedule, how many are kept, and the backups in it",
  responses: { 200: json(Backups, "Newest first.") },
  ...admin,
});

export const runBackup = createRoute({
  method: "post",
  path: "/api/v1/backups",
  operationId: "runBackup",
  tags: ["backups"],
  summary: "Back up now (the nightly backup as a job); a running one is returned instead of a second",
  responses: { 202: json(z.object({ jobId: id("jb") }), "The job; follow it with listJobs.") },
  ...admin,
});
