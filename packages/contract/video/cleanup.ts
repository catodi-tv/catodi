// video.cleanup (products/video/cleanup/spec.md): what an admin does with the files of a title or a library: delete
// into the trash, rename, tidy names, move, restore, delete for good. Every change is planned first, and only the
// plan the person saw is carried out.
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, cid, id, json, page, pageQuery, time } from "../core/common.ts";

const tags = ["library files"];

export const FileAction = z.enum(["trash", "rename", "tidy", "move", "restore", "purge"]).openapi("FileAction", {
  description:
    "trash: into the trash for 30 days. rename: one file, or a title's folder. tidy: Catodi's own clean names. move: to another library or folder, on another disk by copying. restore: back from the trash. purge: a trashed file for good, at once.",
});

export const FileChange = z
  .strictObject({
    action: FileAction,
    file: cid("mf").optional().openapi({ description: "One file. Or title (with season), or library (tidy only)." }),
    title: cid("ti").optional(),
    season: z.int().min(0).optional(),
    library: id("lb").optional().openapi({
      description: "tidy: every title in it. With title: only the title's files in this library.",
    }),
    name: z.string().trim().min(1).max(200).optional().openapi({
      description: "rename: the new name of the file (its ending stays) or of the title's folder.",
      example: "Paper Lanterns (2019)",
    }),
    toLibrary: id("lb").optional().openapi({ description: "move: the library it goes to (may be the same one)." }),
    toFolder: z.string().min(1).max(1000).optional().openapi({
      description:
        "move: one of that library's folders, or a folder below one (made when missing), as an absolute path. Absent: its folder on the file's disk, else its first.",
    }),
    keepWanted: z.boolean().optional().openapi({
      description:
        "trash: the request service goes on looking for it and may download it again. Absent: it stops looking.",
    }),
  })
  .openapi("FileChange");

export const FilePlan = z
  .object({
    id: z.string().openapi({ description: "Names this exact plan; startFileChange takes it." }),
    files: z.int().min(0).openapi({ description: "Files that change." }),
    bytes: z.int().min(0),
    skipped: z.int().min(0).openapi({ description: "tidy: files whose names fit already." }),
    problems: z.int().min(0).openapi({ description: "Files that stay as they are, each with its code." }),
    code: z.string().nullable().openapi({
      description: "Why nothing of it can be done now (files.read-only, files.no-space and the like).",
    }),
    items: z.array(
      z.object({
        file: cid("mf"),
        from: z.string().openapi({
          description: "Relative to the media folder, as every path of a change.",
        }),
        to: z.string().nullable().openapi({ description: "null: into the trash, or deleted for good." }),
        bytes: z.int().min(0),
        code: z.string().nullable(),
      }),
    ),
    nextCursor: z.string().nullable(),
    copies: z.int().min(0).openapi({ description: "Files that go to another disk, so they are copied first." }),
    freeBytes: z.int().min(0).nullable().openapi({ description: "Free on the disk they go to; null: no copies." }),
    linked: z.int().min(0).openapi({
      description: "trash: files with a second name on the disk (hardlinks): deleting them frees no space.",
    }),
    service: z.enum(["told", "cannot"]).nullable().openapi({
      description:
        "Whether the request service that fills the library learns of the change. cannot: update it, or it may download again what it misses. null: none does.",
    }),
  })
  .openapi("FilePlan");

export const FileChangeState = z
  .object({
    id: id("jb"),
    action: FileAction,
    title: cid("ti").nullable(),
    library: id("lb").nullable(),
    name: z.string().openapi({ description: "The title, library or file it is about." }),
    state: z.enum(["queued", "running", "done", "failed", "cancelled"]),
    progress: z.number().min(0).max(1),
    done: z.int().min(0),
    total: z.int().min(0),
    failed: z.int().min(0),
    failures: z.array(z.object({ path: z.string(), code: z.string() })).openapi({ description: "The first 50." }),
    code: z.string().nullable().openapi({ description: "failed: why, as an error code." }),
    createdAt: time(),
  })
  .openapi("FileChangeState");

export const TitleFiles = z
  .object({
    title: cid("ti"),
    name: z.string(),
    kind: z.enum(["movie", "series"]),
    seasons: z.array(z.int().min(0)),
    trashed: z.int().min(0),
    folders: z.array(
      z.object({
        library: id("lb"),
        libraryName: z.string(),
        root: z.string().openapi({ description: "The library folder, absolute." }),
        folder: z.string().nullable().openapi({
          description: "The title's own folder there, relative to it; null: its files lie among others.",
        }),
        writable: z.boolean(),
        files: z.array(
          z.object({
            id: cid("mf"),
            path: z.string().openapi({ description: "Relative to the library folder." }),
            size: z.int().min(0),
            season: z.int().min(0).nullable(),
            episode: z.int().min(0).nullable(),
          }),
        ),
      }),
    ),
  })
  .openapi("TitleFiles");

export const TrashTitle = z
  .object({
    title: cid("ti").nullable(),
    file: cid("mf").nullable().openapi({ description: "Set when the file belongs to no title." }),
    name: z.string().openapi({ description: "The title, or the file's name." }),
    files: z.int().min(1),
    bytes: z.int().min(0),
    trashedAt: time().openapi({ description: "The file trashed first." }),
    purgeAt: time(),
  })
  .openapi("TrashTitle");

const ti = z.object({ ti: cid("ti") });

export const getTitleFiles = createRoute({
  method: "get",
  path: "/api/v1/titles/{ti}/files",
  operationId: "getTitleFiles",
  tags,
  summary: "A title's files with where they lie, per library folder",
  request: { params: ti },
  responses: { 200: json(TitleFiles, "Its present files.") },
  ...admin,
});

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

export const listTrashTitles = createRoute({
  method: "get",
  path: "/api/v1/trash/titles",
  operationId: "listTrashTitles",
  tags,
  summary: "The trash by title, the next to be purged first",
  request: { query: pageQuery },
  responses: { 200: json(page(TrashTitle), "A page.") },
  ...admin,
});
