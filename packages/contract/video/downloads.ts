// video.downloads (products/video/downloads/spec.md, W5.5 mounts these): offline downloads made with a preset.
// Offline play state needs no route of its own: the app queues PUT /api/v1/me/play-states/{it} with `at`.
import { createRoute, z } from "@hono/zod-openapi";
import { body, cid, id, json, lang, noContent, time } from "../core/common.ts";

const tags = ["downloads"];

/**
 * The presets (no setting, principle 2), in the order the app offers them. `original` is the file itself; the others
 * are one prepared H.264/AAC MP4: `lower` keeps the version's lines at a bitrate that suits them, `hd` is 720 lines,
 * `sd` 480.
 */
export const PresetId = z.enum(["original", "lower", "hd", "sd"]).openapi("DownloadPreset");
export type PresetId = z.infer<typeof PresetId>;
export type Target = { height: number; videoKbps: number; audioKbps: number };

/** What a prepared preset encodes to for a version with `height` lines (unknown: taken as 1080). */
export function target(preset: Exclude<PresetId, "original">, height: number | null): Target {
  if (preset === "hd") return { height: 720, videoKbps: 3000, audioKbps: 160 };
  if (preset === "sd") return { height: 480, videoKbps: 1200, audioKbps: 128 };
  const h = height ?? 1080;
  return { height: h, videoKbps: h > 1440 ? 16000 : h > 800 ? 8000 : h > 576 ? 3000 : 1200, audioKbps: 192 };
}

/**
 * What a version is, for its presets: lines, bitrate (else size over duration), size, duration, and whether its
 * picture is one every offline player plays (H.264, 8-bit SDR, progressive).
 */
export type Source = {
  height: number | null;
  kbps: number | null;
  bytes: number;
  durationMs: number | null;
  everywhere: boolean;
};

/**
 * Whether a preset makes sense for a version: `lower` when it saves a quarter or more of the bitrate, or when the
 * picture is one a phone may not play and no HD re-encodes it (720 lines or fewer: an AVI's MPEG-4 Part 2 offered only
 * Original, AND-7); `hd` and `sd` only when they have fewer lines than the version.
 */
export function offered(preset: PresetId, s: Source): boolean {
  if (preset === "original") return true;
  const t = target(preset, s.height);
  if (preset === "lower")
    return (!s.everywhere && (s.height ?? 0) <= 720) || s.kbps === null || s.kbps > 1.25 * (t.videoKbps + t.audioKbps);
  return s.height === null || s.height > t.height;
}

/**
 * What a prepared preset encodes a version to with `audioTracks` AAC tracks: `target`, but never above the source's own
 * bitrate, so no preset is bigger than Original (owner, 13 Dec 2026: `lower`, then `hd` and `sd` too). The probe names no bitrate per
 * stream, so the cap works on the whole: each audio track at most half the source's share per track, the video the
 * rest, at most its fixed target.
 */
export function encodeTarget(preset: Exclude<PresetId, "original">, s: Source, audioTracks: number): Target {
  const t = target(preset, s.height);
  if (s.kbps === null) return t;
  const n = Math.max(1, audioTracks);
  const audioKbps = Math.min(t.audioKbps, Math.floor(s.kbps / (2 * n)));
  return { ...t, audioKbps, videoKbps: Math.min(t.videoKbps, s.kbps - audioKbps * n) };
}

/**
 * Estimated bytes of a version in a preset with `audioTracks` AAC tracks: the file's size for `original`; for the
 * others the `encodeTarget` bitrates over the duration, capped at the file when its bitrate is known (no preset is bigger
 * than Original). Null without a duration.
 */
export function estimateBytes(preset: PresetId, s: Source, audioTracks: number): number | null {
  if (preset === "original") return s.bytes;
  if (!s.durationMs) return null;
  const t = encodeTarget(preset, s, audioTracks);
  const kbps = t.videoKbps + t.audioKbps * audioTracks;
  const bytes = Math.ceil((kbps * s.durationMs) / 8);
  // Never more than the file when its bitrate capped the encode (its rounded kbit/s can overshoot by a few KB).
  return s.kbps === null ? bytes : Math.min(s.bytes || bytes, bytes);
}

export const DownloadState = z
  .enum(["queued", "preparing", "ready", "failed"])
  .openapi("DownloadState", { description: "original is ready at once." });

export const DownloadInput = z
  .object({
    items: z
      .array(cid("it"))
      .min(1)
      .max(40)
      .openapi({ description: "A movie, an episode, or a season's episodes the app listed (one download each)." }),
    copyId: cid("cp").optional().openapi({
      description:
        "Only with one item (with several the call is refused: server.invalid-input); without it the player screen's default copy.",
    }),
    preset: PresetId,
    audio: z.array(lang()).min(1).max(4).openapi({
      description: "Audio languages, first is the default track. Not for original (the file has its own).",
    }),
    subtitles: z.array(lang()).max(4).default([]).openapi({ description: "Text subtitles as WebVTT files." }),
  })
  .openapi("DownloadInput");

export const Download = z
  .object({
    id: id("dl"),
    itemId: cid("it"),
    copyId: cid("cp"),
    versionId: cid("mf"),
    preset: PresetId,
    state: DownloadState,
    progress: z.number().min(0).max(1).nullable().openapi({ description: "While preparing." }),
    queuePosition: z.int().min(1).nullable().openapi({ description: "While queued." }),
    error: z
      .enum(["source-missing", "prepare-failed", "too-large"])
      .nullable()
      .openapi({ description: "Why it failed; retry is the same POST." }),
    file: z
      .object({
        url: z.string().openapi({ description: "/api/v1/downloads/{dl}/file; ranges, ETag, If-Range." }),
        bytes: z.int().min(0),
        etag: z.string(),
        container: z.string().openapi({ description: "mp4 for the prepared presets; the file's own for original." }),
      })
      .nullable()
      .openapi({ description: "Once ready." }),
    audio: z.array(z.object({ lang: lang().nullable(), default: z.boolean() })),
    subtitles: z.array(
      z.object({
        lang: lang().nullable(),
        forced: z.boolean(),
        url: z.string().openapi({ description: "/api/v1/downloads/{dl}/subtitles/{n}.vtt" }),
      }),
    ),
    estimateBytes: z.int().min(0).nullable(),
    createdAt: time(),
    expiresAt: time().nullable().openapi({ description: "7 days after the last file request; null for original." }),
  })
  .openapi("Download");

const dl = z.object({ dl: id("dl") });

export const createDownloads = createRoute({
  method: "post",
  path: "/api/v1/downloads",
  operationId: "createDownloads",
  tags,
  summary: "Ask for downloads (the download flag); identical asks share one prepared file",
  description:
    "Per item: the copy, its best version, one audio track per language the copy has (languages it lacks are " +
    "skipped; none left is download.no-audio). Asking again for the same item, preset and languages returns the same download.",
  request: { body: body(DownloadInput) },
  responses: { 201: json(z.object({ items: z.array(Download) }), "One download per item, in the order asked.") },
});

export const DownloadOption = z
  .object({
    preset: PresetId,
    bytes: z.int().min(0).nullable().openapi({
      description:
        "Estimated size over every item: the files for original, else bitrate × duration with one sound track.",
    }),
  })
  .openapi("DownloadOption");

export const downloadOptions = createRoute({
  method: "get",
  path: "/api/v1/downloads/options",
  operationId: "getDownloadOptions",
  tags,
  summary: "The presets that make sense for these items, in the order to offer them, with estimated sizes",
  description:
    "lower only when it saves a quarter of the bitrate, hd and sd only below the version's lines (for at least one item).",
  request: {
    query: z.object({
      items: z
        .string()
        .regex(/^it_[0-9a-hjkmnp-tv-z]{16}(,it_[0-9a-hjkmnp-tv-z]{16}){0,39}$/)
        .openapi({ description: "Up to 40 item IDs, comma-separated, as POST takes them." }),
      copyId: cid("cp")
        .optional()
        .openapi({ description: "Only with one item; with several the call is refused (server.invalid-input)." }),
    }),
  },
  responses: {
    200: json(
      z.object({
        options: z.array(DownloadOption),
        subtitles: z.array(lang()).openapi({
          description: "Languages of the text subtitles a download can take (image subtitles never), over every item.",
        }),
      }),
      "The presets and subtitle languages to offer.",
    ),
  },
});

export const listDownloads = createRoute({
  method: "get",
  path: "/api/v1/downloads",
  operationId: "listDownloads",
  tags,
  summary: "Your downloads, newest first",
  request: { query: z.object({ itemId: cid("it").optional() }) },
  responses: { 200: json(z.object({ items: z.array(Download) }), "Your downloads.") },
});

export const getDownload = createRoute({
  method: "get",
  path: "/api/v1/downloads/{dl}",
  operationId: "getDownload",
  tags,
  summary: "One of your downloads",
  request: { params: dl },
  responses: { 200: json(Download, "The download.") },
});

export const downloadFile = createRoute({
  method: "get",
  path: "/api/v1/downloads/{dl}/file",
  operationId: "downloadFile",
  tags,
  summary: "The file, with range requests (RFC 9110); access is checked again on every request",
  request: { params: dl },
  responses: {
    200: { description: "The whole file.", content: { "application/octet-stream": { schema: z.any() } } },
    206: { description: "A range.", content: { "application/octet-stream": { schema: z.any() } } },
  },
});

export const downloadSubtitle = createRoute({
  method: "get",
  path: "/api/v1/downloads/{dl}/subtitles/{n}",
  operationId: "downloadSubtitle",
  tags,
  summary: "One WebVTT subtitle of a ready download",
  request: { params: z.object({ dl: id("dl"), n: z.string().regex(/^\d{1,2}\.vtt$/) }) },
  responses: { 200: { description: "WebVTT.", content: { "text/vtt": { schema: z.string() } } } },
});

export const deleteDownload = createRoute({
  method: "delete",
  path: "/api/v1/downloads/{dl}",
  operationId: "deleteDownload",
  tags,
  summary: "Forget a download (the app calls it once the file is saved, or to cancel)",
  request: { params: dl },
  responses: noContent("Gone; the prepared file goes once nobody holds it."),
});
