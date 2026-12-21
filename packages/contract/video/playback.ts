// video.playback and video.state (products/video/playback/spec.md, products/video/state/spec.md): playback sessions,
// the player screen, play states, next up and the admin's now playing. Wave 3 contract (W3.1); routes are mounted by
// the module that builds them (named on each route).
import { Decision, DeviceProfile, Reason } from "@catodi/playback-decision";
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, cid, id, json, lang, noContent, Platform, time } from "../core/common.ts";
import { Item } from "./catalog.ts";
import { Image } from "./common.ts";

const tags = ["playback"];

export { Decision, DeviceProfile, Reason };

/** A subtitle choice by language, valid across the copy's versions. */
export const SubtitleChoice = z
  .object({
    lang: lang().nullable().openapi({ description: "null: an untagged track." }),
    forced: z.boolean().default(false),
    hearingImpaired: z.boolean().default(false),
  })
  .openapi("SubtitleChoice");

export const Marker = z
  .object({
    kind: z.enum(["intro", "recap", "credits", "preview"]),
    startMs: z.int().min(0),
    endMs: z.int().min(0),
    source: z.enum(["chapter", "fingerprint"]),
  })
  .openapi("Marker", {
    description:
      "A skippable part of the version being played. video.markers takes intro and credits from the file's chapters named like them (W10.5) and otherwise finds them from audio fingerprints (W6.11); recap and preview have no producer yet.",
  });

export const Chapter = z
  .object({ startMs: z.int().min(0), endMs: z.int().min(0), title: z.string() })
  .openapi("Chapter", { description: "One of the file's own chapters; the title is empty when it has none." });

export const Resume = z
  .object({
    positionMs: z
      .int()
      .min(0)
      .openapi({ description: "Where to start in this version (mapped by fraction across editions)." }),
    startOver: z
      .boolean()
      .openapi({ description: "The runtimes differ by more than 3 minutes (D5): offer start over next to resume." }),
    durationMs: z.int().min(0).nullable().openapi({
      description: "This version's duration, for the time left (the same as Continue watching's); null: unknown.",
    }),
  })
  .openapi("Resume");

// --- Play states (video.state, W3.5) ------------------------------------------------------------------------------

export const PlayState = z
  .object({
    itemId: cid("it"),
    positionMs: z.int().min(0),
    durationMs: z.int().min(0).nullable().openapi({ description: "Of the version last played." }),
    versionId: cid("mf").nullable().openapi({ description: "The file last played; resume maps from it (D5)." }),
    edition: z.string().nullable(),
    audioLang: lang().nullable(),
    subtitle: SubtitleChoice.nullable(),
    watched: z.boolean(),
    playCount: z.int().min(0),
    finishedAt: time().nullable(),
    updatedAt: time(),
  })
  .openapi("PlayState", { description: "One per profile and item, across copies, versions and editions (D5)." });

export const PlayStateInput = z
  .object({
    positionMs: z.int().min(0),
    versionId: cid("mf"),
    audioLang: lang().nullable().optional(),
    subtitle: SubtitleChoice.nullable().optional(),
    at: time()
      .optional()
      .openapi({ description: "When it happened (offline queue); the newer write wins. Absent: now." }),
  })
  .openapi("PlayStateInput");

export const NextUp = z
  .object({
    item: Item,
    titleName: z.string(),
    poster: Image.nullable(),
    reason: z
      .enum(["resume", "next"])
      .openapi({ description: "resume: started, not finished; next: the next episode." }),
    positionMs: z.int().min(0).nullable(),
    durationMs: z.int().min(0).nullable(),
    at: time().openapi({ description: "Last played (resume) or when the previous episode finished (next)." }),
  })
  .openapi("NextUp");

const it = z.object({ it: cid("it") });
const ti = z.object({ ti: cid("ti") });

/** What a detected intro, recap or credits part does (W14.2). */
export const SkipMode = z.enum(["off", "button", "auto", "auto-not-first"]).openapi("SkipMode", {
  description:
    "off: nothing; button: a Skip button; auto: skipped at once; auto-not-first: automatic except in episode 1 of a series.",
});

export const PlaybackSettings = z
  .object({
    intro: SkipMode,
    recap: SkipMode,
    credits: SkipMode,
    autoplayNextSeconds: z.union([z.literal(0), z.literal(5), z.literal(10), z.literal(20)]).openapi({
      description: "The countdown before the next episode starts by itself; 0: off.",
    }),
    stillWatchingAfter: z.union([z.literal(0), z.literal(2), z.literal(3), z.literal(5)]).openapi({
      description: "Ask 'Still watching?' after this many episodes without a key press; 0: never.",
    }),
  })
  .openapi("PlaybackSettings", {
    description:
      "The person's playback behaviour, saved to the account and read by every app (W14.2). Defaults: intro button, recap button, credits button, 10 s, 3 episodes.",
  });

export const getPlaybackSettings = createRoute({
  method: "get",
  path: "/api/v1/me/playback-settings",
  operationId: "getPlaybackSettings",
  tags,
  summary: "Your playback settings (W14.2)",
  responses: { 200: json(PlaybackSettings, "The saved settings, or the defaults.") },
});

export const putPlaybackSettings = createRoute({
  method: "put",
  path: "/api/v1/me/playback-settings",
  operationId: "putPlaybackSettings",
  tags,
  summary: "Change your playback settings (W14.2)",
  request: { body: body(PlaybackSettings.partial()) },
  responses: { 200: json(PlaybackSettings, "The settings after the change; fields left out stay as they were.") },
});

export const getPlayState = createRoute({
  method: "get",
  path: "/api/v1/me/play-states/{it}",
  operationId: "getPlayState",
  tags,
  summary: "The active profile's play state of an item (W3.5)",
  request: { params: it },
  responses: { 200: json(PlayState, "The play state; a never-played item has position 0 and playCount 0.") },
});

export const putPlayState = createRoute({
  method: "put",
  path: "/api/v1/me/play-states/{it}",
  operationId: "putPlayState",
  tags,
  summary: "Save a position, also from the offline queue (W3.5)",
  request: { params: it, body: body(PlayStateInput) },
  responses: { 200: json(PlayState, "The play state after the write (an older `at` leaves it unchanged).") },
});

export const markItemWatched = createRoute({
  method: "post",
  path: "/api/v1/me/play-states/{it}/watched",
  operationId: "markItemWatched",
  tags,
  summary: "Mark an item watched or unwatched (W3.5)",
  request: { params: it, body: body(z.object({ watched: z.boolean() })) },
  responses: { 200: json(PlayState, "The play state after the change.") },
});

export const markTitleWatched = createRoute({
  method: "post",
  path: "/api/v1/me/titles/{ti}/watched",
  operationId: "markTitleWatched",
  tags,
  summary: "Mark a whole title, one season, or a season up to an episode watched or unwatched (W3.5, W7b.1)",
  request: {
    params: ti,
    body: body(
      z.object({
        watched: z.boolean(),
        season: z.int().min(0).optional(),
        upTo: z.int().min(0).optional().openapi({
          description: 'With season: only its episodes numbered up to this one ("Staffel bis hier"). Needs season.',
        }),
      }),
    ),
  },
  responses: { 200: json(z.object({ items: z.int().min(0) }), "How many items changed.") },
});

export const pickTitleVersion = createRoute({
  method: "put",
  path: "/api/v1/me/titles/{ti}/version",
  operationId: "pickTitleVersion",
  tags,
  summary:
    "Remember the version (file) the profile picked for a film on its title page; null goes back to Automatic. Play sends it as `versionId`",
  request: {
    params: ti,
    body: body(z.object({ versionId: cid("mf").nullable().openapi({ description: "null: Automatic." }) })),
  },
  responses: noContent("Remembered."),
});

export const listNextUp = createRoute({
  method: "get",
  path: "/api/v1/me/next-up",
  operationId: "listNextUp",
  tags,
  summary: "Continue watching and next episodes for the active profile, newest first (W3.5)",
  request: { query: z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }) },
  responses: { 200: json(z.object({ items: z.array(NextUp) }), "Resume entries and next episodes.") },
});

export const hideNextUp = createRoute({
  method: "delete",
  path: "/api/v1/me/next-up/{it}",
  operationId: "hideNextUp",
  tags,
  summary:
    '"Aus Weiterschauen entfernen": the item leaves Continue watching and next up; its resume point and watched flag stay, and its next play brings it back (W9.8)',
  request: { params: it },
  responses: noContent("Removed."),
});

// --- The player screen (video.screens, built by W3.5) --------------------------------------------------------------

export const PlayerCopy = z
  .object({
    id: cid("cp"),
    audioLanguage: lang().nullable(),
    edition: z.string().nullable(),
    subtitles: z.array(SubtitleChoice).openapi({ description: "Every subtitle any version of the copy has." }),
  })
  .openapi("PlayerCopy");

export const PlayerScreen = z
  .object({
    item: Item,
    titleName: z.string(),
    copies: z.array(PlayerCopy).openapi({ description: "The language switcher, best first for the profile." }),
    defaults: z
      .object({ copyId: cid("cp"), subtitle: SubtitleChoice.nullable() })
      .openapi({ description: "From track memory, then the profile's languages; forced subtitles always on." }),
    resume: Resume.nullable().openapi({ description: "null: not started, or watched." }),
    markers: z.array(Marker),
    next: Item.nullable().openapi({ description: "The next episode, for autoplay; null for movies and the last one." }),
  })
  .openapi("PlayerScreen");

export const playerScreen = createRoute({
  method: "get",
  path: "/api/v1/screens/player/{it}",
  operationId: "getPlayerScreen",
  tags: ["screens"],
  summary: "Everything the player shows before Play: copies, defaults, resume, markers, next (W3.5)",
  request: {
    params: it,
    query: z.object({
      copyId: cid("cp").optional(),
      copyPick: z.enum(["chosen", "once"]).optional().openapi({
        description:
          "The `copyId` and `copyPick` the start will send (SessionInput): the resume point and markers are those of the file that start plays.",
      }),
    }),
  },
  responses: { 200: json(PlayerScreen, "The screen."), 304: { description: "Not modified (If-None-Match)." } },
});

// --- Playback sessions (video.playback, W3.4) ---------------------------------------------------------------------

export const SessionInput = z
  .object({
    itemId: cid("it"),
    copyId: cid("cp").optional().openapi({
      description:
        "Absent: the player screen's default copy (the person's remembered language first). Present: this copy plays; without `copyPick` the remembered sound still applies inside it when it has that language (a retry).",
    }),
    copyPick: z.enum(["chosen", "once"]).optional().openapi({
      description:
        "With `copyId`, how the person got to it. `chosen`: they picked it (a language row tapped, the player's copy menu): it plays in its own language and becomes the remembered one for the title (an extra or trailer plays it without remembering). `once`: it plays in its own language for this playback and the memory stays (the copy offered on the error screen, a new session of a picked copy). Absent: no pick.",
    }),
    versionId: cid("mf").optional().openapi({
      description:
        "A version of the copy the person picked (the title page's Version row): only that file plays. When it is gone or cannot play on this device, the copy's other versions play as without it and the answer says `versionDropped`.",
    }),
    subtitle: SubtitleChoice.nullable()
      .optional()
      .openapi({ description: "null: off (forced subtitles still play). Absent: the player screen's default." }),
    startMs: z.int().min(0).optional().openapi({ description: "Absent: 0. The player passes the resume position." }),
    audioOffsetMs: z.int().min(-2000).max(2000).optional().openapi({
      description:
        "The person's audio offset for this title on this device (kept on the device), positive plays the sound later. Applied through the stream: a file that would play directly is streamed instead. Absent: 0.",
    }),
    recovers: id("ps").optional().openapi({
      description:
        "The player's own session of this item that broke (a stall, a stream error): its report says this one went on.",
    }),
    deviceProfile: DeviceProfile,
  })
  .openapi("SessionInput");

export const AudioTrack = z
  .object({
    index: z.int().min(0).openapi({ description: "The stream's index in the version (Stream.index)." }),
    language: lang().nullable(),
    codec: z.string(),
    channels: z.int().nullable(),
    title: z.string().nullable(),
    selected: z.boolean(),
  })
  .openapi("AudioTrack");

export const SubtitleTrack = z
  .object({
    index: z.int().min(0),
    language: lang().nullable(),
    title: z.string().nullable(),
    forced: z.boolean(),
    hearingImpaired: z.boolean(),
    image: z.boolean().openapi({ description: "PGS or VobSub: burned in when chosen (a new stream URL)." }),
    url: z.string().nullable().openapi({
      description: "Text tracks: a WebVTT capability URL; null for image tracks or while not extracted yet.",
    }),
    selected: z.boolean(),
  })
  .openapi("SubtitleTrack");

export const Trickplay = z
  .object({
    url: z
      .string()
      .openapi({ description: "Capability URL with `{n}` for the sheet number, e.g. /s/…/sprite_{n}.jpg." }),
    intervalMs: z.int().min(1),
    width: z.int().min(1),
    height: z.int().min(1),
    cols: z.int().min(1),
    rows: z.int().min(1),
    frames: z.int().min(0),
  })
  .openapi("Trickplay");

export const Quality = z
  .object({
    width: z.int().nullable().openapi({ description: "The picture's width now (the stream's, or the file's)." }),
    height: z.int().nullable().openapi({ description: "The picture's height now (the stream's, or the file's)." }),
    bitrateKbps: z.int().nullable().openapi({ description: "Its bitrate: the stream's target, or the file's." }),
    cap: z.int().nullable().openapi({
      description: "The person's cap in force (deviceProfile.maxHeight, a quality class); null: Auto.",
    }),
    sourceWidth: z.int().nullable(),
    sourceHeight: z.int().nullable(),
    original: z.boolean().openapi({
      description:
        "The file's own picture plays without re-encoding on this device: offer Original (a cap of the source's quality class: 2160, 1080, 720 or its height).",
    }),
    steps: z.array(z.object({ height: z.int(), bitrateKbps: z.int() })).openapi({
      description:
        "The lower quality classes (1080, 720, 480 below the source's), with the H.264 bitrate each is encoded at.",
    }),
  })
  .openapi("PlaybackQuality", {
    description:
      "What the Quality menu shows (W12.0). Choosing sends `maxHeight` in POST …/tracks (or deviceProfile.maxHeight on a new session); null there returns to Auto.",
  });

export const PlaybackSession = z
  .object({
    id: id("ps"),
    itemId: cid("it"),
    copyId: cid("cp"),
    versionId: cid("mf"),
    mode: z.enum(["direct-play", "direct-stream", "transcode"]),
    reasons: z.array(Reason).openapi({ description: "Why not direct play; empty for direct play." }),
    url: z.string().openapi({
      description:
        "Capability URL: the file itself (direct play) or `/s/…/master.m3u8`. Never carries a session token.",
    }),
    startMs: z.int().min(0),
    durationMs: z.int().min(0).nullable(),
    audio: z.array(AudioTrack),
    subtitles: z.array(SubtitleTrack),
    markers: z.array(Marker),
    chapters: z.array(Chapter).openapi({ description: "The file's own chapters, in order; ticks on the bar." }),
    trickplay: Trickplay.nullable(),
    audioOffsetMs: z.int().openapi({
      description: "The audio offset the stream carries; 0 when none was asked or nothing can stream (direct play).",
    }),
    quality: Quality,
    heartbeatS: z.int().min(1).openapi({ description: "Send a heartbeat this often while the player is open." }),
    otherVersions: z
      .array(
        z.object({
          id: cid("mf"),
          subtitles: z.array(
            SubtitleTrack.pick({
              index: true,
              language: true,
              title: true,
              forced: true,
              hearingImpaired: true,
              image: true,
            }),
          ),
        }),
      )
      .optional()
      .openapi({
        description:
          "The copy's other files that have subtitles, and theirs (PLAY-11). Picking one starts a new session on that file (`versionId`, `subtitle`) at the position; it may convert. Absent: none.",
      }),
    versionDropped: z.boolean().optional().openapi({
      description:
        "The asked `versionId` is gone or cannot play on this device: another version of the copy plays. The player says so.",
    }),
    subtitleDropped: z.boolean().optional().openapi({
      description:
        "The subtitle burned into this device's last stream of the item never showed a picture: this session plays without it and the title no longer remembers it. The player says so.",
    }),
  })
  .openapi("PlaybackSession");

export const PlayerEvent = z
  .object({
    at: time(),
    kind: z.enum(["play", "pause", "seek", "stall", "stall-end", "track", "quality", "error", "ended", "route"]),
    positionMs: z.int().min(0),
    detail: z
      .string()
      .max(200)
      .optional()
      .openapi({ description: "Error code, new track, quality step, route (external: AirPlay; local); no URLs." }),
  })
  .openapi("PlayerEvent");

export const Heartbeat = z
  .object({
    positionMs: z.int().min(0),
    paused: z.boolean(),
    buffering: z.boolean().default(false),
    events: z
      .array(PlayerEvent)
      .max(50)
      .default([])
      .openapi({ description: "Player events since the last heartbeat." }),
    error: z
      .object({
        code: z.string().max(80),
        message: z.string().max(500),
        domain: z
          .string()
          .max(80)
          .optional()
          .openapi({ description: "The native error domain, e.g. `AVFoundationErrorDomain`." }),
        nativeCode: z.string().max(80).optional().openapi({ description: "The code in that domain, e.g. `-11828`." }),
      })
      .optional()
      .openapi({ description: "A fatal player error: the session's report is kept." }),
  })
  .openapi("PlaybackHeartbeat");

export const HeartbeatAnswer = z
  .object({
    stop: z
      .enum(["admin"])
      .nullable()
      .openapi({ description: "admin: an admin stopped this session; the player closes and says so." }),
    trickplay: Trickplay.nullable().optional().openapi({
      description:
        "The scrubber's frames once they are made (null while not): a session that started without them shows them from here.",
    }),
    subtitles: z
      .array(z.object({ index: z.int().min(0), url: z.string() }))
      .nullable()
      .optional()
      .openapi({
        description:
          "The text subtitles' WebVTT URLs (SubtitleTrack.index and url) once extracted (null while not): a subtitle picked before its file was ready shows from here.",
      }),
  })
  .openapi("PlaybackHeartbeatAnswer");

export const TrackSwitch = z
  .object({
    audio: z.int().min(0).optional().openapi({ description: "An AudioTrack.index of this session's version." }),
    subtitle: z.int().min(0).nullable().optional().openapi({ description: "A SubtitleTrack.index; null: off." }),
    audioOffsetMs: z.int().min(-2000).max(2000).optional().openapi({
      description:
        "The person's audio offset for this title on this device (kept on the device), positive plays the sound later. Applied through the stream: a file that would play directly is streamed instead. Absent: unchanged. A change is a new stream.",
    }),
    maxHeight: z.int().min(144).nullable().optional().openapi({
      description:
        "The Quality choice (W12.0): never a picture taller than this, a taller source is re-encoded; null: back to Auto. Absent: unchanged. A change is a new stream.",
    }),
    positionMs: z.int().min(0),
  })
  .openapi("TrackSwitch");

export const ReportInput = z.object({ note: z.string().trim().max(2000).optional() }).openapi("ReportInput");
export const ReportSent = z
  .object({ reportId: id("rp"), sentTo: z.array(z.string()).openapi({ description: "Admins' display names." }) })
  .openapi("ReportSent");

const ps = z.object({ ps: id("ps") });

export const createSession = createRoute({
  method: "post",
  path: "/api/v1/playback-sessions",
  operationId: "createPlaybackSession",
  tags,
  summary: "Start playing an item: decide, then hand out the stream URL (W3.4)",
  request: { body: body(SessionInput) },
  responses: { 201: json(PlaybackSession, "The session; 422 playback.unsupported carries the reasons.") },
});

// --- Casting (W6.12, D9) ------------------------------------------------------------------------------------------

export const CastInput = SessionInput.omit({ deviceProfile: true }).openapi("CastInput");

export const createCastSession = createRoute({
  method: "post",
  path: "/api/v1/playback-sessions/cast",
  operationId: "createCastSession",
  tags,
  summary: "Start playing an item on a Chromecast: a session for the receiver with short-lived URLs (W6.12)",
  description:
    "The server decides for the Default Media Receiver's formats. The session's URLs open only this session's files, close when it ends (no grace) and expire two hours after its remaining length. The sender heartbeats and ends it like any session.",
  request: { body: body(CastInput) },
  responses: { 201: json(PlaybackSession, "The cast session; 422 playback.unsupported carries the reasons.") },
});

export const heartbeat = createRoute({
  method: "patch",
  path: "/api/v1/playback-sessions/{ps}",
  operationId: "heartbeatPlaybackSession",
  tags,
  summary: "Position, pause and player events; feeds play state, throttle and the report (W3.4)",
  request: { params: ps, body: body(Heartbeat) },
  responses: { 200: json(HeartbeatAnswer, "Whether to stop.") },
});

export const switchTracks = createRoute({
  method: "post",
  path: "/api/v1/playback-sessions/{ps}/tracks",
  operationId: "switchPlaybackTracks",
  tags,
  summary: "Change audio or subtitles; a text subtitle needs no new stream (W3.4)",
  request: { params: ps, body: body(TrackSwitch) },
  responses: { 200: json(PlaybackSession, "The session; `url` changes only when a new stream was needed.") },
});

export const endSession = createRoute({
  method: "delete",
  path: "/api/v1/playback-sessions/{ps}",
  operationId: "endPlaybackSession",
  tags,
  summary: "The player closed; its last position (`positionMs`), else the last heartbeat's, is kept (W3.4)",
  request: {
    params: ps,
    query: z.object({
      positionMs: z.coerce.number().int().min(0).optional().openapi({ description: "Where the player stood." }),
    }),
  },
  responses: noContent("Ended."),
});

export const reportProblem = createRoute({
  method: "post",
  path: "/api/v1/playback-sessions/{ps}/report",
  operationId: "reportPlaybackProblem",
  tags,
  summary: "One tap: send this session's playback report to the admins (W3.6)",
  request: { params: ps, body: body(ReportInput) },
  responses: { 201: json(ReportSent, "Sent.") },
});

// --- Now playing (admin, W3.4) ------------------------------------------------------------------------------------

export const NowPlaying = z
  .object({
    id: id("ps"),
    person: z.object({ id: id("us"), name: z.string() }),
    profileName: z.string().nullable(),
    device: z.object({ name: z.string(), platform: Platform }),
    item: z.object({ id: cid("it"), name: z.string(), titleName: z.string() }),
    mode: z.enum(["direct-play", "direct-stream", "transcode"]),
    reasons: z.array(Reason),
    positionMs: z.int().min(0),
    durationMs: z.int().min(0).nullable(),
    paused: z.boolean(),
    startedAt: time(),
    worker: z
      .object({ id: id("wk"), name: z.string(), backend: z.string() })
      .nullable()
      .openapi({ description: "The worker running its job; null for direct play." }),
  })
  .openapi("NowPlaying");

export const listSessions = createRoute({
  method: "get",
  path: "/api/v1/playback-sessions",
  operationId: "listPlaybackSessions",
  tags,
  summary: "Now playing: every open session in the household (W3.4)",
  responses: { 200: json(z.object({ items: z.array(NowPlaying) }), "Open sessions, newest first.") },
  ...admin,
});

export const stopSession = createRoute({
  method: "post",
  path: "/api/v1/playback-sessions/{ps}/stop",
  operationId: "stopPlaybackSession",
  tags,
  summary: "Stop someone's playback; their player closes at its next heartbeat (W3.4)",
  request: { params: ps },
  responses: noContent("Stopped."),
  ...admin,
});
