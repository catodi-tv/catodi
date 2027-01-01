// video.reports (products/video/reports/spec.md, architecture §12 "Playback reports"): the stable report schema, the
// admin routes over reports, the diagnosis and the self-test matrix. Wave 3 contract (W3.1); W3.6 builds them.
import { Decision, DeviceProfile, Reason } from "@catodi/playback-decision";
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, cid, id, json, Platform, page, pageQuery, time } from "../core/common.ts";
import { Stream } from "../core/files.ts";
import { PlayerEvent } from "./playback.ts";

const tags = ["playback-reports"];

export const ReportTrigger = z
  .enum(["tap", "job-failed", "player-error", "stall", "fallback"])
  .openapi("ReportTrigger", {
    description:
      "tap: someone pressed Report a problem; stall: over 5 s; fallback: direct play to transcode, or hardware to CPU.",
  });

export const ReportState = z.enum(["kept", "sent", "resolved"]).openapi("ReportState", {
  description: "kept: a trigger fired, nobody sent it; sent: a person tapped; resolved: an admin closed it.",
});

export const ReportCapture = z
  .object({
    jobId: id("jb"),
    attempt: z.int().min(1),
    argv: z.array(z.string()).openapi({ description: "Redacted: `/s/…` paths and tokens masked." }),
    exitCode: z.int().nullable(),
    signal: z.string().nullable(),
    stderrTail: z.string().openapi({ description: "Last 200 lines, at most 64 KB, redacted." }),
    durationMs: z.int().min(0),
  })
  .openapi("ReportCapture");

/** A player error as the player gave it: our code, the native domain and code under it, and its text. */
const PlayerError = z.object({
  code: z.string().openapi({ description: "Ours: `player.native`, `media.<n>`, `hls.<details>`." }),
  domain: z.string().nullable().openapi({
    description:
      "The native error domain (`AVFoundationErrorDomain`, `PlaybackException`, `MediaError`, `hls.js`); null when the player names none.",
  }),
  nativeCode: z
    .string()
    .nullable()
    .openapi({ description: "The code in that domain (`-11828`, `2004`, `4`, `fragLoadError`)." }),
  message: z.string(),
});

export const PlaybackReport = z
  .object({
    id: id("rp"),
    sessionId: id("ps"),
    state: ReportState,
    triggers: z.array(ReportTrigger).min(1).openapi({ description: "Every trigger that fired, first first." }),
    createdAt: time(),
    sentAt: time().nullable(),
    resolvedAt: time().nullable(),
    resolution: z.string().nullable(),
    person: z.object({ id: id("us"), name: z.string() }),
    note: z.string().nullable(),
    client: z.object({
      appVersion: z.string(),
      appBuild: z.string().nullable().openapi({
        description: "The exact build that played: native build number or web bundle commit; null from older apps.",
      }),
      platform: Platform,
      deviceName: z.string(),
      model: z.string().nullable(),
      modelYear: z.int().nullable(),
      os: z.string().nullable(),
      network: z.string(),
      bandwidthKbps: z.int().nullable(),
    }),
    deviceProfile: DeviceProfile.clone().openapi({
      description: "As decided on: the client's probes with the quirks applied.",
    }),
    file: z.object({
      itemId: cid("it"),
      copyId: cid("cp"),
      versionId: cid("mf"),
      container: z.string().nullable(),
      sizeBytes: z.int().min(0),
      bitrateKbps: z.int().nullable(),
      durationMs: z.int().nullable(),
      streams: z.array(Stream),
    }),
    decision: Decision,
    worker: z
      .object({
        id: id("wk"),
        name: z.string(),
        host: z.string(),
        backend: z.string(),
        device: z.string().nullable(),
        driver: z.string().nullable(),
        ffmpeg: z.string(),
        selftest: z
          .object({ at: time(), passed: z.int().min(0), failed: z.int().min(0), unsupported: z.int().min(0) })
          .nullable(),
      })
      .nullable()
      .openapi({ description: "null for direct play." }),
    workers: z
      .object({
        fresh: z.int().min(0).openapi({ description: "Workers seen in the last two minutes." }),
        encode: z.array(z.string()),
        tonemap: z.array(z.string()),
        maxHeight: z.int().nullable().openapi({ description: "The real-time cap of a CPU-only household." }),
      })
      .nullable()
      .openapi({ description: "A refused start: what the workers could do when it was decided; null otherwise." }),
    ffmpeg: z.array(ReportCapture).openapi({ description: "One per job attempt that sent a capture." }),
    timings: z.object({
      firstSegmentMs: z.int().nullable().openapi({ description: "Session start to the first segment served." }),
      segmentWaits: z.object({ count: z.int(), p50Ms: z.int(), maxMs: z.int() }),
      stalls: z.array(z.object({ atMs: z.int(), durationMs: z.int() })).max(50),
      seeks: z.int().min(0),
      restarts: z.int().min(0),
      preemptions: z.int().min(0),
      throttles: z.int().min(0),
    }),
    player: z.object({
      errors: z.array(PlayerError).max(20),
      events: z.array(PlayerEvent).max(50).openapi({ description: "The last 50." }),
    }),
    recoveredBy: id("ps").nullable().openapi({
      description:
        "Its worker restarted or went away (`playback.interrupted`) and the player went on by itself: the new session, once it played.",
    }),
    recoveredReport: id("rp").nullable().openapi({
      description:
        "The report of the session in `recoveredBy` when that one was kept too (a trigger or a tap); null: it played on without one.",
    }),
  })
  .openapi("PlaybackReport", { description: "Stable schema (principle 3). Redacted before it is stored." });

/** The list entry: enough to triage without the payload. */
export const ReportSummary = PlaybackReport.pick({
  id: true,
  sessionId: true,
  state: true,
  triggers: true,
  createdAt: true,
  person: true,
  note: true,
  recoveredBy: true,
})
  .extend({
    itemName: z.string(),
    versionId: PlaybackReport.shape.file.shape.versionId.openapi({ description: "The file that played." }),
    platform: Platform,
    mode: Decision.shape.mode,
    errorCode: z.string().nullable().openapi({ description: "The worker's fail code or the player's error code." }),
  })
  .openapi("ReportSummary");

const rp = z.object({ rp: id("rp") });

export const listReports = createRoute({
  method: "get",
  path: "/api/v1/playback-reports",
  operationId: "listPlaybackReports",
  tags,
  summary: "Playback reports, newest first",
  request: {
    query: pageQuery.extend({
      state: z
        .enum(["open", ...ReportState.options])
        .optional()
        .openapi({ description: "`open`: everything not resolved yet (kept and sent). Absent: every report." }),
    }),
  },
  responses: { 200: json(page(ReportSummary), "One page.") },
  ...admin,
});

export const getReport = createRoute({
  method: "get",
  path: "/api/v1/playback-reports/{rp}",
  operationId: "getPlaybackReport",
  tags,
  summary: "One playback report with everything needed to fix it",
  request: { params: rp },
  responses: { 200: json(PlaybackReport, "The report.") },
  ...admin,
});

export const resolveReport = createRoute({
  method: "post",
  path: "/api/v1/playback-reports/{rp}/resolve",
  operationId: "resolvePlaybackReport",
  tags,
  summary: "Close a report, with what was done",
  request: { params: rp, body: body(z.object({ resolution: z.string().trim().min(1).max(2000) })) },
  responses: { 200: json(PlaybackReport, "The resolved report; kept 30 more days.") },
  ...admin,
});

export const Diagnosis = z
  .object({
    deviceProfile: DeviceProfile.clone().openapi({ description: "The profile decided on, with the quirks applied." }),
    quirks: z.array(z.string()).openapi({ description: "Quirks-table entries that applied, by id." }),
    profileSource: z.enum(["sent", "client", "reference"]).openapi({
      description:
        "sent: the profile in the request; client: the newest one a real client of that platform (and model year) reported at a session start, measured by the app; reference: the decision package's vendor-page profile, when no client has played yet.",
    }),
    profileAt: time().nullable().openapi({ description: "client: when that session started; null otherwise." }),
    chosen: Decision,
    versions: z
      .array(z.object({ versionId: cid("mf"), mode: Decision.shape.mode, reasons: z.array(Reason) }))
      .openapi({ description: "How every version of the copy would play, best first." }),
  })
  .openapi("Diagnosis");

export const diagnose = createRoute({
  method: "post",
  path: "/api/v1/playback-diagnoses",
  operationId: "diagnosePlayback",
  tags,
  summary: "How an item would play on a device, and why, without playing it",
  request: {
    body: body(
      z
        .object({
          itemId: cid("it"),
          copyId: cid("cp").optional(),
          deviceProfile: DeviceProfile.optional().openapi({
            description:
              "Absent: the newest profile a client of `platform` (and `modelYear`) reported, else the reference profile.",
          }),
          platform: Platform.optional(),
          modelYear: z.int().optional(),
        })
        .openapi("DiagnosisInput"),
    ),
  },
  responses: { 200: json(Diagnosis, "The decision for each version.") },
  ...admin,
});

export const SelftestRow = z
  .object({
    workerId: id("wk"),
    workerName: z.string(),
    backend: z.string(),
    device: z.string().nullable(),
    at: time().nullable().openapi({ description: "Last run; null: never ran." }),
    cases: z.array(
      z.object({
        id: z.string(),
        outcome: z.enum(["pass", "fail", "unsupported", "skipped"]),
        expected: z.enum(["pass", "unsupported"]),
        ssim: z.number().nullable(),
        speed: z.number().nullable(),
        code: z.string().nullable(),
      }),
    ),
  })
  .openapi("SelftestRow");

export const listSelftests = createRoute({
  method: "get",
  path: "/api/v1/playback/selftests",
  operationId: "listSelftests",
  tags,
  summary: "The self-test matrix: every worker's last golden-set run against the expected results",
  responses: { 200: json(z.object({ items: z.array(SelftestRow) }), "One row per registered worker.") },
  ...admin,
});
