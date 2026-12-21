// core/files (core/files/spec.md): libraries (M1), then the scanner, versions, duplicates and trash (M2).
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, cid, id, json, lang, MCP_EXEMPT, noContent, page, pageQuery, time } from "./common.ts";

const tags = ["libraries"];

export const Folder = z
  .object({
    path: z.string(),
    language: lang().nullable().openapi({ description: "Guessed from the folder name; null when unsure." }),
    libraryId: id("lb").nullable().openapi({ description: "The library that holds it already." }),
  })
  .openapi("Folder");

export const LibraryInput = z
  .object({ name: z.string().trim().min(1).max(40), language: lang().nullable(), paths: z.array(z.string()).min(1) })
  .openapi("LibraryInput");

export const Library = LibraryInput.extend({ id: id("lb"), createdAt: time() }).openapi("Library");

export const FolderSpace = z
  .array(
    z.object({
      libraryId: id("lb"),
      path: z.string(),
      freeBytes: z.number().min(0),
      totalBytes: z.number().min(0),
    }),
  )
  .openapi({ description: "Free space on the disk of each media folder; a folder that cannot be read is left out." });

export const Suggestion = LibraryInput.extend({
  kind: z
    .enum(["movies", "tv"])
    .nullable()
    .openapi({ description: "From a parent folder's name (movies, filme, tv, serien…); null when unknown." }),
}).openapi("Suggestion", {
  description:
    "A library to offer: language folders of the same kind and language across roots, grouped (movies-nas/de + movies-one18T/de). The name is unique; clients may show their own words for the kind.",
});

/** The picker's data: the folders, and the libraries suggested from those no library holds yet. */
export const Folders = z.object({ items: z.array(Folder), suggestions: z.array(Suggestion) }).openapi("Folders");

const lb = z.object({ lb: id("lb") });

export const listLibraries = createRoute({
  method: "get",
  path: "/api/v1/libraries",
  operationId: "listLibraries",
  tags,
  summary: "Every library with its folders and content language",
  responses: { 200: json(z.object({ items: z.array(Library) }), "The libraries, by name.") },
  ...admin,
});

export const listFolders = createRoute({
  method: "get",
  path: "/api/v1/libraries/folders",
  operationId: "listFolders",
  tags,
  summary: "Folders under the media root with their guessed language, and the suggested libraries",
  responses: { 200: json(Folders, "The folders and suggestions.") },
  ...admin,
});

export const createLibrary = createRoute({
  method: "post",
  path: "/api/v1/libraries",
  operationId: "createLibrary",
  tags,
  summary: "Add a library",
  request: { body: body(LibraryInput) },
  responses: { 201: json(Library, "The new library.") },
  ...admin,
});

export const updateLibrary = createRoute({
  method: "patch",
  path: "/api/v1/libraries/{lb}",
  operationId: "updateLibrary",
  tags,
  summary: "Rename a library, or change its language or folders",
  request: { params: lb, body: body(LibraryInput.partial()) },
  responses: { 200: json(Library, "The library after the change.") },
  ...admin,
});

export const deleteLibrary = createRoute({
  method: "delete",
  path: "/api/v1/libraries/{lb}",
  operationId: "deleteLibrary",
  tags,
  summary: "Remove a library from Catodi; never touches files",
  request: { params: lb },
  responses: noContent("Removed."),
  ...admin,
});

// --- M2: scanner, versions, duplicates, trash ---------------------------------------------------------------------

export const Hdr = z
  .enum(["sdr", "hdr10", "hdr10plus", "hlg", "dv"])
  .openapi("Hdr", { description: "dv: Dolby Vision, with its profile in dvProfile." });

export const Stream = z
  .object({
    index: z.int().min(0).openapi({ description: "Position in the file; sidecars count on after the embedded ones." }),
    kind: z.enum(["video", "audio", "subtitle"]),
    codec: z.string().openapi({ example: "hevc" }),
    language: lang().nullable().openapi({ description: "BCP 47 base code; null when untagged or unknown." }),
    title: z.string().nullable(),
    default: z.boolean(),
    forced: z.boolean(),
    hearingImpaired: z.boolean(),
    channels: z.int().nullable().openapi({ description: "Audio only." }),
    width: z.int().nullable(),
    height: z.int().nullable(),
    hdr: Hdr.nullable().openapi({ description: "Video only." }),
    dvProfile: z.int().nullable(),
    dvCompat: z
      .int()
      .nullish()
      .openapi({ description: "Dolby Vision base-layer compatibility id: 1 HDR10 (8.1), 2 SDR (8.2), 4 HLG (8.4)." }),
    codecTag: z.string().nullish().openapi({ description: "Video sample entry (hvc1, hev1); null in Matroska." }),
    bitDepth: z.int().nullable(),
    profile: z.string().nullable().openapi({ description: "Codec profile as the probe names it, e.g. Main 10." }),
    level: z.number().nullable().openapi({ description: "Codec level as coded: H.264 5.1 is 51, HEVC 5.1 is 153." }),
    interlaced: z.boolean(),
    external: z.boolean().openapi({ description: "A sidecar subtitle file next to the video." }),
    sidecar: z.string().optional().openapi({
      description:
        "A sidecar's path relative to the video's folder (`Film.en.srt`, `Subs/2_English.srt`); admins only on the title pages.",
    }),
  })
  .openapi("Stream");

/** One physical file (architecture §5: a Version). */
export const MediaVersion = z
  .object({
    id: cid("mf"),
    libraryId: id("lb"),
    itemId: cid("it").nullable().openapi({ description: "null until the matcher has placed the file." }),
    path: z.string().openapi({ description: "Relative to its library folder." }),
    folder: z.string().nullable().openapi({
      description:
        "Its library folder relative to the media root (`movies/it`); null when no folder holds it any more.",
    }),
    size: z.int().min(0),
    container: z.string().nullable().openapi({ example: "matroska" }),
    durationMs: z.int().min(0).nullable(),
    bitrateKbps: z.int().min(0).nullable(),
    edition: z.string().nullable().openapi({ example: "Director's Cut" }),
    streams: z.array(Stream),
    missingSince: time().nullable().openapi({ description: "Gone from disk since then; dropped after 30 days." }),
    addedAt: time(),
  })
  .openapi("MediaVersion");

export const ScanSummary = z
  .object({
    libraryId: id("lb"),
    state: z.enum(["never", "queued", "running", "done", "failed"]),
    jobId: id("jb").nullable(),
    startedAt: time().nullable(),
    finishedAt: time().nullable(),
    files: z.int().min(0).openapi({ description: "Video files seen in the last finished scan." }),
    added: z.int().min(0),
    changed: z.int().min(0),
    moved: z.int().min(0).openapi({ description: "Kept their ID across a rename or move (L1 or L2)." }),
    missing: z.int().min(0).openapi({ description: "Missing now, within the 30-day grace." }),
    removed: z.int().min(0).openapi({ description: "Dropped after the grace." }),
    unreadable: z.int().min(0),
    skipped: z.int().min(0).openapi({
      description:
        "Files and folders the last finished scan could not read (no permission and the like) and skipped; the server log names each with its error code. Rows under a skipped folder keep their state.",
    }),
    error: z.string().nullable().openapi({ description: "An error code when the scan failed." }),
    progress: z
      .object({ done: z.int().min(0), total: z.int().min(0) })
      .nullable()
      .openapi({ description: "Files reconciled of all found, while running; null otherwise." }),
  })
  .openapi("ScanSummary");

export const DuplicateClass = z.enum(["true-duplicate", "version", "possible-mismatch"]).openapi("DuplicateClass", {
  description:
    "true-duplicate: byte-identical (same fp_quick, other inode); version: same item and edition, overlapping languages, other encode; possible-mismatch: same fingerprint on different items.",
});

export const Duplicate = z
  .object({
    class: DuplicateClass,
    a: MediaVersion,
    b: MediaVersion,
    action: z.enum(["trash", "keep-decision", "review"]),
  })
  .openapi("Duplicate");

const lbParam = z.object({ lb: id("lb") });
const mf = z.object({ mf: cid("mf") });

export const startScan = createRoute({
  method: "post",
  path: "/api/v1/libraries/{lb}/scans",
  operationId: "startScan",
  tags,
  summary: "Scan a library now (a job; a running scan is returned instead of a second one)",
  request: { params: lbParam },
  responses: { 202: json(ScanSummary, "The queued or running scan.") },
  ...admin,
});

export const getLibraryScan = createRoute({
  method: "get",
  path: "/api/v1/libraries/{lb}/scan",
  operationId: "getLibraryScan",
  tags,
  summary: "The library's running or last scan",
  request: { params: lbParam },
  responses: { 200: json(ScanSummary, "The scan.") },
  ...admin,
});

export const listDuplicates = createRoute({
  method: "get",
  path: "/api/v1/libraries/{lb}/duplicates",
  operationId: "listDuplicates",
  tags,
  summary: "Duplicate pairs in a library, by class; hardlinks, copies, editions and dismissed pairs are left out",
  request: { params: lbParam, query: z.object({ class: DuplicateClass.optional() }) },
  responses: { 200: json(z.object({ items: z.array(Duplicate) }), "At most 500 pairs, true duplicates first.") },
  ...admin,
});

export const dismissDuplicate = createRoute({
  method: "post",
  path: "/api/v1/duplicates/dismiss",
  operationId: "dismissDuplicate",
  tags,
  summary: "Keep both files of a pair; the pair is not reported again",
  request: { body: body(z.object({ a: cid("mf"), b: cid("mf") })) },
  responses: noContent("Dismissed."),
  ...admin,
});

export const trashVersion = createRoute({
  method: "post",
  path: "/api/v1/versions/{mf}/trash",
  operationId: "trashVersion",
  tags,
  summary: "Move a file into its library's .catodi-trash folder (never a delete)",
  request: { params: mf },
  responses: noContent("Moved to the trash."),
  ...admin,
});

// --- Trash (W4.1 contract; W4.8 mounts and builds it, core/files/spec.md "Trash") ----------------------------------

export const TrashEntry = z
  .object({
    id: cid("mf"),
    libraryId: id("lb"),
    path: z
      .string()
      .openapi({ description: "Where it was, relative to its library folder; restore puts it back there." }),
    size: z.int().min(0),
    titleId: cid("ti").nullable(),
    name: z.string().nullable().openapi({ description: "The title (and episode) it was a version of." }),
    trashedAt: time(),
    purgeAt: time().openapi({ description: "trashedAt + 30 days: the daily purge deletes it after this." }),
  })
  .openapi("TrashEntry");

export const listTrash = createRoute({
  method: "get",
  path: "/api/v1/trash",
  operationId: "listTrash",
  tags,
  summary: "Files in the trash, the next to be purged first",
  request: { query: pageQuery.extend({ library: id("lb").optional() }) },
  responses: { 200: json(page(TrashEntry), "A page.") },
  ...admin,
});

export const restoreTrash = createRoute({
  method: "post",
  path: "/api/v1/trash/{mf}/restore",
  operationId: "restoreTrash",
  tags,
  summary: "Put a trashed file back where it was; it keeps its ID and its item",
  description: "files.restore-conflict (409) when something else now sits at that path.",
  request: { params: mf },
  responses: noContent("Restored."),
  ...admin,
});

export const purgeTrash = createRoute({
  method: "delete",
  path: "/api/v1/trash/{mf}",
  operationId: "purgeTrash",
  tags,
  summary: "Delete a trashed file for good now, instead of after 30 days",
  request: { params: mf },
  responses: noContent("Deleted."),
  ...admin,
  [MCP_EXEMPT]: "Agents only ever trash (architecture §7); deleting a file for good is a person's choice in the app.",
});
