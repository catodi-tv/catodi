// music.cleanup (products/music/cleanup/spec.md): what an admin does with the files of the music library: duplicates,
// a track or an album into the trash, and the trash itself. Every change is planned first, and only the plan the person
// saw is carried out. The same routes as video's (`../video/cleanup.ts`), with music's own shapes.
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, cid, id, json, page, pageQuery, time } from "../core/common.ts";
import { mid } from "./library.ts";

const tags = ["library files"];

export const FileAction = z.enum(["trash", "restore", "purge"]).openapi("MusicFileAction", {
  description:
    "trash: into the trash for 30 days. restore: back from the trash. purge: a trashed file for good, at once.",
});

export const FileChange = z
  .strictObject({
    action: FileAction,
    file: cid("mf").optional().openapi({ description: "One file. Or track, album or duplicates." }),
    track: mid("tr").optional().openapi({ description: "trash: the file of this track." }),
    album: mid("al").optional().openapi({ description: "All of its files." }),
    duplicates: z.string().min(1).max(64).optional().openapi({
      description:
        "trash: the ID of one duplicate issue (listMusicHealthIssues), or all: every group of the same recording. One file of each stays and takes over what hung on the others: playlist entries, likes, ratings, plays, queues.",
    }),
    keep: z.array(cid("mf")).max(5000).optional().openapi({
      description: "With duplicates: files that stay instead of the ones Catodi would keep. Files that differ need it.",
    }),
  })
  .openapi("MusicFileChange");

export const FilePlan = z
  .object({
    id: z.string().openapi({ description: "Names this exact plan; startFileChange takes it." }),
    files: z.int().min(0).openapi({ description: "Files that change." }),
    bytes: z.int().min(0),
    problems: z.int().min(0).openapi({ description: "Files that stay as they are, each with its code." }),
    code: z.string().nullable().openapi({
      description: "Why nothing of it can be done now (files.read-only and the like).",
    }),
    items: z.array(
      z.object({
        file: cid("mf"),
        path: z.string().openapi({ description: "Relative to the media folder." }),
        stays: z.string().nullable().openapi({ description: "duplicates: the path of the file that stays for it." }),
        bytes: z.int().min(0),
        code: z.string().nullable(),
      }),
    ),
    nextCursor: z.string().nullable(),
    linked: z.int().min(0).openapi({
      description: "trash: files with a second name on the disk (hardlinks): deleting them frees no space.",
    }),
    left: z.record(z.enum(["length", "explicit", "version", "library", "edition"]), z.int()).openapi({
      description: "duplicates all: how many groups stay out of it, by how their files differ.",
    }),
  })
  .openapi("MusicFilePlan");

export const FileChangeState = z
  .object({
    id: id("jb"),
    action: FileAction,
    name: z.string().openapi({ description: "The album or file it is about; empty for duplicates." }),
    state: z.enum(["queued", "running", "done", "failed", "cancelled"]),
    progress: z.number().min(0).max(1),
    done: z.int().min(0),
    total: z.int().min(0),
    failed: z.int().min(0),
    failures: z.array(z.object({ path: z.string(), code: z.string() })).openapi({ description: "The first 50." }),
    code: z.string().nullable().openapi({ description: "failed: why, as an error code." }),
    createdAt: time(),
  })
  .openapi("MusicFileChangeState");

export const TrashAlbum = z
  .object({
    album: mid("al").nullable().openapi({ description: "null: one file that belongs to no album any more." }),
    name: z.string().openapi({ description: "The album, or the file's name." }),
    artist: z.string().openapi({ description: "Empty for a compilation." }),
    files: z.array(
      z.object({
        file: cid("mf"),
        title: z.string(),
        path: z.string().openapi({ description: "Where it was, relative to its library folder." }),
        bytes: z.int().min(0),
      }),
    ),
    bytes: z.int().min(0),
    trashedAt: time().openapi({ description: "The file trashed first." }),
    purgeAt: time(),
  })
  .openapi("MusicTrashAlbum");

export const planFileChange = createRoute({
  method: "post",
  path: "/api/v1/library-files/plan",
  operationId: "planFileChange",
  tags,
  summary: "What a change of files would do, file by file; changes nothing",
  request: {
    body: body(
      z.strictObject({
        change: FileChange,
        cursor: z.string().optional(),
        limit: z.int().min(1).max(200).default(50),
      }),
    ),
  },
  responses: { 200: json(FilePlan, "The plan, a page of its files at a time.") },
  ...admin,
});

export const startFileChange = createRoute({
  method: "post",
  path: "/api/v1/library-files/changes",
  operationId: "startFileChange",
  tags,
  summary: "Carry out a plan",
  description:
    "files.plan-changed (409) when it would no longer do exactly what the plan said. Answers when it is done, or after some seconds with the running change.",
  request: { body: body(z.strictObject({ change: FileChange, plan: z.string() })) },
  responses: { 200: json(FileChangeState, "Done, or on its way.") },
  ...admin,
});

export const listFileChanges = createRoute({
  method: "get",
  path: "/api/v1/library-files/changes",
  operationId: "listFileChanges",
  tags,
  summary: "Changes of files under way and the last ones, newest first",
  responses: { 200: json(z.object({ items: z.array(FileChangeState) }), "At most 20.") },
  ...admin,
});

export const cancelFileChange = createRoute({
  method: "delete",
  path: "/api/v1/library-files/changes/{jb}",
  operationId: "cancelFileChange",
  tags,
  summary: "Stop a change; what it did so far stays",
  request: { params: z.object({ jb: id("jb") }) },
  responses: { 200: json(FileChangeState, "Stopped, or how it ended.") },
  ...admin,
});

export const listTrash = createRoute({
  method: "get",
  path: "/api/v1/trash",
  operationId: "listTrash",
  tags,
  summary: "The trash by album, the next to be purged first",
  request: { query: pageQuery },
  responses: { 200: json(page(TrashAlbum), "A page.") },
  ...admin,
});
