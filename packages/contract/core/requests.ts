// core/requests (core/requests/spec.md): the CRP host. Requests and their one status machine, request targets, the
// webhook door. Wave 4 contract (W4.1); W4.2 mounts the routes.
import { Episode, Phase, Releases, ScopeKey, Subject } from "@catodi/request";
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, cid, id, json, lang, noContent, page, pageQuery, time, totpCode } from "./common.ts";

const tags = ["requests"];

export { Episode, Phase, Releases, ScopeKey, Subject };

// --- The status machine -------------------------------------------------------------------------------------------

export const RequestStatus = z
  .enum(["pending", "approved", "processing", "available", "declined", "failed", "cancelled"])
  .openapi("RequestStatus");
export type RequestStatus = z.infer<typeof RequestStatus>;

/**
 * Every transition after creation, by the word routes, audit and events use (architecture §4: one table, one
 * writer). A new request starts `pending`, or `approved` for someone who may auto-approve. `cancel` by the requester
 * alone is allowed only from `pending` (spec). Anything not in the table is `request.invalid-state`.
 */
export const REQUEST_TRANSITIONS = {
  approve: { from: ["pending"], to: "approved" },
  decline: { from: ["pending"], to: "declined" },
  cancel: { from: ["pending", "approved", "processing", "failed"], to: "cancelled" },
  // From processing only while the target found nothing (core/requests `resendable`).
  retry: { from: ["failed", "processing"], to: "approved" },
  send: { from: ["approved"], to: "processing" },
  fail: { from: ["approved", "processing"], to: "failed" },
  arrive: { from: ["pending", "approved", "processing", "failed"], to: "available" },
  // Only an artist's `releases: "new"` (core/requests `standing`): it is available once sent, and on until switched off.
  stop: { from: ["available"], to: "cancelled" },
} as const satisfies Record<string, { from: readonly RequestStatus[]; to: RequestStatus }>;
export type RequestAction = keyof typeof REQUEST_TRANSITIONS;

export const TERMINAL: readonly RequestStatus[] = ["available", "declined", "cancelled"];

/** The status after `action`, or null when the table does not allow it from `status`. */
export function nextStatus(status: RequestStatus, action: RequestAction): RequestStatus | null {
  const t = REQUEST_TRANSITIONS[action];
  return (t.from as readonly RequestStatus[]).includes(status) ? t.to : null;
}

// --- Requests -----------------------------------------------------------------------------------------------------

// album, track, artist: Catodi Music (mbid:release-group, mbid:recording, mbid:artist, tidal:*). An album and a
// track behave like a movie (no seasons); an artist asks for every album or new releases only (`releases`).
const RequestKind = z.enum(["movie", "series", "album", "track", "artist"]).openapi("RequestKind");
// clone(): zod 4 gives a schema its methods when made, so one made before @hono/zod-openapi loaded has no openapi().
const EpisodeRef = Episode.clone().openapi("Episode", { description: "One episode: its season and its number there." });
const Scopes = z
  .array(ScopeKey)
  .openapi({ description: "What the target can take beyond a language: seasons, episodes, releases." });

export const RequestScope = z
  .object({
    seasons: z
      .array(z.int().min(0).max(1000))
      .nullable()
      .openapi({ description: "Series: the seasons asked for, ascending; null: every season. Movies: null." }),
    episodes: z
      .array(EpisodeRef)
      .nullable()
      .openapi({ description: "Series: single episodes asked for instead of whole seasons (seasons is then null)." }),
    releases: Releases.nullable().openapi({ description: "Artists: every album, or new releases only." }),
    language: lang().nullable().openapi({ description: "The language asked for (the target's language)." }),
  })
  .openapi("RequestScope");

export const Quality = z.enum(["hd", "4k"]).openapi("RequestQuality");

/** Why something the library has (or was asked for before) is asked for again; the content report's problem + note. */
export const RequestAgain = z
  .object({
    problem: z.enum(["better-quality", "broken"]).openapi({
      description: "better-quality: sent as 4K (the target needs a 4K profile); broken: the target searches afresh.",
    }),
    note: z.string().trim().min(1).max(500).optional(),
  })
  .openapi("RequestAgain");

const Who = z.object({ id: id("us"), name: z.string() });

export const Request = z
  .object({
    id: id("rq"),
    subject: Subject.clone().openapi({ example: "tmdb:movie:603" }),
    kind: RequestKind,
    scope: RequestScope,
    quality: Quality.openapi({ description: "4k: sent with the target's 4K profile (shown as 4K); hd otherwise." }),
    name: z.string().openapi({ description: "In the requester's language when it was made." }),
    year: z.int().nullable(),
    posterUrl: z.string().nullable().openapi({ description: "An https TMDB image; never fetched by the server." }),
    titleId: z
      .union([cid("ti"), z.string().max(40)])
      .nullable()
      .openapi({ description: "The title once it is in the library (Catodi Music: the album)." }),
    status: RequestStatus,
    phase: Phase.nullable().openapi({
      type: "object",
      description: "Processing only: where it is at the target (display only, CRP §4). null before the first poll.",
    }),
    detail: z
      .object({
        code: z.string().openapi({ example: "request.target-unreachable" }),
        message: z.string().nullable().openapi({ description: "For managers only; null for everyone else." }),
      })
      .nullable()
      .openapi({ description: "Failed only: why (request.target-*, request.not-at-target). Cleared by retry." }),
    reason: z.string().nullable().openapi({ description: "The manager's decline reason, as written." }),
    again: RequestAgain.nullable().openapi({
      description:
        "A request again (better quality, broken); available only once a file newer than the request arrives.",
    }),
    target: z.object({ id: id("tg"), name: z.string() }).nullable(),
    requester: Who,
    decidedBy: Who.nullable(),
    createdAt: time(),
    updatedAt: time(),
    decidedAt: time().nullable(),
    availableAt: time().nullable(),
    canRetry: z.boolean().openapi({
      description:
        "Failed, or processing with nothing found: the caller may send it again now (POST …/retry), which searches again. The requester once a day, managers always.",
    }),
  })
  .openapi("Request");

export const RequestInput = z
  .object({
    subject: Subject,
    seasons: z
      .array(z.int().min(0).max(1000))
      .min(1)
      .max(100)
      .optional()
      .openapi({ description: "Series only; absent: the seasons missing in the target's language (find says which)." }),
    episodes: z.array(EpisodeRef).min(1).max(500).optional().openapi({
      description:
        "Series only, instead of seasons: single episodes, for a target whose scopes list `episodes`. Those the library has in the language are left out.",
    }),
    releases: Releases.optional().openapi({ description: "Artists only: `all` (the default) or `new` releases only." }),
    language: lang().optional().openapi({ description: "Absent: the profile's first audio language with a target." }),
    targetId: id("tg").optional().openapi({ description: "Absent: chosen by kind and language (spec)." }),
    quality: Quality.optional().openapi({
      description:
        "4k only where find says the target's `quality` is `choose` (a 4K profile and a new entry there); absent: hd. Otherwise request.quality-unavailable.",
    }),
    again: RequestAgain.optional().openapi({
      description:
        "Ask again for what the library has or was asked before: the whole asked scope goes out, whatever the library holds. better-quality is 4K (request.quality-unavailable without a 4K profile). Not for artists.",
    }),
  })
  .openapi("RequestInput");

export const LanguageHave = z
  .object({
    lang: lang(),
    items: z.int().min(0).openapi({ description: "Items in this language (episodes for a series)." }),
    of: z.int().min(0),
  })
  .openapi("LanguageHave", { description: '"8 of 24 in German".' });

export const TargetFit = z
  .object({
    id: id("tg"),
    name: z.string(),
    language: lang().nullable(),
    state: z.enum(["requestable", "available", "requested", "not-found", "unreachable"]).openapi({
      description:
        "requestable: a request would ask for `seasons`; available: nothing missing in its language and libraries (a request with `again` still goes); requested: an active request covers it (a request with `again` still goes); not-found: the target's catalogue does not know it; unreachable: the target did not answer.",
    }),
    seasons: z
      .array(z.int().min(0))
      .nullable()
      .openapi({ description: "Series: the seasons missing in this target's language. Movies: null." }),
    scopes: Scopes,
    quality: z.enum(["choose", "existing"]).nullable().openapi({
      description:
        "choose (requestable only): the target has a 4K profile and would add a new entry, so HD or 4K may be asked for; existing: it has a 4K profile but the title already (a plain request keeps that entry's profile; `again` better-quality moves it to 4K); null: no 4K profile.",
    }),
  })
  .openapi("TargetFit");

export const RequestFind = z
  .object({
    subject: Subject,
    kind: RequestKind,
    name: z.string(),
    year: z.int().nullable(),
    overview: z.string().nullable(),
    posterUrl: z.string().nullable(),
    seasons: z
      .array(z.object({ number: z.int().min(0), episodes: z.int().min(0) }))
      .openapi({ description: "Series: every season TMDB lists. Movies: empty." }),
    waiting: z.object({ expected: z.iso.date().nullable() }).nullable().openapi({
      description:
        "Not out at home yet (a series: not started): a request waits until `expected`, in the caller's country (null: no date known). null: out.",
    }),
    titleId: z
      .union([cid("ti"), z.string().max(40)])
      .nullable()
      .openapi({ description: "In the library already (any language; Catodi Music: the album)." }),
    languages: z.array(LanguageHave).openapi({ description: "What the library has, per language." }),
    targets: z.array(TargetFit).openapi({ description: "Every enabled target of this kind, the caller's first." }),
    requests: z
      .array(
        z.object({
          id: id("rq"),
          status: RequestStatus,
          seasons: z.array(z.int()).nullable(),
          episodes: z.array(EpisodeRef).nullable(),
          language: lang().nullable(),
          own: z.boolean(),
        }),
      )
      .openapi({ description: "Active requests for this subject by anyone, without names." }),
  })
  .openapi("RequestFind");

export const Requestable = z
  .object({
    subject: Subject,
    kind: RequestKind,
    name: z.string(),
    year: z.int().nullable(),
    posterUrl: z.string().nullable(),
    titleId: z.union([cid("ti"), z.string().max(40)]).nullable(),
    have: z.array(lang()).openapi({
      description:
        "The languages the library already holds it in whole (a film: a copy with that audio; a series: every episode the library has), so a request in them would add nothing. Empty when not in the library.",
    }),
    release: z
      .enum(["album", "ep", "single"])
      .optional()
      .openapi({ description: "An album's kind, when the request service says it." }),
    tracks: z.int().optional().openapi({ description: "An album's track count, when the request service says it." }),
    requested: z.boolean().optional().openapi({
      description: "Music: an active request asks for it already, under this or its other ID (an artist: every album).",
    }),
    newAlbums: z
      .object({
        request: id("rq"),
        pending: z.boolean().openapi({ description: "Still waits for a manager." }),
        canStop: z.boolean().openapi({
          description:
            "The caller may switch it off (POST /api/v1/requests/{request}/cancel): who asked for it or a manager, and the download app can.",
        }),
      })
      .nullable()
      .optional()
      .openapi({
        description:
          'Artists: the request (`releases: "new"`) that fetches each new album; null: none, so they do not come.',
      }),
  })
  .openapi("Requestable");

const rq = z.object({ rq: id("rq") });

export const searchRequestable = createRoute({
  method: "get",
  path: "/api/v1/requests/search",
  operationId: "searchRequestable",
  tags,
  summary: "Find films and series (TMDB, in the caller's language) or music to request, in and outside the library",
  description:
    "Music: a request service that can search its own catalogue is asked first, MusicBrainz when none can, it fails or it finds nothing.",
  request: {
    query: z.object({
      q: z.string().trim().min(2).max(200),
      kind: RequestKind.optional(),
      limit: z.coerce.number().int().min(1).max(40).default(20),
    }),
  },
  responses: {
    200: json(
      z.object({
        items: z.array(Requestable).max(40),
        catalogue: z.enum(["ok", "target", "unreachable"]).openapi({
          description:
            'ok: from MusicBrainz or TMDB. target: from a request service\'s own search (music: the first choice; films and series: TMDB did not answer). unreachable: the catalogue (MusicBrainz, TMDB) could not be asked in time, nothing was cached and no request service could search, so `items` is empty without meaning "nothing found"; asking again may work.',
        }),
      }),
      "Best first.",
    ),
  },
});

export const findRequestable = createRoute({
  method: "get",
  path: "/api/v1/requests/find",
  operationId: "findRequestable",
  tags,
  summary: "What the library has of a subject, per language, and what each target could still fetch",
  request: { query: z.object({ subject: Subject }) },
  responses: { 200: json(RequestFind, "Asks each target of the kind (a live call, at most 20 s).") },
});

export const createRequest = createRoute({
  method: "post",
  path: "/api/v1/requests",
  operationId: "createRequest",
  tags,
  summary: "Request a film, a series, some seasons or episodes in a language, or an album, a track or an artist",
  description:
    "pending, or approved and sent at once for someone who may auto-approve. Refused: request.already-requested (params.requestId; with `again`: an active request with `again` covers it), request.already-available (params.titleId; never with `again`), request.no-target, request.not-at-target, request.invalid-scope.",
  request: { body: body(RequestInput) },
  responses: { 201: json(Request, "The request.") },
});

export const listRequests = createRoute({
  method: "get",
  path: "/api/v1/requests",
  operationId: "listRequests",
  tags,
  summary: "Requests, newest change first: your own, or everyone's for managers",
  request: {
    query: pageQuery.extend({
      status: z
        .string()
        .regex(/^[a-z]+(,[a-z]+)*$/)
        .optional()
        .openapi({ example: "pending,failed", description: "Comma-separated statuses; absent: all." }),
      mine: z
        .enum(["true", "false"])
        .optional()
        .openapi({ description: "Managers: true for only their own. Everyone else always gets their own." }),
      since: time().optional().openapi({ description: "Only requests changed after this (polling)." }),
    }),
  },
  responses: { 200: json(page(Request), "A page.") },
});

export const getRequest = createRoute({
  method: "get",
  path: "/api/v1/requests/{rq}",
  operationId: "getRequest",
  tags,
  summary: "One request (someone else's is request.not-found unless you manage requests)",
  request: { params: rq },
  responses: { 200: json(Request, "The request.") },
});

export const countRequests = createRoute({
  method: "get",
  path: "/api/v1/requests/counts",
  operationId: "countRequests",
  tags,
  summary: "Managers: how many requests wait (the badge) and how many failed",
  responses: { 200: json(z.object({ pending: z.int().min(0), failed: z.int().min(0) }), "The counts.") },
});

export const approveRequest = createRoute({
  method: "post",
  path: "/api/v1/requests/{rq}/approve",
  operationId: "approveRequest",
  tags,
  summary: "Managers: approve a pending request; it is sent at once",
  request: {
    params: rq,
    body: body(
      z.object({
        targetId: id("tg").optional().openapi({ description: "Send it to another target of the same kind." }),
      }),
    ),
  },
  responses: { 200: json(Request, "processing, or failed when the target refused (still 200).") },
});

export const declineRequest = createRoute({
  method: "post",
  path: "/api/v1/requests/{rq}/decline",
  operationId: "declineRequest",
  tags,
  summary: "Managers: decline a pending request, with an optional reason the requester sees",
  request: { params: rq, body: body(z.object({ reason: z.string().trim().max(500).optional() })) },
  responses: { 200: json(Request, "declined.") },
});

export const cancelRequest = createRoute({
  method: "post",
  path: "/api/v1/requests/{rq}/cancel",
  operationId: "cancelRequest",
  tags,
  summary:
    "Cancel: the requester while pending, managers at any active status. A sent request is unmonitored at the target, never deleted",
  description:
    'An artist\'s new albums (`releases: "new"`, available) are switched off by the requester or a manager, once the target let go of the artist; request.cannot-stop when the download app cannot.',
  request: { params: rq },
  responses: { 200: json(Request, "cancelled.") },
});

export const retryRequest = createRoute({
  method: "post",
  path: "/api/v1/requests/{rq}/retry",
  operationId: "retryRequest",
  tags,
  summary: "Send a request that failed or found nothing again (managers any time; the requester once a day)",
  request: { params: rq },
  responses: { 200: json(Request, "processing, or failed again.") },
});

// --- Targets ------------------------------------------------------------------------------------------------------

export const TargetConfig = z
  .object({
    url: z.string().openapi({ description: "The request service's address." }),
    hasSecret: z.boolean().openapi({ description: "The token is never shown; it is typed on its own page." }),
    service: z
      .object({ name: z.string(), version: z.string() })
      .nullable()
      .openapi({ description: "What the service said it is when the token was set or last tested; null: not yet." }),
    webhooks: z.boolean().openapi({ description: "Its backend sends webhooks (else the sync job scans when done)." }),
    libraries: z.array(id("lb")).openapi({ description: "Where its files land; availability is checked there." }),
    hookUrl: z.string().openapi({
      description: "Where the backend sends its webhooks: let the service set it up (connect hook), or paste it there.",
    }),
    hookBase: z
      .string()
      .nullable()
      .openapi({ description: "The address the backend calls instead of the public URL." }),
    hookConnectedAt: time()
      .nullable()
      .openapi({ description: "When the service set up the webhook at its backend; null: not (or undone)." }),
    active: z
      .int()
      .min(0)
      .openapi({ description: "Approved and processing requests; removing the target fails them." }),
    health: z.object({
      ok: z.boolean().nullable().openapi({ description: "null: not checked yet." }),
      code: z.string().nullable().openapi({ description: "The last failure's code (request.target-*)." }),
      message: z
        .string()
        .nullable()
        .openapi({ description: "The last failure's message as the request service worded it (what to fix)." }),
      checkedAt: time().nullable(),
    }),
  })
  .openapi("TargetConfig");

export const RequestTarget = z
  .object({
    id: id("tg"),
    name: z.string(),
    kind: RequestKind,
    language: lang().nullable().openapi({ description: "null: any language (one per kind at most)." }),
    enabled: z.boolean(),
    scopes: Scopes,
    quality4k: z.boolean().openapi({
      description: "It has a 4K quality profile: a request that adds a new entry there may ask for HD or 4K.",
    }),
    config: TargetConfig.nullable().openapi({ description: "Admins only; null for everyone else." }),
  })
  .openapi("RequestTarget");

const targetFields = z.object({
  name: z.string().trim().min(1).max(40),
  kind: RequestKind,
  language: lang().nullable(),
  enabled: z.boolean(),
  url: z
    .string()
    .max(512)
    .openapi({ example: "http://requests-arr:8780", description: "The request service's address." }),
  libraries: z.array(id("lb")).max(50),
  hookBase: z.string().max(512).nullable().openapi({
    example: "http://catodi:7787",
    description:
      "The address the backend calls the webhook on, when it cannot reach the public URL; null: the public URL.",
  }),
});

export const TargetInput = targetFields
  .extend({
    enabled: targetFields.shape.enabled.default(true),
    libraries: targetFields.shape.libraries.default([]),
    hookBase: targetFields.shape.hookBase.default(null),
  })
  .openapi("TargetInput");

/** A change: only the fields given change (no defaults, so an omitted list is kept, never emptied). */
export const TargetPatch = targetFields.omit({ kind: true }).partial().openapi("TargetPatch");

const tg = z.object({ tg: id("tg") });

export const listRequestTargets = createRoute({
  method: "get",
  path: "/api/v1/request-targets",
  operationId: "listRequestTargets",
  tags,
  summary:
    "Request targets: enabled ones for people who may request (no kind listed: no request button), all for admins",
  responses: {
    200: json(
      z.object({
        items: z.array(RequestTarget),
        kinds: z
          .array(RequestKind)
          .openapi({ description: "The kinds an enabled target takes, the same for everyone." }),
      }),
      "Every target the caller may see.",
    ),
  },
});

export const createRequestTarget = createRoute({
  method: "post",
  path: "/api/v1/request-targets",
  operationId: "createRequestTarget",
  tags,
  summary: "Add a request target: a request service's address for a kind (its token is set on its own page)",
  request: { body: body(TargetInput) },
  responses: { 201: json(RequestTarget, "The target, disabled until it has a token.") },
  ...admin,
});

export const updateRequestTarget = createRoute({
  method: "patch",
  path: "/api/v1/request-targets/{tg}",
  operationId: "updateRequestTarget",
  tags,
  summary: "Change a request target (not its kind)",
  description:
    "A new url clears the stored token and disables the target until the token is typed again on its secret page (step-up), so the token never goes to a host it was not typed for.",
  request: { params: tg, body: body(TargetPatch) },
  responses: { 200: json(RequestTarget, "The target after the change.") },
  ...admin,
});

export const deleteRequestTarget = createRoute({
  method: "delete",
  path: "/api/v1/request-targets/{tg}",
  operationId: "deleteRequestTarget",
  tags,
  summary: "Remove a request target; its active requests fail with request.target-removed and are kept",
  request: { params: tg },
  responses: noContent("Removed."),
  ...admin,
});

export const setRequestTargetSecret = createRoute({
  method: "put",
  path: "/api/v1/request-targets/{tg}/secret",
  operationId: "setRequestTargetSecret",
  tags,
  summary: "Store a target's token, typed on Catodi's page (step-up); the service must answer describe with it",
  description:
    "Pairing: the service answers describe with the token and serves the target's kind, or nothing is stored: request.target-unreachable / -unauthorized (502), request.kind-unserved (400).",
  request: { params: tg, body: body(z.object({ value: z.string().min(1).max(256), totpCode: totpCode() })) },
  responses: noContent("Stored."),
  ...admin,
});

export const TestResult = z
  .object({
    app: z.string(),
    version: z.string(),
    kinds: z.array(RequestKind).openapi({ description: "Every kind the service serves." }),
    scopes: Scopes,
    webhooks: z.boolean(),
    quality4k: z.boolean().openapi({ description: "It offers 4K for this kind." }),
  })
  .openapi("RequestTargetTest");

export const connectRequestTargetHook = createRoute({
  method: "post",
  path: "/api/v1/request-targets/{tg}/hook",
  operationId: "connectRequestTargetHook",
  tags,
  summary: 'Have the request service set up the webhook at its backend (one "Catodi" entry, made or updated)',
  description:
    "request.hook-unsupported (400) when its backend sends no webhooks; request.target-no-secret (409) without a token; request.target-unreachable / -unauthorized / -invalid (502) when the service or its backend fails.",
  request: { params: tg },
  responses: { 200: json(RequestTarget, "The target, with hookConnectedAt set.") },
  ...admin,
});

export const disconnectRequestTargetHook = createRoute({
  method: "delete",
  path: "/api/v1/request-targets/{tg}/hook",
  operationId: "disconnectRequestTargetHook",
  tags,
  summary: "Have the request service remove Catodi's webhook entry at its backend (only that one)",
  request: { params: tg },
  responses: { 200: json(RequestTarget, "The target, with hookConnectedAt null.") },
  ...admin,
});

export const testRequestTarget = createRoute({
  method: "post",
  path: "/api/v1/request-targets/test",
  operationId: "testRequestTarget",
  tags,
  summary: "Try a request service: it answers with the token, every backend it holds is reachable, and what it serves",
  description:
    "Either targetId (the stored URL and token; refreshes what it serves), or url + secret + kind as typed. request.target-unreachable / -unauthorized / -invalid (502) when it fails (the message names the backend); request.kind-unserved (400); request.target-no-secret (409) for a target without a token.",
  request: {
    body: body(
      z.union([
        z.object({ targetId: id("tg") }),
        z.object({ url: z.string().max(512), secret: z.string().min(1).max(256), kind: RequestKind }),
      ]),
    ),
  },
  responses: { 200: json(TestResult, "It answered.") },
  ...admin,
});

export const receiveRequestHook = createRoute({
  method: "post",
  path: "/api/v1/request-targets/{tg}/hooks/{secret}",
  operationId: "receiveRequestHook",
  tags,
  summary: "A target's webhook (no sign-in: the secret in the path is the target's hook secret)",
  description:
    "Public path. A wrong target or secret answers 404 request.hook-invalid. At most 1 MB, 60 deliveries a minute per target.",
  request: {
    params: tg.extend({ secret: z.string().regex(/^[A-Za-z0-9_-]{22,64}$/) }),
    body: { required: true, content: { "application/json": { schema: z.unknown() } } },
  },
  responses: noContent("Taken (also for an event the service ignores)."),
});
