// Catodi Music contract, playback (W7.2): stream, queue, rooms and sync. Behaviour in products/music/{stream,queue,
// rooms,sync}/spec.md. Shapes follow Catodi's conventions.
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, id, json, noContent, Platform, time } from "../core/common.ts";

const tags = ["music-playback"];

/**
 * A track's ID as music.library makes it (library.ts `mid`): a two-letter prefix and 16 RFC 4648 base-32 letters; or a
 * podcast episode's (`ep_`, a time-ordered ID), which plays and queues like a track.
 */
export const TrackId = z
  .string()
  .regex(/^(?:[a-z]{2}_[a-z2-7]{16}|ep_[0-9a-hjkmnp-tv-z]{26})$/)
  .openapi({ example: "tr_juromkwhhqe6nhdx" });

// ------------------------------------------------------------------------------------------------ stream

export const StreamFormat = z.enum(["original", "opus", "aac", "mp3", "flac"]).openapi("MusicStreamFormat");

export const StreamInput = z
  .object({
    trackId: TrackId,
    /** A hint: "original" still answers a transcode when a limit below needs one. */
    format: StreamFormat.default("original"),
    maxBitrateKbps: z.int().min(32).max(512).optional().openapi({ description: "Upper bitrate of a transcode." }),
    maxSampleRate: z
      .int()
      .min(8000)
      .max(768_000)
      .optional()
      .openapi({ description: "Highest sample rate the output plays; above it the server resamples." }),
  })
  .openapi("MusicStreamInput");

export const Stream = z
  .object({
    url: z.string().openapi({ description: "A signed `/s/…` path for this one track, relative to the server." }),
    expiresAt: time(),
    format: StreamFormat.openapi({ description: "What the URL really delivers." }),
    mimeType: z.string(),
    seek: z.enum(["bytes", "offset"]).openapi({
      description: "bytes: HTTP ranges work. offset: a transcode; seek by adding `?t=<seconds>` to the URL.",
    }),
    durationMs: z.int().nonnegative(),
    gainDb: z.number().nullable().openapi({
      description:
        "Levelling: the gain in dB the player applies so tracks sound equally loud (ReplayGain from the tags, else the measured loudness; never past the peak). null: off, unknown, or a cast URL (the server already applied it to what the renderer gets).",
    }),
  })
  .openapi("MusicStream");

export const createStream = createRoute({
  method: "post",
  path: "/api/v1/music/streams",
  operationId: "createMusicStream",
  tags,
  summary: "A signed stream URL for one track: the file as it is, or a transcode when a limit needs one",
  description:
    "The URL works for 6 hours and names no person or device. music.track-not-found, music.episode-unavailable, music.filtered.",
  request: { body: body(StreamInput) },
  responses: { 200: json(Stream, "The URL.") },
});

// ------------------------------------------------------------------------------------------------ playback settings

export const Levelling = z.enum(["off", "album", "track"]).openapi("MusicLevelling", {
  description: "album keeps an album's own dynamics; track makes every track equally loud.",
});
export const PlaybackPrefs = z
  .object({
    levelling: Levelling,
    gapless: z.boolean().openapi({ description: "Play on without a pause: the next track is made ready early." }),
    crossfade: z.int().min(0).max(12).openapi({
      description:
        "Seconds the end of a track and the start of the next overlap, 0 (off, the default) to 12. Never between consecutive tracks of one album, nor for podcasts.",
    }),
    keepPlaying: z.boolean().openapi({
      description:
        "When an album, playlist or queue ends, the device that plays goes on with similar songs (on by default).",
    }),
  })
  .openapi("MusicPlaybackPrefs");

export const getPlaybackPrefs = createRoute({
  method: "get",
  path: "/api/v1/me/music-playback",
  operationId: "getMusicPlaybackPrefs",
  tags,
  summary:
    "The person's levelling, gapless, crossfade and keep-playing settings (every device and the speakers' phones read them)",
  responses: {
    200: json(
      PlaybackPrefs,
      "The settings; levelling album, gapless and keep playing on, crossfade off until changed.",
    ),
  },
});
export const updatePlaybackPrefs = createRoute({
  method: "patch",
  path: "/api/v1/me/music-playback",
  operationId: "updateMusicPlaybackPrefs",
  tags,
  summary: "Change levelling, gapless, crossfade or keep playing",
  request: { body: body(PlaybackPrefs.partial()) },
  responses: { 200: json(PlaybackPrefs, "The settings after the change.") },
});

// ------------------------------------------------------------------------------------------------ renderers

/** A renderer's UPnP UDN without "uuid:", lower case. */
export const RendererId = z
  .string()
  .regex(/^[a-z0-9_-][a-z0-9_.-]{0,79}$/)
  .openapi({ example: "9e1f0c2a-fake-4d2a-9b1e-1234567890ab" });

const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;

export const UnreachableReason = z.enum(["offline", "refused", "cannotReachServer", "otherNetwork", "unknown"]);

export const DeviceCapabilities = z
  .object({
    profile: z.string().max(40),
    mimeTypes: z.array(z.string().max(80)).max(64),
    maxSampleRate: z.int().positive().nullable(),
    gapless: z.boolean(),
    needsRelay: z.boolean(),
    volume: z.boolean(),
  })
  .openapi("MusicDeviceCapabilities");

export const Renderer = z
  .object({
    id: RendererId,
    name: z.string().min(1).max(80).openapi({ description: "The household's name, else the device's own." }),
    room: z.string().max(40).nullable(),
    model: z.string().max(80).nullable(),
    reachable: z.boolean(),
    reason: UnreachableReason.nullable(),
    lastSeenAt: time().nullable(),
    capabilities: DeviceCapabilities.nullable(),
    wakeMac: z.string().regex(MAC).nullable(),
    favourite: z.boolean().openapi({ description: "The caller's own." }),
    isDefault: z.boolean().openapi({ description: "The caller's own; at most one per person." }),
  })
  .openapi("MusicRenderer");

export const RendererReport = z
  .object({
    friendlyName: z.string().min(1).max(80),
    model: z.string().max(80).nullable(),
    reachable: z.boolean(),
    reason: UnreachableReason.nullable(),
    capabilities: DeviceCapabilities.nullable(),
  })
  .openapi("MusicRendererReport");

export const RendererUpdate = z
  .object({
    name: z.string().trim().min(1).max(80),
    room: z.string().trim().max(40).nullable(),
    favourite: z.boolean(),
    isDefault: z.boolean(),
    wakeMac: z.string().trim().toLowerCase().regex(MAC).nullable(),
  })
  .partial()
  .openapi("MusicRendererUpdate");

const rendererParam = { params: z.object({ id: RendererId }) };

export const wakeRenderer = createRoute({
  method: "post",
  path: "/api/v1/music/renderers/{id}/wake",
  operationId: "wakeMusicRenderer",
  tags,
  summary: "Send the renderer's Wake-on-LAN magic packet from the server (the phone does the same on its own network)",
  description: "music.renderer-not-found, music.no-wake-mac (none set).",
  request: rendererParam,
  responses: noContent("Sent. Whether it woke is seen with the next check."),
});

export const listRenderers = createRoute({
  method: "get",
  path: "/api/v1/music/renderers",
  operationId: "listMusicRenderers",
  tags,
  summary: "Every renderer the household remembers: favourites first, then by room and name",
  responses: { 200: json(z.object({ items: z.array(Renderer) }), "The renderers.") },
});

export const reportRenderer = createRoute({
  method: "put",
  path: "/api/v1/music/renderers/{id}",
  operationId: "reportMusicRenderer",
  tags,
  summary: "A phone reports a renderer it found or checked (no address is sent or kept)",
  description: "music.too-many-renderers past 200.",
  request: { ...rendererParam, body: body(RendererReport) },
  responses: { 200: json(Renderer, "The renderer.") },
});

export const updateRenderer = createRoute({
  method: "patch",
  path: "/api/v1/music/renderers/{id}",
  operationId: "updateMusicRenderer",
  tags,
  summary: "Rename it, set its room or wake MAC (household), or the caller's favourite and default",
  request: { ...rendererParam, body: body(RendererUpdate) },
  responses: { 200: json(Renderer, "The renderer.") },
});

export const forgetRenderer = createRoute({
  method: "delete",
  path: "/api/v1/music/renderers/{id}",
  operationId: "forgetMusicRenderer",
  tags,
  summary: "Forget a renderer for the whole household: its cast URLs stop at once (admins)",
  request: rendererParam,
  responses: noContent("Forgotten."),
  ...admin,
});

export const CastStreamInput = StreamInput.omit({ maxBitrateKbps: true })
  .extend({ rendererId: RendererId })
  .openapi("MusicCastStreamInput");

export const CastStream = Stream.extend({
  sampleRate: z.number().int().openapi({ description: "The sample rate the renderer gets, in Hz." }),
  absoluteUrl: z.url().openapi({ description: "What the renderer fetches, on the server's public URL." }),
  artUrl: z.url().nullable().openapi({ description: "The cover for the renderer's screen (DIDL albumArtURI)." }),
}).openapi("MusicCastStream");

export const createCastStream = createRoute({
  method: "post",
  path: "/api/v1/music/cast-streams",
  operationId: "createMusicCastStream",
  tags,
  summary: "An absolute URL a renderer fetches for one track; it stops once the renderer is forgotten",
  description: "music.renderer-not-found, music.track-not-found, music.filtered, music.no-public-url.",
  request: { body: body(CastStreamInput) },
  responses: { 200: json(CastStream, "The URL.") },
});

// ------------------------------------------------------------------------------------------------ rooms

/** A person's profile that plays: queues, casts and take-overs are per profile, so a kids profile has its own. */
export const Owner = z
  .object({
    id: id("us"),
    profileId: id("pr").openapi({ description: "The profile; compare with the queue snapshot's profileId." }),
    name: z.string().openapi({ description: "The profile's name." }),
  })
  .openapi("MusicOwner");

export const RoomPresence = z
  .object({
    rendererId: RendererId,
    rendererName: z.string().max(80),
    room: z.string().max(40).nullable(),
    startedBy: Owner,
    controllerDeviceId: id("dv").openapi({ description: "The session that controls it now." }),
    trackId: TrackId.nullable().openapi({ description: "null also when the viewer's profile may not see it." }),
    title: z.string().max(200).nullable(),
    artist: z.string().max(200).nullable(),
    playing: z.boolean(),
    at: time(),
  })
  .openapi("MusicRoomPresence");

export const RoomReport = z
  .object({
    casts: z
      .array(
        z.object({ rendererId: RendererId, trackId: TrackId.nullable(), playing: z.boolean(), positionMs: z.int() }),
      )
      .max(16),
  })
  .openapi("MusicRoomReport");

export const listRooms = createRoute({
  method: "get",
  path: "/api/v1/music/rooms",
  operationId: "listMusicRooms",
  tags,
  summary: "What plays where in the household, as the controlling phones report it",
  responses: { 200: json(z.object({ items: z.array(RoomPresence) }), "The rooms.") },
});

export const reportRooms = createRoute({
  method: "post",
  path: "/api/v1/music/rooms/report",
  operationId: "reportMusicRooms",
  tags,
  summary: "The controlling session reports its casts on start, stop, a track change and every 30 s",
  request: { body: body(RoomReport) },
  responses: noContent("Taken."),
});

export const MusicSession = z
  .object({
    person: z.object({ id: id("us"), name: z.string() }),
    profile: z.object({ id: id("pr"), name: z.string() }).openapi({ description: "The profile whose queue plays." }),
    device: z
      .object({ id: id("dv"), name: z.string().nullable(), platform: Platform.nullable() })
      .openapi({ description: "The phone or browser that plays or controls it; name null once its session is gone." }),
    output: z
      .object({
        kind: z.enum(["device", "renderer"]),
        rendererId: RendererId.nullable(),
        name: z.string().nullable(),
        room: z.string().max(40).nullable(),
      })
      .openapi({ description: "Where the sound comes out: the device itself, or a UPnP/DLNA renderer it casts to." }),
    trackId: TrackId.nullable(),
    title: z.string().nullable(),
    artist: z.string().nullable(),
    durationMs: z.int().nonnegative().nullable(),
    positionMs: z.int().nonnegative().openapi({ description: "Settled to the server clock now." }),
    playing: z.boolean(),
    at: time().openapi({ description: "When the device last said where it is." }),
  })
  .openapi("MusicSession");

export const listSessions = createRoute({
  method: "get",
  path: "/api/v1/music/sessions",
  operationId: "listMusicSessions",
  tags,
  summary: "Now playing: who plays what on which device or renderer, with position and state (admins)",
  request: {
    query: z.object({
      person: z
        .string()
        .trim()
        .min(1)
        .max(80)
        .optional()
        .openapi({ description: "Only this person or profile (ID or name)." }),
    }),
  },
  responses: { 200: json(z.object({ items: z.array(MusicSession) }), "The sessions, by person name.") },
  ...admin,
});

export const TakeOverAsk = z
  .object({
    rendererId: RendererId,
    choice: z.enum(["replace", "addToQueue"]),
    trackIds: z.array(TrackId).max(500).default([]).openapi({ description: "For addToQueue: what to add." }),
  })
  .openapi("MusicTakeOverAsk");

export const TakeOver = TakeOverAsk.extend({
  id: z.uuid(),
  from: Owner,
  to: Owner,
  expiresAt: time().openapi({ description: "Without an answer by then it counts as accepted." }),
  answer: z.enum(["accepted", "refused", "expired"]).nullable(),
}).openapi("MusicTakeOver");

export const askTakeOver = createRoute({
  method: "post",
  path: "/api/v1/music/take-overs",
  operationId: "askMusicTakeOver",
  tags,
  summary: "Ask before taking a renderer someone else plays on; 204 when nobody else plays there",
  description: "Asking again while a question is open returns it, updated. music.renderer-not-found.",
  request: { body: body(TakeOverAsk) },
  responses: { 202: json(TakeOver, "The question, waiting for an answer."), ...noContent("Just take it.") },
});

export const listTakeOvers = createRoute({
  method: "get",
  path: "/api/v1/music/take-overs",
  operationId: "listMusicTakeOvers",
  tags,
  summary: "Questions asked of the caller and the caller's own, open or answered in the last minute",
  responses: { 200: json(z.object({ items: z.array(TakeOver) }), "The questions.") },
});

export const answerTakeOver = createRoute({
  method: "post",
  path: "/api/v1/music/take-overs/{id}/answer",
  operationId: "answerMusicTakeOver",
  tags,
  summary: "The person asked accepts or refuses; the asker may only refuse (withdraw)",
  description: "music.take-over-not-found, music.take-over-forbidden.",
  request: {
    params: z.object({ id: z.uuid() }),
    body: body(z.object({ answer: z.enum(["accepted", "refused"]) })),
  },
  responses: noContent("Answered."),
});

// ------------------------------------------------------------------------------------------------ queue

/** Sent with every queue call; the server answers music.queue-protocol for another. */
export const QUEUE_PROTOCOL = 1;
export const MAX_QUEUE_ITEMS = 5000;

/** What a queue takes of a whole list (a playlist, the liked songs, the library): see `queueIds` in music.library. */
export const TrackIdsQuery = z.object({
  at: z.coerce
    .number()
    .int()
    .min(0)
    .default(0)
    .openapi({
      description: `The place in the list of the song to play. Of a list longer than ${MAX_QUEUE_ITEMS}, the IDs around it.`,
    }),
  shuffle: z
    .stringbool()
    .optional()
    .openapi({ description: "Of a longer list a random pick from all of it instead, still in the list's order." }),
});
export const TrackIds = z
  .object({
    ids: z.array(TrackId).max(MAX_QUEUE_ITEMS),
    at: z.int().nonnegative().openapi({ description: "Where that song is in `ids`." }),
  })
  .openapi("MusicTrackIds");

/** One place in the queue, made by the client (a UUID): a track can be queued twice. */
export const QueueItemId = z.string().regex(/^[A-Za-z0-9_-]{8,40}$/);
export const QueueOrigin = z.enum(["user", "context", "autoplay"]);
export const QueueItem = z
  .object({
    id: QueueItemId,
    trackId: TrackId,
    origin: QueueOrigin,
    index: z.int().nonnegative().default(0).openapi({ description: "Place in the context's unshuffled order." }),
    heard: z
      .boolean()
      .optional()
      .openapi({ description: "Counted as a listen in this play session: shuffle leaves it out." }),
  })
  .openapi("MusicQueueItem");
export const QueueContext = z
  .object({
    kind: z.enum(["album", "artist", "genre", "playlist", "search", "tracks", "radio", "mix", "chart"]),
    id: z.string().max(40).nullable(),
    title: z.string().max(200).nullable(),
  })
  .openapi("MusicQueueContext");
export const RepeatMode = z.enum(["off", "all", "one"]);

export const QueueState = z
  .object({
    version: z.int().nonnegative().openapi({ description: "Counts accepted ops; the server's number." }),
    items: z.array(QueueItem).max(MAX_QUEUE_ITEMS),
    currentId: QueueItemId.nullable(),
    shuffle: z.boolean(),
    repeat: RepeatMode,
    context: QueueContext.nullable(),
  })
  .openapi("MusicQueueState");
export type QueueState = z.infer<typeof QueueState>;
export type QueueItem = z.infer<typeof QueueItem>;
export type QueueOrigin = z.infer<typeof QueueOrigin>;

const items = z.array(QueueItem).max(MAX_QUEUE_ITEMS);
const ids = z.array(QueueItemId).max(MAX_QUEUE_ITEMS);

export const QueueOp = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("replace"),
      items,
      currentId: QueueItemId.nullable(),
      context: QueueContext.nullable(),
      shuffle: z.boolean().optional(),
    }),
    z.object({ type: z.literal("insert"), items, afterId: QueueItemId.nullable() }),
    z.object({ type: z.literal("remove"), ids }),
    z.object({ type: z.literal("move"), ids, afterId: QueueItemId.nullable(), origin: QueueOrigin.optional() }),
    z.object({ type: z.literal("order"), ids }),
    z.object({
      type: z.literal("setCurrent"),
      id: QueueItemId,
      heard: ids.optional().openapi({ description: "Items heard since the last op, marked along with it." }),
    }),
    z.object({ type: z.literal("setModes"), shuffle: z.boolean().optional(), repeat: RepeatMode.optional() }),
  ])
  .openapi("MusicQueueOp");
export type QueueOp = z.infer<typeof QueueOp>;

export const Playback = z
  .object({
    activeDeviceId: id("dv").nullable().openapi({ description: "The session that makes the sound; null: none." }),
    itemId: QueueItemId.nullable(),
    positionMs: z.int().nonnegative(),
    playing: z.boolean(),
    at: time().openapi({ description: "Server clock when the position was reported." }),
  })
  .openapi("MusicPlayback");

export const PresenceDevice = z
  .object({
    id: id("dv"),
    name: z.string(),
    platform: Platform,
    signedInAt: time().openapi({ description: "When its session signed in: tells two devices of one name apart." }),
  })
  .openapi("MusicPresenceDevice");

export const QueueSnapshot = z
  .object({
    profileId: id("pr").openapi({
      description: "Whose queue this is: the session's profile, or the person's first when none is selected.",
    }),
    queue: QueueState.nullable().openapi({ description: "null: not newer than the version the caller has (`have`)." }),
    playback: Playback,
    devices: z.array(PresenceDevice),
    now: time(),
  })
  .openapi("MusicQueueSnapshot");

export const QueueOpInput = z
  .object({ protocol: z.int(), opId: QueueItemId, op: QueueOp })
  .openapi("MusicQueueOpInput");
export const QueueApplied = z
  .object({ version: z.int(), opId: QueueItemId, applied: z.boolean() })
  .openapi({ description: "applied false: refused (the queue was left alone); refetch the snapshot." })
  .openapi("MusicQueueApplied");

export const RemoteCommand = z
  .discriminatedUnion("command", [
    z.object({ command: z.literal("play") }),
    z.object({ command: z.literal("pause") }),
    z.object({ command: z.literal("next") }),
    z.object({ command: z.literal("previous") }),
    z.object({ command: z.literal("seek"), positionMs: z.int().nonnegative() }),
    z.object({ command: z.literal("output"), outputId: z.string().min(1).max(200) }),
  ])
  .openapi("MusicRemoteCommand");

export const getQueue = createRoute({
  method: "get",
  path: "/api/v1/music/queue",
  operationId: "getMusicQueue",
  tags,
  summary: "The caller's queue, where playback is and which of their devices are here",
  request: {
    query: z.object({
      have: z.coerce.number().int().min(0).optional().openapi({
        description: "The queue version the caller has: the queue is left out (null) unless it is newer.",
      }),
    }),
  },
  responses: { 200: json(QueueSnapshot, "The snapshot.") },
});

export const applyQueueOpRoute = createRoute({
  method: "post",
  path: "/api/v1/music/queue/ops",
  operationId: "applyMusicQueueOp",
  tags,
  summary: "One change to the queue; a resend of the same opId is answered with its first version",
  description: "Event music-queue.changed to the person's devices. music.queue-protocol.",
  request: { body: body(QueueOpInput) },
  responses: { 200: json(QueueApplied, "Applied or refused.") },
});

export const reportPresence = createRoute({
  method: "put",
  path: "/api/v1/music/queue/presence",
  operationId: "reportMusicPresence",
  tags,
  summary: "This session is here (every 30 s while the player is open); gone after 75 s without",
  responses: noContent("Taken."),
});

export const reportPosition = createRoute({
  method: "put",
  path: "/api/v1/music/queue/playback",
  operationId: "reportMusicPosition",
  tags,
  summary: "The active device says where it is: on play, pause, seek, a track change and every 10 s",
  description: "music.not-active-device from any other session.",
  request: {
    body: body(z.object({ itemId: QueueItemId.nullable(), positionMs: z.int().nonnegative(), playing: z.boolean() })),
  },
  responses: { 200: json(Playback, "Where playback is now.") },
});

export const takeOverPlayback = createRoute({
  method: "post",
  path: "/api/v1/music/queue/take-over",
  operationId: "takeOverMusicPlayback",
  tags,
  summary: "Make this session (or one of the caller's present devices) the one that plays",
  description: "A device that is not present cannot play: the answer is where playback still is.",
  request: { body: body(z.object({ deviceId: id("dv").optional() })) },
  responses: { 200: json(Playback, "Where playback is now.") },
});

export const sendCommand = createRoute({
  method: "post",
  path: "/api/v1/music/queue/commands",
  operationId: "sendMusicCommand",
  tags,
  summary: "Remote control: event music-command.sent to the active device",
  request: { body: body(RemoteCommand) },
  responses: noContent("Sent."),
});

export const PlayEvent = z
  .object({
    trackId: TrackId,
    startedAt: time(),
    playedMs: z.int().nonnegative().openapi({ description: "Time really heard, without pauses and seeks." }),
    completed: z.boolean(),
    context: QueueContext.nullable(),
  })
  .openapi("MusicPlayEvent");

export const putPlay = createRoute({
  method: "put",
  path: "/api/v1/music/plays/{id}",
  operationId: "putMusicPlay",
  tags,
  summary: "One listen, sent when a track ends or is left after at least 10 s; the client's id makes a resend harmless",
  request: { params: z.object({ id: QueueItemId }), body: body(PlayEvent) },
  responses: noContent("Kept."),
});

// ------------------------------------------------------------------------------------------------ sync

export const OUTBOX_BATCH = 200;
const op = { opId: QueueItemId, at: time().openapi({ description: "When it happened on the phone." }) };
export const TasteRef = z.object({ kind: z.enum(["track", "album", "artist"]), id: z.string().max(40) });
export const TasteChange = z
  .object({ favourite: z.boolean(), disliked: z.boolean(), rating: z.int().min(1).max(5).nullable() })
  .partial();

export const OutboxItem = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("play"), ...op, id: QueueItemId, play: PlayEvent }),
    z.object({ kind: z.literal("taste"), ...op, ref: TasteRef, change: TasteChange }),
  ])
  .openapi("MusicOutboxItem");
export type OutboxItem = z.infer<typeof OutboxItem>;

export const OutboxResult = z
  .object({
    results: z.array(
      z.object({
        opId: QueueItemId,
        status: z.enum(["applied", "duplicate", "stale", "rejected"]),
        code: z.string().max(60).nullable(),
      }),
    ),
  })
  .openapi("MusicOutboxResult");
export type OutboxResult = z.infer<typeof OutboxResult>;

export const syncOutbox = createRoute({
  method: "post",
  path: "/api/v1/music/sync/outbox",
  operationId: "syncMusicOutbox",
  tags,
  summary: "Plays and taste changes made offline, in the order they happened; each is applied exactly once",
  request: { body: body(z.object({ items: z.array(OutboxItem).max(OUTBOX_BATCH) })) },
  responses: { 200: json(OutboxResult, "One result per item, in order.") },
});
