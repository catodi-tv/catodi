// video.health and video.content-reports (products/video/health/spec.md, products/video/reports-content/spec.md):
// library health for admins, and content problems anyone can report. Wave 4 contract (W4.1); W4.8 mounts the routes.
// The trash routes are core.files' (core/files.ts).
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, cid, id, json, page, pageQuery, time } from "../core/common.ts";
import { FolderSpace } from "../core/files.ts";

// --- Library health -----------------------------------------------------------------------------------------------

const Counts = z.object({
  files: z.int().min(0),
  missing: z.int().min(0).openapi({ description: "Files gone from disk, within the 30-day grace." }),
  unmatched: z.int().min(0).openapi({ description: "Titles known by their file name only." }),
  probeFailed: z.int().min(0).openapi({ description: "Files the worker could not read." }),
  duplicates: z.int().min(0).openapi({
    description:
      "Pairs to act on, as listed by listDuplicates (not dismissed): true duplicates (same bytes) and possible mismatches (same bytes on two titles). Versions are counted apart.",
  }),
  versions: z.int().min(0).openapi({
    description: "Movies and episodes with more than one version in the library (another encode: a keep decision).",
  }),
  trashed: z.int().min(0).openapi({ description: "Files in the trash, waiting for the 30-day purge." }),
});

const Progress = z.object({ done: z.int().min(0), total: z.int().min(0) });

export const LibraryHealth = z
  .object({
    libraries: z.array(
      Counts.extend({
        id: id("lb"),
        name: z.string(),
        analysis: z
          .object({
            probed: Progress.openapi({ description: "Files read by the probe, of the files in the library." }),
            keyframes: Progress.openapi({ description: "Probed files whose keyframe index is stored." }),
            thumbnails: Progress.openapi({ description: "Probed files over 5 minutes whose preview sprites exist." }),
            fingerprints: Progress.openapi({
              description: "Probed episode files with audio whose fingerprint (for intro and credits) is stored.",
            }),
          })
          .openapi({ description: "The background analysis of the library's files: done of total per step." }),
        lastScan: z
          .object({
            at: time(),
            state: z.enum(["done", "failed"]),
            code: z.string().nullable(),
            skipped: z
              .int()
              .min(0)
              .openapi({ description: "Unreadable files and folders the scan skipped (server log)." }),
          })
          .nullable(),
      }),
    ),
    totals: Counts,
    thumbnails: Progress.openapi({
      description:
        "Preview thumbnails in the whole household: files that have them, of the files that get them (probed, over 5 minutes, with video). Made in the background while nobody plays.",
    }),
    folders: FolderSpace,
    analysisQueue: z
      .object({ queued: z.int().min(0), running: z.int().min(0) })
      .openapi({ description: "Analysis jobs (probe, keyframes, thumbnails, fingerprints) waiting or running now." }),
    requestTargets: z
      .array(
        z.object({
          id: id("tg"),
          name: z.string(),
          enabled: z.boolean(),
          ok: z
            .boolean()
            .nullable()
            .openapi({ description: "Whether the last call (sync, send or test) worked; null: never called." }),
          code: z.string().nullable(),
          checkedAt: time().nullable().openapi({ description: "When the last call ended." }),
        }),
      )
      .openapi({ description: "Request targets: enabled, whether the last call to each worked, and when." }),
  })
  .openapi("LibraryHealth");

export const HealthIssueKind = z.enum(["missing", "unmatched", "probe-failed"]).openapi("HealthIssueKind");

/** Repackaging a disc image as a normal .mkv file next to it (products/video/health/spec.md, "Disc images"). */
export const DiscRepack = z
  .object({
    state: z.enum(["offer", "read-only", "waiting", "running", "failed", "done"]).openapi({
      description:
        "offer: can be repackaged. read-only: its folder is mounted read-only. waiting: queued, or held back while someone plays. done: the .mkv file lies next to the image, which can go to the trash (startFileChange).",
    }),
    progress: z.number().min(0).max(1).nullable().openapi({ description: "running: the share done." }),
    code: z.string().nullable().openapi({ description: "failed and read-only: why, as an error code." }),
  })
  .openapi("DiscRepack");

export const DiscFilm = z
  .object({
    playlist: z.int().min(0).openapi({ description: "Names the film on the disc; repackDisc takes it." }),
    durationMs: z.int().min(0),
    bytes: z.int().min(0).openapi({ description: "About how large the new file gets." }),
    audio: z
      .array(z.string().nullable())
      .openapi({ description: "Languages of the sound tracks, in the disc's order." }),
    subtitles: z.array(z.string().nullable()),
  })
  .openapi("DiscFilm");

export const HealthIssue = z
  .object({
    kind: HealthIssueKind,
    libraryId: id("lb"),
    fileId: cid("mf").nullable(),
    titleId: cid("ti").nullable(),
    name: z.string().nullable().openapi({ description: "The title's name, when it has one." }),
    path: z.string().openapi({ description: "Relative to its library folder." }),
    since: time(),
    code: z.string().nullable().openapi({ description: "probe-failed: the probe's error code." }),
    disc: DiscRepack.nullable().openapi({ description: "A disc image Catodi can repackage; null for any other row." }),
  })
  .openapi("HealthIssue");

export const getLibraryHealth = createRoute({
  method: "get",
  path: "/api/v1/library-health",
  operationId: "getLibraryHealth",
  tags: ["health"],
  summary: "Counts per library: missing files, unmatched titles, probe failures, duplicates, trash; target health",
  responses: { 200: json(LibraryHealth, "Counted now (one query per kind).") },
  ...admin,
});

export const listHealthIssues = createRoute({
  method: "get",
  path: "/api/v1/library-health/issues",
  operationId: "listHealthIssues",
  tags: ["health"],
  summary: "The files or titles behind one health count, oldest first",
  request: { query: pageQuery.extend({ kind: HealthIssueKind, library: id("lb").optional() }) },
  responses: { 200: json(page(HealthIssue), "A page.") },
  ...admin,
});

const disc = z.object({ mf: cid("mf") });

export const getDiscFilms = createRoute({
  method: "get",
  path: "/api/v1/library-health/discs/{mf}",
  operationId: "getDiscFilms",
  tags: ["health"],
  summary: "The films on a Blu-ray disc image, the longest first: mostly one; several when their lengths are close",
  request: { params: disc },
  responses: { 200: json(z.object({ films: z.array(DiscFilm) }), "Read from the image now.") },
  ...admin,
});

export const repackDisc = createRoute({
  method: "post",
  path: "/api/v1/library-health/discs/{mf}/repack",
  operationId: "repackDisc",
  tags: ["health"],
  summary: "Make an .mkv file from a Blu-ray disc image, next to it and without re-encoding; the image stays",
  request: {
    params: disc,
    body: body(
      z.object({
        playlist: z.int().min(0).optional().openapi({ description: "Needed when the disc has more than one film." }),
      }),
    ),
  },
  responses: { 200: json(DiscRepack, "Queued; one already running stays as it is.") },
  ...admin,
});

export const cancelRepackDisc = createRoute({
  method: "delete",
  path: "/api/v1/library-health/discs/{mf}/repack",
  operationId: "cancelRepackDisc",
  tags: ["health"],
  summary: "Stop repackaging a disc image and delete what was made so far",
  request: { params: disc },
  responses: { 200: json(DiscRepack, "Where it stands now.") },
  ...admin,
});

// --- Content problem reports --------------------------------------------------------------------------------------

const ctags = ["content-reports"];

export const ContentProblem = z
  .enum([
    "wrong-match",
    "wrong-language",
    "bad-subtitles",
    "audio-out-of-sync",
    "bad-quality",
    "missing-episode",
    "other",
  ])
  .openapi("ContentProblem");

export const ContentReport = z
  .object({
    id: id("cr"),
    problem: ContentProblem,
    state: z.enum(["open", "fixed", "wont-fix"]),
    titleId: cid("ti"),
    itemId: cid("it").nullable(),
    copyId: cid("cp").nullable(),
    name: z.string().openapi({ description: "Title name, with season and episode for an episode." }),
    note: z.string().nullable(),
    reporter: z.object({ id: id("us"), name: z.string() }),
    resolution: z.string().nullable().openapi({ description: "What was done; the reporter sees it." }),
    createdAt: time(),
    resolvedAt: time().nullable(),
  })
  .openapi("ContentReport");

export const ContentReportInput = z
  .object({
    titleId: cid("ti"),
    itemId: cid("it").optional().openapi({ description: "An episode or the movie's item; absent: the whole title." }),
    copyId: cid("cp").optional().openapi({ description: "The copy it happened in (language problems)." }),
    problem: ContentProblem,
    note: z.string().trim().max(1000).optional(),
  })
  .openapi("ContentReportInput");

const cr = z.object({ cr: id("cr") });

export const createContentReport = createRoute({
  method: "post",
  path: "/api/v1/content-reports",
  operationId: "createContentReport",
  tags: ctags,
  summary: "Report a problem with a title, episode or copy (wrong match, subtitles, audio out of sync…)",
  description:
    "The same open problem from the same person on the same item answers 200 with that report (note updated). At most 20 open reports per person (content-report.too-many).",
  request: { body: body(ContentReportInput) },
  responses: { 200: json(ContentReport, "Already reported: updated."), 201: json(ContentReport, "Reported.") },
});

export const listMyContentReports = createRoute({
  method: "get",
  path: "/api/v1/me/content-reports",
  operationId: "listMyContentReports",
  tags: ctags,
  summary: "Your own content reports, newest first",
  request: { query: pageQuery },
  responses: { 200: json(page(ContentReport), "A page.") },
});

export const listContentReports = createRoute({
  method: "get",
  path: "/api/v1/content-reports",
  operationId: "listContentReports",
  tags: ctags,
  summary: "Admins: content reports, open first, newest first",
  request: { query: pageQuery.extend({ state: z.enum(["open", "fixed", "wont-fix"]).optional() }) },
  responses: { 200: json(page(ContentReport), "A page.") },
  ...admin,
});

export const resolveContentReport = createRoute({
  method: "post",
  path: "/api/v1/content-reports/{cr}/resolve",
  operationId: "resolveContentReport",
  tags: ctags,
  summary: "Admins: close a content report as fixed or won't fix, with what was done",
  request: {
    params: cr,
    body: body(z.object({ state: z.enum(["fixed", "wont-fix"]), resolution: z.string().trim().min(1).max(1000) })),
  },
  responses: { 200: json(ContentReport, "Closed.") },
  ...admin,
});

export const forgetMissing = createRoute({
  method: "post",
  path: "/api/v1/library-health/forget-missing",
  operationId: "forgetMissing",
  tags: ["health"],
  summary: "Take missing files out of the library now instead of after 30 days",
  description:
    "Only Catodi's entry goes, never a file. A file that is there again stays and comes back with the next scan. Refused while the library folder is unavailable (files.folder-unavailable).",
  request: { body: body(z.object({ files: z.array(cid("mf")).min(1).max(200) })) },
  responses: { 200: json(z.object({ files: z.int().min(0) }), "How many entries went.") },
  ...admin,
});

export const retryUnreadable = createRoute({
  method: "post",
  path: "/api/v1/library-health/retry-unreadable",
  operationId: "retryUnreadable",
  tags: ["health"],
  summary: "Read the unreadable files again (the libraries that have some are scanned)",
  responses: { 200: json(z.object({ files: z.int().min(0) }), "How many files will be read again.") },
  ...admin,
});
