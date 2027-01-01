// core/requests (spec.md): the CRP host. One writer for the status machine (`transition`), targets with their sealed
// secrets, sending, the sync job, language-aware availability and the webhook door. Written fresh from spec.md and
// protocols/request/spec.md (D2).
import { randomBytes, timingSafeEqual } from "node:crypto";
import { dirname } from "node:path";
import { type Audit, defineActivity } from "@catodi/audit";
import { requests as contract } from "@catodi/contract";
import type { Files } from "@catodi/files";
import { person } from "@catodi/identity";
import { newId } from "@catodi/ids";
import type { Jobs } from "@catodi/jobs";
import { defineError, kernelErrors, type Logger, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events, Tx } from "@catodi/kernel/events";
import {
  type ChangedCall,
  Connection as CrpConnection,
  CrpError,
  Describe,
  type Episode,
  ErrorCode,
  type Found,
  LookupResult,
  ownSubject,
  type Phase,
  type Route,
  type Scope,
  type ScopeKey,
  SearchResult,
  ServiceSubmit,
  Signals,
  StatusResult,
  SubmitResult,
  subjectKind,
  TestResult,
  unsupported,
} from "@catodi/request";
import { type Call, callService } from "@catodi/request/http";
import type { Tokenbox } from "@catodi/tokenbox";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { request, requestTarget } from "./schema.ts";

type RequestRow = typeof request.$inferSelect;
type TargetRow = typeof requestTarget.$inferSelect;
export type RequestDto = z.infer<typeof contract.Request>;
export type TargetDto = z.infer<typeof contract.RequestTarget>;
/** A new target; `hookBase` may be left out (the public URL). */
export type TargetInput = Omit<z.infer<typeof contract.TargetInput>, "hookBase"> & { hookBase?: string | null };
export type TargetPatch = Partial<Omit<TargetInput, "kind">>;
export type RequestInput = z.infer<typeof contract.RequestInput>;
export type RequestFind = z.infer<typeof contract.RequestFind>;
export type Requestable = z.infer<typeof contract.Requestable>;
/** album, track, artist: Catodi Music. An album and a track behave like a movie (no seasons, one copy is enough). */
export type Kind = "movie" | "series" | "album" | "track" | "artist";
type Status = contract.RequestStatus;
type Action = contract.RequestAction;

/** What a subject is called, which tells two IDs of one thing (MusicBrainz' and Tidal's) belong together. */
export type Named = Pick<Found, "subject" | "name" | "artist">;
/** A catalogue hit. `called`: its bare name and artist, where `name` is made for display. */
export type CatalogHit = Omit<Requestable, "have" | "requested" | "newAlbums"> & { called?: Omit<Named, "subject"> };

/**
 * What the product's catalogue tells requests (spec §8). Registered once with `useCatalog`. `found`: what a target's
 * search called a subject no public catalogue knows (`ownSubject`).
 */
export type RequestCatalog = {
  /**
   * Music only: the targets know the same things under IDs of their own. Their search is then asked before this
   * catalogue's, and this says whether two subjects of one kind name the same thing.
   */
  same?(a: Named, b: Named): boolean;
  /** Best first; null when the catalogue could not be asked (down, late, rate-limited) and nothing is cached. */
  search(q: string, kind: Kind | undefined, lang: string): Promise<CatalogHit[] | null>;
  describe(
    subject: string,
    lang: string,
    found?: Found,
  ): Promise<{
    name: string;
    /** Music: whose it is. */
    artist?: string | null;
    year: number | null;
    overview: string | null;
    posterUrl: string | null;
    /** Every season TMDB lists, with how many episodes have aired (air date today or earlier). */
    seasons: { number: number; episodes: number; aired: number }[];
    /** Other IDs for the same thing (TVDB, IMDb), at most four. */
    alt: string[];
    /** Not to be had at home yet: the day it is expected (YYYY-MM-DD; null: no date known). null: it is out; absent: not known. */
    waiting?: { expected: string | null } | null;
  } | null>;
  /**
   * What the library has, per language, inside these libraries (null: all). `since`: only files that arrived or were
   * written at or after it count (a request again waits for a newer file than the one it was made against).
   */
  have(
    subject: string,
    libraries: string[] | null,
    since?: Date,
    found?: Found,
  ): Promise<{
    titleId: string | null;
    languages: {
      lang: string;
      items: number;
      of: number;
      /** `episodes`: the numbers present (single-episode requests); absent: not known, none count as present. */
      seasons: { number: number; items: number; episodes?: number[] }[];
    }[];
  }>;
};

/**
 * An admin changed a title's files (spec §7a). `folder`: the title's own folder in `library` (null: it has none).
 * `to`: where all of it is now. `gone`: what `library` no longer has there and nobody wants again (`{}`: all of it).
 */
export type FilesChanged = {
  kind: "movie" | "series";
  subjects: string[];
  library: string;
  folder: string | null;
  to?: { library: string; folder: string | null };
  gone?: Scope;
};

/** Who asks: the person (with role, flags, profile) and the actor the activity log names (`us_…` or `ag_…`). */
export type Caller = {
  personId: string;
  actor: string;
  role: "viewer" | "manager" | "admin";
  flags: { request: boolean; autoApprove: boolean };
  kids: boolean;
  /** The UI language (TMDB texts). */
  language: string;
  /** The profile's audio languages, in order (target choice). */
  audio: string[];
  /** The libraries the caller may see (null: all); what the library has is told only from these. */
  libraries: string[] | null;
};

const manages = (c: Caller) => !c.kids && (c.role === "manager" || c.role === "admin");
const isAdmin = (c: Caller) => !c.kids && c.role === "admin";
const mayRequest = (c: Caller) => !c.kids && c.flags.request;

export const SYNC_MS = 5 * 60_000;
export const SYNC_BATCH = 200;
/** The job that tells one target's service about changed files. */
export const CHANGED = "requests.changed";
export const MAX_TARGETS = 20;
export const HOOK_BYTES = 1024 * 1024;
export const HOOKS_PER_MINUTE = 60;
/** Hits of the targets' own searches kept by name. */
const FOUND_MAX = 1000;
/** A person waits for a target's search: past this it counts as failed (every other call has 20 s). */
const SEARCH_MS = 6000;
const ACTIVE: Status[] = ["pending", "approved", "processing", "failed"];
/** An artist's new albums are on, or will be: `available` once sent; a failed one fetches nothing. */
const WATCHING: Status[] = ["pending", "approved", "processing", "available"];

const e = (code: string, status: number, title: string, next?: string) =>
  defineError({ code, status, title, ...(next ? { next } : {}) });
export const requestErrors = {
  notFound: e("request.not-found", 404, "No such request.", "requests"),
  notAllowed: e("request.not-allowed", 403, "This person or profile may not request titles."),
  noTarget: e("request.no-target", 400, "No enabled request target fits this kind and language.", "request_targets"),
  invalidScope: e(
    "request.invalid-scope",
    400,
    "Seasons on a movie, a season or episode the catalogue does not list, or a scope the target cannot take.",
  ),
  notAtTarget: e("request.not-at-target", 404, "The target's catalogue does not know this title."),
  alreadyRequested: e("request.already-requested", 409, "An active request already covers this.", "requests"),
  alreadyAvailable: e("request.already-available", 409, "The library already has this in that language."),
  invalidState: e("request.invalid-state", 409, "The request's status does not allow this."),
  retryLater: e("request.retry-later", 429, "This request was already sent again today; try again tomorrow."),
  targetNotFound: e("request.target-not-found", 404, "No such request target.", "request_targets"),
  targetTaken: e("request.target-taken", 409, "Another target has that name, or that kind and language enabled."),
  targetLimit: e("request.target-limit", 409, "At most 20 request targets."),
  hookUnsupported: e(
    "request.hook-unsupported",
    400,
    "This target's request service sends no webhooks for it, so there is nothing to set up.",
  ),
  qualityUnavailable: e(
    "request.quality-unavailable",
    400,
    "4K needs a target with a 4K quality profile that does not have the title yet.",
    "request_find",
  ),
  cannotStop: e(
    "request.cannot-stop",
    409,
    "This target's download app cannot stop fetching an artist's new albums for Catodi; it is switched off there.",
  ),
  kindUnserved: e("request.kind-unserved", 400, "The request service does not serve this target's kind."),
  noSecret: e("request.target-no-secret", 409, "The target has no token: type it on its secret page."),
  hookInvalid: e("request.hook-invalid", 404, "No such webhook."),
  hookThrottled: e("request.hook-throttled", 429, "Too many webhook deliveries for this target; try again shortly."),
  // A connector call that failed (test, find).
  unreachable: e("request.target-unreachable", 502, "The target did not answer."),
  unauthorized: e("request.target-unauthorized", 502, "The request service refused the token."),
  invalid: e("request.target-invalid", 502, "The request service refused the input, or its backend did."),
  internal: e("request.target-internal", 502, "The request service failed."),
};
const CRP_PROBLEM: Record<z.infer<typeof ErrorCode>, typeof requestErrors.internal> = {
  unauthorized: requestErrors.unauthorized,
  unreachable: requestErrors.unreachable,
  invalid: requestErrors.invalid,
  "not-found": requestErrors.notAtTarget,
  gone: requestErrors.internal,
  internal: requestErrors.internal,
};
/** The code a failed request stores for a CRP error (spec §4 "Send"). */
const failCode = (c: z.infer<typeof ErrorCode>) =>
  c === "not-found" ? "request.not-at-target" : `request.target-${c}`;

const none = z.object({});
export const requestActivities = {
  created: defineActivity("request.created", none),
  approved: defineActivity("request.approved", none),
  declined: defineActivity("request.declined", none),
  cancelled: defineActivity("request.cancelled", none),
  retried: defineActivity("request.retried", none),
  targetCreated: defineActivity("request-target.created", none),
  targetUpdated: defineActivity("request-target.updated", z.object({ keyCleared: z.boolean() })),
  targetDeleted: defineActivity("request-target.deleted", none),
  secretSet: defineActivity("request-target.secret-set", none),
  hookConnected: defineActivity("request-target.hook-connected", none),
  hookDisconnected: defineActivity("request-target.hook-disconnected", none),
};
const ACTIVITY: Partial<Record<Action, (typeof requestActivities)["created"]>> = {
  approve: requestActivities.approved,
  decline: requestActivities.declined,
  cancel: requestActivities.cancelled,
  stop: requestActivities.cancelled,
  retry: requestActivities.retried,
};
const EVENT: Record<Action, string> = {
  approve: "request.approved",
  decline: "request.declined",
  cancel: "request.cancelled",
  stop: "request.cancelled",
  retry: "request.approved",
  send: "request.sent",
  fail: "request.failed",
  arrive: "request.available",
};

const secretAd = (id: string) => `request_target.secret:${id}`;
const hookAd = (id: string) => `request_target.hook:${id}`;
const unique = (err: unknown) =>
  ((err as { cause?: unknown }).cause ?? err) as { code?: string; constraint_name?: string };
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const epKey = (e: Episode) => `${e.season}:${e.episode}`;
/** Episodes in CRP order (season, then number), each once. */
const sortEpisodes = (xs: Episode[]) =>
  [...new Map(xs.map((e) => [epKey(e), { season: e.season, episode: e.episode }])).values()].sort(
    (a, b) => a.season - b.season || a.episode - b.episode,
  );
const iso = (d: Date | null) => d?.toISOString() ?? null;
/** A stored phase without the host's own `complete` flag (spec §5). */
const withoutFlag = ({ complete: _, ...p }: Phase & { complete?: true }): Phase => p as Phase;

/** Parses a service call's answer (callService keeps the 20 s budget); anything but a CrpError becomes `internal`. */
async function crp<T>(fn: () => Promise<unknown>, schema: z.ZodType<T>): Promise<T> {
  try {
    const parsed = schema.safeParse(await fn());
    if (!parsed.success) throw new CrpError("internal", "the service's answer does not parse");
    return parsed.data;
  } catch (err) {
    if (err instanceof CrpError)
      throw ErrorCode.safeParse(err.code).success ? err : new CrpError("internal", err.message);
    throw new CrpError("internal", "the service call failed");
  }
}

/**
 * The languages the library holds a subject in whole (search's `have`): a film or album once some copy has the
 * language, a series once every episode the library has has it. A request in them would add nothing.
 */
export function heldIn(h: Awaited<ReturnType<RequestCatalog["have"]>>, kind: Kind): string[] {
  if (!h.titleId) return [];
  return h.languages.filter((l) => (kind === "series" ? l.of > 0 && l.items >= l.of : l.items > 0)).map((l) => l.lang);
}

/** The phase change worth an event: another kind, or a download crossing a step of 10 % (spec §5). */
export function phaseMoved(before: Phase | null, after: Phase): boolean {
  if (!before || before.kind !== after.kind) return true;
  if (before.kind === "downloading" && after.kind === "downloading")
    return Math.floor(before.pct / 10) !== Math.floor(after.pct / 10);
  return false;
}

const waitingFor = (day: string | null): Phase => ({
  kind: "waiting",
  releaseAt: day && `${day}T00:00:00.000Z`,
});

/**
 * The phase as the requester reads it (spec §5): when a wait ends is the catalogue's word. A download app counts from
 * its own dates (Radarr names the cinema date when it has no other) or finds nothing for a film still in cinemas.
 */
export function expectedPhase(
  phase: Phase,
  kind: Kind,
  waiting: { expected: string | null } | null | undefined,
  now: number,
): Phase {
  if (phase.kind !== "waiting" && phase.kind !== "not-found") return phase;
  const own = phase.kind === "waiting" ? phase.releaseAt : null;
  const ahead = own && Date.parse(own) > now ? own : null;
  if (!waiting) return phase.kind === "waiting" ? { kind: "waiting", releaseAt: ahead } : phase;
  // A series' date at the target is its next episode's.
  if (kind === "series" && ahead) return { kind: "waiting", releaseAt: ahead };
  return waitingFor(waiting.expected);
}

export function createRequests(deps: {
  db: Db;
  events: Pick<Events, "emit">;
  audit: Pick<Audit, "record">;
  tokenbox: Tokenbox;
  files: Pick<Files, "rescanFolder" | "moved" | "scan" | "libraries">;
  jobs: Pick<Jobs, "enqueue">;
  log: Logger;
  /** `server.publicUrl`, read on every call. */
  publicUrl: () => string;
  now?: () => number;
  /** Reaches the request services (tests route it to an in-process one). */
  fetch?: typeof fetch;
}) {
  const { db, events, audit, tokenbox, files, jobs, log } = deps;
  const now = deps.now ?? Date.now;
  const at = () => new Date(now());
  let catalog: RequestCatalog | null = null;
  // shortcut: counts live in this process, lost on restart; move them to the db for several processes.
  const hookHits = new Map<string, number[]>();

  // --- Rows and answers ---------------------------------------------------------------------------------------

  const decider = alias(person, "decider");
  const selectRequests = () =>
    db.db
      .select({ r: request, requester: person.name, decider: decider.name, target: requestTarget.name })
      .from(request)
      .innerJoin(person, eq(person.id, request.personId))
      .leftJoin(decider, eq(decider.id, request.decidedBy))
      .leftJoin(requestTarget, eq(requestTarget.id, request.targetId));
  type Joined = Awaited<ReturnType<ReturnType<typeof selectRequests>["execute"]>>[number];

  /** A requester may send their own failed request again once a day; managers any time. */
  const RETRY_EVERY_MS = 24 * 3_600_000;
  /** What sending again can help: a failed request, or one whose target searched and found nothing. */
  const resendable = (r: RequestRow) =>
    r.status === "failed" || (r.status === "processing" && r.phase?.kind === "not-found");
  const retryable = (r: RequestRow, manager: boolean) =>
    resendable(r) && (manager || !r.retriedAt || at().getTime() - r.retriedAt.getTime() >= RETRY_EVERY_MS);

  function dto(x: Joined, manager: boolean): RequestDto {
    const r = x.r;
    return {
      id: r.id,
      subject: r.subject,
      kind: r.kind,
      quality: r.quality,
      scope: {
        seasons: r.seasons ?? null,
        episodes: r.episodes ?? null,
        releases: r.releases ?? null,
        language: r.language,
      },
      name: r.name,
      year: r.year,
      posterUrl: r.posterUrl,
      titleId: r.titleId,
      status: r.status,
      phase: r.status === "processing" && r.phase ? withoutFlag(r.phase) : null,
      detail:
        r.status === "failed" && r.detailCode
          ? { code: r.detailCode, message: manager ? (r.detailMessage ?? null) : null }
          : null,
      reason: r.reason,
      again: r.again ?? null,
      target: r.targetId ? { id: r.targetId, name: x.target ?? "" } : null,
      requester: { id: r.personId, name: x.requester },
      decidedBy: r.decidedBy ? { id: r.decidedBy, name: x.decider ?? "" } : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      decidedAt: iso(r.decidedAt),
      availableAt: iso(r.availableAt),
      canRetry: retryable(r, manager),
    };
  }

  async function one(id: string, c: Caller): Promise<RequestDto> {
    const [x] = await selectRequests().where(eq(request.id, id));
    if (!x || (!manages(c) && x.r.personId !== c.personId)) throw new Problem(requestErrors.notFound);
    return dto(x, manages(c));
  }

  async function rowOf(id: string): Promise<RequestRow> {
    const [r] = await db.db.select().from(request).where(eq(request.id, id));
    if (!r) throw new Problem(requestErrors.notFound);
    return r;
  }

  const tell = async (tx: Tx, r: Pick<RequestRow, "id" | "personId">, type: string, data: unknown) => {
    for (const audience of [r.personId, "managers"]) await events.emit(tx, { type, subject: r.id, audience, data });
  };

  /**
   * The only code that changes `request.status` (spec §2): one conditional UPDATE. A status the table does not allow,
   * or a lost race, is `request.invalid-state`.
   */
  async function transition(
    tx: Tx,
    id: string,
    action: Action,
    actor: string | null,
    set: Partial<RequestRow> = {},
  ): Promise<RequestRow> {
    const t = contract.REQUEST_TRANSITIONS[action];
    const [r] = await tx
      .update(request)
      .set({ ...set, status: t.to, updatedAt: at() })
      .where(and(eq(request.id, id), inArray(request.status, [...t.from])))
      .returning();
    if (!r) throw new Problem(requestErrors.invalidState);
    await tell(tx, r, EVENT[action], { status: r.status });
    const kind = ACTIVITY[action];
    if (kind && actor) await audit.record(tx, { kind, actor, subject: r.id });
    return r;
  }

  // --- Targets ------------------------------------------------------------------------------------------------

  async function targetRow(id: string): Promise<TargetRow> {
    const [t] = await db.db.select().from(requestTarget).where(eq(requestTarget.id, id));
    if (!t) throw new Problem(requestErrors.targetNotFound);
    return t;
  }

  /** The service's 4K profile serves this target's kind. */
  const has4k = (t: Pick<TargetRow, "described" | "kind">) => !!t.described?.quality4k?.includes(t.kind);
  /** The scope fields the target's service takes; none before its first describe. */
  const scopesFor = (t: Pick<TargetRow, "described">): ScopeKey[] => t.described?.scopes ?? [];
  const webhooks = (t: Pick<TargetRow, "described">) => !!t.described?.capabilities.webhooks;
  /** The service's describe; set with the token, so a target without one has no token either. */
  function described(t: TargetRow): Describe {
    if (!t.described) throw new Problem(requestErrors.noSecret);
    return t.described;
  }
  /** The target's language for a lookup, when it has one (the service routes by it). */
  const lang = (t: TargetRow) => (t.language ? { language: t.language } : {});
  /** Which of the service's backends a call is for (CRP §3, HTTP): the target's kind and language. */
  const route = (t: TargetRow): Route => ({ kind: t.kind, ...(t.language ? { language: t.language } : {}) });

  function hookUrl(t: TargetRow): string {
    const secret = tokenbox.open(t.hookSecret, hookAd(t.id)) ?? "";
    return `${(t.hookBase ?? deps.publicUrl()).replace(/\/+$/, "")}/api/v1/request-targets/${t.id}/hooks/${secret}`;
  }

  /** Approved and processing requests per target: what removing it would fail (the admin page's confirm). */
  async function activeCounts(id?: string): Promise<Map<string, number>> {
    const rows = await db.db
      .select({ id: request.targetId, n: sql<number>`count(*)::int` })
      .from(request)
      .where(
        and(
          inArray(request.status, ["approved", "processing"]),
          id ? eq(request.targetId, id) : sql`${request.targetId} is not null`,
        ),
      )
      .groupBy(request.targetId);
    return new Map(rows.map((r) => [r.id ?? "", r.n]));
  }

  function targetDto(t: TargetRow, admin: boolean, active = 0): TargetDto {
    return {
      id: t.id,
      name: t.name,
      kind: t.kind,
      language: t.language,
      enabled: t.enabled,
      scopes: scopesFor(t),
      quality4k: has4k(t),
      config: admin
        ? {
            url: t.url,
            hasSecret: t.secret !== null,
            service: t.described ? { name: t.described.name, version: t.described.version } : null,
            webhooks: webhooks(t),
            libraries: t.libraries,
            hookUrl: hookUrl(t),
            hookBase: t.hookBase,
            hookConnectedAt: iso(t.hookConnectedAt),
            active,
            health: { ok: t.healthOk, code: t.healthCode, message: t.healthMessage, checkedAt: iso(t.healthAt) },
          }
        : null,
    };
  }

  /** The connection with the opened token; `request.target-no-secret` without one. Never logged or answered. */
  function connection(t: TargetRow) {
    const secret = t.secret ? tokenbox.open(t.secret, secretAd(t.id)) : undefined;
    if (!secret) throw new Problem(requestErrors.noSecret);
    return { url: t.url, secret };
  }

  /** Records the target's health when it changed (`health_at`: since when it is so). */
  async function health(t: TargetRow, err: CrpError | null, c?: Call) {
    // Only a call that says something about the target itself (key, network, connector) moves its health. Every
    // failed describe or test does (`invalid` there is the service's config: a name its backend lacks, no backend for
    // the route). From submit `invalid` is usually that one request (a title the backend refuses): health stays.
    const own = ["unreachable", "unauthorized", "internal"];
    if (err && !own.includes(err.code) && c !== "test" && c !== "describe") return;
    const code = err ? (CRP_PROBLEM[err.code] ?? requestErrors.internal).code : null;
    const message = err?.message || null;
    const same = t.healthOk === !err && t.healthCode === code;
    if (same && t.healthMessage === message) return;
    await db.db
      .update(requestTarget)
      .set({ healthOk: !err, healthCode: code, healthMessage: message, ...(same ? {} : { healthAt: at() }) })
      .where(eq(requestTarget.id, t.id));
  }

  /**
   * One CRP call over HTTP (the 20 s budget, the parsed answer); anything else a CrpError. Its message goes to admins
   * (the test's `detail`, the target's health), so a service that echoes the token gets it cut out here.
   */
  async function rpc<T>(conn: { url: string; secret: string }, c: Call, body: unknown, schema: z.ZodType<T>) {
    try {
      const ms = c === "search" ? SEARCH_MS : undefined;
      return await crp(() => callService(conn, c, body, { fetch: deps.fetch, ms }), schema);
    } catch (err) {
      const ce = err as CrpError;
      throw conn.secret ? new CrpError(ce.code, ce.message.replaceAll(conn.secret, "[token]")) : ce;
    }
  }
  /** The admin's Problem for a failed call: the code, with the service's own words (spec §2) as its detail. */
  const refused = (err: unknown) =>
    new Problem(CRP_PROBLEM[(err as CrpError).code] ?? requestErrors.internal, {}, (err as CrpError).message);

  /** One call against a stored target's service: its token, the parsed answer, the target's health. */
  async function call<T>(t: TargetRow, c: Call, body: unknown, schema: z.ZodType<T>) {
    const conn = connection(t);
    try {
      const out = await rpc(conn, c, body, schema);
      await health(t, null);
      return out;
    } catch (err) {
      const ce = err as CrpError;
      // The code only: a message may quote the backend, never the token, but logs stay terse anyway.
      log("warn", "request target call failed", { target: t.id, call: c, code: ce.code });
      await health(t, ce, c);
      throw ce;
    }
  }

  /** The service's describe for a kind (pairing): it must answer with this token and serve the kind. */
  async function describeFor(conn: { url: string; secret: string }, kind: Kind, stored?: TargetRow): Promise<Describe> {
    let d: Describe;
    try {
      d = await rpc(conn, "describe", {}, Describe);
    } catch (err) {
      // A stored target's own token failing says something about its health; a token just typed does not.
      if (stored) await health(stored, err as CrpError, "describe");
      throw refused(err);
    }
    if (!d.kinds.includes(kind)) throw new Problem(requestErrors.kindUnserved, { kind });
    return d;
  }

  function checkUrl(url: string, path = "url") {
    if (!CrpConnection.shape.url.safeParse(url).success)
      throw new Problem(kernelErrors.invalidInput, { issues: [{ path, message: "not an http(s) URL" }] });
  }

  async function checkLibraries(ids: string[]) {
    const known = new Set((await files.libraries()).map((l) => l.id));
    const bad = ids.find((l) => !known.has(l));
    if (bad)
      throw new Problem(kernelErrors.invalidInput, { issues: [{ path: "libraries", message: "unknown library" }] });
  }

  /** Runs a target write; the name and route unique indexes answer `request.target-taken`. */
  async function taken<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (unique(err).code === "23505") throw new Problem(requestErrors.targetTaken);
      throw err;
    }
  }

  const targetChanged = (tx: Tx, id: string) =>
    events.emit(tx, { type: "request-target.changed", subject: id, audience: "everyone" });

  const targets = {
    async list(c: Caller): Promise<TargetDto[]> {
      if (!isAdmin(c) && !mayRequest(c)) return [];
      const rows = await db.db.select().from(requestTarget).orderBy(asc(requestTarget.kind), asc(requestTarget.name));
      const active = isAdmin(c) ? await activeCounts() : new Map<string, number>();
      return rows.filter((t) => isAdmin(c) || t.enabled).map((t) => targetDto(t, isAdmin(c), active.get(t.id)));
    },

    /** The kinds an enabled target takes, whoever asks (only kinds, no target): lists of titles to wish for need one. */
    async wishKinds(): Promise<Set<Kind>> {
      const rows = await db.db
        .selectDistinct({ kind: requestTarget.kind })
        .from(requestTarget)
        .where(eq(requestTarget.enabled, true));
      return new Set(rows.map((r) => r.kind as Kind));
    },

    async get(id: string): Promise<TargetDto> {
      return targetDto(await targetRow(id), true, (await activeCounts(id)).get(id));
    },

    /** The page where an admin types the target's key (the agent only hands the link on). */
    async secretPage(id: string) {
      const t = await targetRow(id);
      return {
        open: `${deps.publicUrl().replace(/\/+$/, "")}/admin/requests/targets/${t.id}/secret`,
        hasSecret: !!t.secret,
      };
    },

    async create(input: TargetInput, by: string): Promise<TargetDto> {
      checkUrl(input.url);
      if (input.hookBase) checkUrl(input.hookBase, "hookBase");
      await checkLibraries(input.libraries);
      const id = newId("tg", now());
      const row: TargetRow = {
        id,
        name: input.name,
        kind: input.kind,
        language: input.language,
        // Disabled until its key is typed on the secret page (spec §3).
        enabled: false,
        url: input.url,
        secret: null,
        hookSecret: tokenbox.seal(randomBytes(32).toString("base64url"), hookAd(id)),
        described: null,
        libraries: input.libraries,
        hookBase: input.hookBase ?? null,
        hookConnectedAt: null,
        healthOk: null,
        healthCode: null,
        healthMessage: null,
        healthAt: null,
        createdAt: at(),
      };
      await taken(() =>
        db.db.transaction(async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext('catodi.request-targets'))`);
          const [n] = await tx.select({ n: sql<number>`count(*)::int` }).from(requestTarget);
          if ((n?.n ?? 0) >= MAX_TARGETS) throw new Problem(requestErrors.targetLimit);
          await tx.insert(requestTarget).values(row);
          await audit.record(tx, { kind: requestActivities.targetCreated, actor: by, subject: id });
          await targetChanged(tx, id);
        }),
      );
      return targetDto(row, true);
    },

    async update(id: string, patch: TargetPatch, by: string): Promise<TargetDto> {
      const t = await targetRow(id);
      if (patch.url !== undefined) checkUrl(patch.url);
      if (patch.hookBase) checkUrl(patch.hookBase, "hookBase");
      if (patch.libraries) await checkLibraries(patch.libraries);
      // A new URL clears the token and disables the target, so the token never goes to a host it was not typed for.
      const keyCleared = patch.url !== undefined && patch.url !== t.url;
      const secret = keyCleared ? null : t.secret;
      const enabled = keyCleared ? false : (patch.enabled ?? t.enabled);
      if (enabled && !secret) throw new Problem(requestErrors.noSecret);
      const set = {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.language !== undefined ? { language: patch.language } : {}),
        ...(patch.url !== undefined ? { url: patch.url } : {}),
        ...(patch.libraries ? { libraries: patch.libraries } : {}),
        ...(patch.hookBase !== undefined ? { hookBase: patch.hookBase } : {}),
        // The backend's webhook points at the old address (or was set up through the old host, or on the old
        // language's backend): set it up again.
        ...(keyCleared ||
        (patch.hookBase !== undefined && patch.hookBase !== t.hookBase) ||
        (patch.language !== undefined && patch.language !== t.language)
          ? { hookConnectedAt: null }
          : {}),
        secret,
        ...(keyCleared ? { described: null } : {}),
        enabled,
      };
      const [row] = await taken(() =>
        db.db.transaction(async (tx) => {
          const out = await tx.update(requestTarget).set(set).where(eq(requestTarget.id, id)).returning();
          await audit.record(tx, {
            kind: requestActivities.targetUpdated,
            actor: by,
            subject: id,
            params: { keyCleared },
          });
          await targetChanged(tx, id);
          return out;
        }),
      );
      if (!row) throw new Problem(requestErrors.targetNotFound);
      return targetDto(row, true, (await activeCounts(id)).get(id));
    },

    /** Removes a target; its approved and processing requests fail with `request.target-removed` and stay. */
    async remove(id: string, by: string): Promise<void> {
      await targetRow(id);
      await db.db.transaction(async (tx) => {
        const active = await tx
          .select({ id: request.id })
          .from(request)
          .where(and(eq(request.targetId, id), inArray(request.status, ["approved", "processing"])));
        for (const r of active)
          await transition(tx, r.id, "fail", null, { detailCode: "request.target-removed", detailMessage: null });
        await tx.delete(requestTarget).where(eq(requestTarget.id, id));
        await audit.record(tx, { kind: requestActivities.targetDeleted, actor: by, subject: id });
        await targetChanged(tx, id);
      });
    },

    /**
     * Stores the token typed on Catodi's page (the route did the step-up) once the service answers `describe` with it
     * and serves the target's kind (the pairing), and enables the target when its route is free.
     */
    async setSecret(id: string, value: string, by: string): Promise<void> {
      const t = await targetRow(id);
      const described = await describeFor({ url: t.url, secret: value }, t.kind);
      await db.db.transaction(async (tx) => {
        const [clash] = await tx
          .select({ id: requestTarget.id })
          .from(requestTarget)
          .where(
            and(
              eq(requestTarget.kind, t.kind),
              sql`coalesce(${requestTarget.language}, '') = ${t.language ?? ""}`,
              eq(requestTarget.enabled, true),
              sql`${requestTarget.id} <> ${id}`,
            ),
          );
        await tx
          .update(requestTarget)
          .set({ secret: tokenbox.seal(value, secretAd(id)), described, enabled: !clash })
          .where(eq(requestTarget.id, id));
        await audit.record(tx, { kind: requestActivities.secretSet, actor: by, subject: id });
        await targetChanged(tx, id);
      });
    },

    /** Has the service set up (or remove) the target's webhook at its backend (spec §7). */
    async hook(id: string, on: boolean, by: string): Promise<TargetDto> {
      const t = await targetRow(id);
      if (!webhooks(t)) throw new Problem(requestErrors.hookUnsupported);
      try {
        if (on) await call(t, "connectHook", { ...route(t), url: hookUrl(t) }, z.unknown());
        else await call(t, "disconnectHook", route(t), z.unknown());
      } catch (err) {
        if (err instanceof Problem) throw err;
        throw refused(err);
      }
      const [row] = await db.db.transaction(async (tx) => {
        const out = await tx
          .update(requestTarget)
          .set({ hookConnectedAt: on ? at() : null })
          .where(eq(requestTarget.id, id))
          .returning();
        await audit.record(tx, {
          kind: on ? requestActivities.hookConnected : requestActivities.hookDisconnected,
          actor: by,
          subject: id,
        });
        await targetChanged(tx, id);
        return out;
      });
      if (!row) throw new Problem(requestErrors.targetNotFound);
      return targetDto(row, true, (await activeCounts(id)).get(id));
    },

    /**
     * Tries a stored target (its URL and token; refreshes what it serves) or a typed address and token for a kind:
     * the service answers describe and test (every backend reachable, its config's names there).
     */
    async test(input: { targetId: string } | { url: string; secret: string; kind: Kind }) {
      const t = "targetId" in input ? await targetRow(input.targetId) : null;
      if (!t) checkUrl((input as { url: string }).url);
      const conn = t ? connection(t) : (input as { url: string; secret: string });
      const d = await describeFor(conn, t?.kind ?? (input as { kind: Kind }).kind, t ?? undefined);
      if (t) await db.db.update(requestTarget).set({ described: d }).where(eq(requestTarget.id, t.id));
      try {
        const kind = t?.kind ?? (input as { kind: Kind }).kind;
        // The target's route: the service tests the backend its lookups and submits will reach.
        const r = t ? await call(t, "test", route(t), TestResult) : await rpc(conn, "test", { kind }, TestResult);
        return {
          ...r,
          kinds: d.kinds,
          scopes: d.scopes,
          webhooks: d.capabilities.webhooks,
          quality4k: !!d.quality4k?.includes(kind),
        };
      } catch (err) {
        throw refused(err);
      }
    },
  };

  // --- Choosing a target --------------------------------------------------------------------------------------

  async function enabledTargets(kind: Kind): Promise<TargetRow[]> {
    return db.db
      .select()
      .from(requestTarget)
      .where(and(eq(requestTarget.kind, kind), eq(requestTarget.enabled, true)))
      .orderBy(asc(requestTarget.name));
  }

  /** spec §4.2: targetId; else the language's target; else the profile's audio languages, the any-language one, the only one. */
  async function chooseTarget(kind: Kind, c: Caller, language?: string, targetId?: string): Promise<TargetRow> {
    const all = await enabledTargets(kind);
    if (targetId) {
      const t = all.find((x) => x.id === targetId);
      if (!t) throw new Problem(requestErrors.noTarget);
      return t;
    }
    const byLang = (l: string) => all.find((t) => t.language === l);
    const any = all.find((t) => t.language === null);
    const t = language
      ? (byLang(language) ?? any)
      : (c.audio.map(byLang).find((x) => x) ?? any ?? (all.length === 1 ? all[0] : undefined));
    if (!t) throw new Problem(requestErrors.noTarget);
    return t;
  }

  // --- What is missing ----------------------------------------------------------------------------------------

  type Described = NonNullable<Awaited<ReturnType<RequestCatalog["describe"]>>>;
  type Have = Awaited<ReturnType<RequestCatalog["have"]>>;

  const libs = (t: Pick<TargetRow, "libraries"> | null) => (t?.libraries.length ? t.libraries : null);
  const langHave = (h: Have, lang: string | null) => (lang ? h.languages.filter((l) => l.lang === lang) : h.languages); // null: any language counts

  /** Series: the aired, non-special seasons (or those asked) that miss an aired episode in the language; before it starts, all. */
  function missingSeasons(d: Described, h: Have, lang: string | null, asked: number[] | null): number[] {
    const have = langHave(h, lang);
    const items = (n: number) => Math.max(0, ...have.map((l) => l.seasons.find((s) => s.number === n)?.items ?? 0));
    // A series that has not started: all of it is to come, none of it is there.
    if (!asked && d.waiting) return d.seasons.filter((s) => s.number > 0).map((s) => s.number);
    return d.seasons
      .filter((s) => (asked ? asked.includes(s.number) : s.number > 0))
      .filter((s) => s.aired > 0 && items(s.number) < s.aired)
      .map((s) => s.number);
  }

  const movieThere = (h: Have, lang: string | null) => !!h.titleId && langHave(h, lang).some((l) => l.items > 0);

  /** Single episodes the library does not have in the language (an episode counts once some language row lists it). */
  function missingEpisodes(h: Have, lang: string | null, asked: Episode[]): Episode[] {
    const have = langHave(h, lang);
    return asked.filter(
      (e) => !have.some((l) => l.seasons.find((s) => s.number === e.season)?.episodes?.includes(e.episode)),
    );
  }

  type Asked = Pick<RequestRow, "subject" | "kind" | "name" | "artist" | "releases">;
  /** The same thing: the same subject, or (music) the same name and artist under the other catalogue's ID. */
  const sameAs = (a: Named, b: Named) => a.subject === b.subject || !!catalog?.same?.(a, b);
  /** What requests for one thing wait for each other under: music is matched by name, so by its kind. */
  const lock = (tx: Tx, x: Pick<Asked, "subject" | "kind">) =>
    tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`catodi.requests:${catalog?.same ? x.kind : x.subject}`}))`);

  /**
   * What active requests for a subject cover at a target: the seasons and single episodes (`all`: everything). A
   * request again is covered only by another request again, an artist's new albums only by the same wish.
   */
  async function covered(tx: Tx | Db["db"], x: Asked, targetId: string, again: boolean) {
    const found = await tx
      .select({
        id: request.id,
        subject: request.subject,
        name: request.name,
        artist: request.artist,
        seasons: request.seasons,
        episodes: request.episodes,
        kind: request.kind,
      })
      .from(request)
      .where(
        and(
          catalog?.same ? eq(request.kind, x.kind) : eq(request.subject, x.subject),
          eq(request.targetId, targetId),
          inArray(request.status, x.releases === "new" ? WATCHING : ACTIVE),
          x.releases ? eq(request.releases, x.releases) : undefined,
          again ? isNotNull(request.again) : isNull(request.again),
        ),
      );
    const rows = found.filter((r) => sameAs(x, r));
    const all = rows.find((r) => r.kind !== "series" || (!r.seasons && !r.episodes));
    const seasons = new Set(rows.flatMap((r) => r.seasons ?? []));
    const episodes = new Set(rows.flatMap((r) => (r.episodes ?? []).map(epKey)));
    const has = (e: Episode) => seasons.has(e.season) || episodes.has(epKey(e));
    return { rows, all: all?.id ?? null, seasons, has };
  }

  // shortcut: in memory until asked for (the request's row keeps it then); after a restart the person searches again.
  const hits = new Map<string, Found>();
  function remember(f: Found) {
    hits.delete(f.subject);
    hits.set(f.subject, f);
    if (hits.size > FOUND_MAX) hits.delete(hits.keys().next().value as string);
  }

  /** What a target's own subject is called: from its search, else from a request for it. */
  async function foundOf(subject: string): Promise<Found | undefined> {
    if (!ownSubject(subject)) return;
    const hit = hits.get(subject);
    if (hit) return hit;
    const [r] = await db.db
      .select({
        subject: request.subject,
        name: request.name,
        artist: request.artist,
        year: request.year,
        posterUrl: request.posterUrl,
      })
      .from(request)
      .where(eq(request.subject, subject))
      .limit(1);
    return r && { ...r, posterUrl: r.posterUrl ?? undefined };
  }

  const needCatalog = (): RequestCatalog => {
    const cat = catalog;
    if (!cat) throw new Problem(requestErrors.noTarget);
    return {
      same: cat.same,
      search: cat.search,
      describe: async (s, l) => {
        const found = await foundOf(s);
        const d = await cat.describe(s, l, found);
        return d && { ...d, artist: d.artist ?? found?.artist ?? null };
      },
      have: async (s, l, since) => cat.have(s, l, since, await foundOf(s)),
    };
  };

  function kindOf(subject: string): Kind {
    const k = subjectKind(subject);
    if (!k) throw new Problem(requestErrors.invalidScope, { subject: "kind" });
    return k;
  }

  /** The CRP scope of a stored request. `releases: "all"` is the default, so it is left out (CRP §2, §9). */
  const scopeOf = (r: RequestRow): Scope => ({
    ...(r.seasons ? { seasons: r.seasons } : {}),
    ...(r.episodes ? { episodes: r.episodes } : {}),
    ...(r.releases === "new" ? { releases: r.releases } : {}),
  });

  /** Whether the catalogue says it is not out yet, in the requester's language (their country's dates). */
  async function waitingOf(r: RequestRow) {
    const [p] = await db.db.select({ language: person.language }).from(person).where(eq(person.id, r.personId));
    return (await needCatalog().describe(r.subject, p?.language ?? "en"))?.waiting;
  }

  // --- Sending ------------------------------------------------------------------------------------------------

  /** Submit (CRP §3; `not-found` there is `request.not-at-target`); `send` on success, `fail` with the code otherwise. */
  async function send(id: string): Promise<RequestRow> {
    const r = await rowOf(id);
    if (r.status !== "approved") return r;
    const t = r.targetId ? await targetRow(r.targetId).catch(() => null) : null;
    /** The transition, or null when the request left `approved` meanwhile (cancelled during the submit). */
    const step = (action: Action, set: Partial<RequestRow>) =>
      db.db
        .transaction((tx) => transition(tx, id, action, null, set))
        .catch((err) => {
          if (err instanceof Problem && err.def === requestErrors.invalidState) return null;
          throw err;
        });
    const fail = async (code: string, message: string | null) =>
      (await step("fail", { detailCode: code, detailMessage: message })) ?? rowOf(id);
    if (!t) return fail("request.target-removed", null);
    // Turned off after the approval (the sync job's resend): never sent there.
    if (!t.enabled) return fail("request.no-target", null);
    if (!t.secret) return fail("request.target-no-secret", null);
    const subjects = uniq([r.subject, ...r.alt]).slice(0, 5);
    try {
      const input = ServiceSubmit.parse({
        subjects,
        scope: scopeOf(r),
        // The target's route, as for lookup and the hooks: the service picks the same backend (CRP §3).
        ...lang(t),
        // Always as asked: a service without a 4K profile answers `invalid`, never a silent HD copy.
        ...(r.quality === "4k" ? { quality: "4k" } : {}),
      });
      const { externalRef } = await call(t, "submit", input, SubmitResult);
      const waiting = await waitingOf(r).catch(() => null);
      const sent = await step("send", {
        externalRef,
        sentAt: at(),
        phase: waiting ? waitingFor(waiting.expected) : null,
        detailCode: null,
        detailMessage: null,
      });
      if (!sent) {
        // Cancelled or declined while the target took it: it knows the title now, so it is asked to let go of it.
        const left = await rowOf(id);
        if (left.status === "cancelled" || left.status === "declined") await withdraw({ ...r, externalRef });
        return left;
      }
      // An artist's new releases only: the target watches from now on, so the request is done once it took it.
      if (r.kind !== "artist" || r.releases !== "new") return sent;
      const titleId = (await needCatalog().have(r.subject, libs(t))).titleId;
      return (await step("arrive", { titleId, availableAt: at() })) ?? (await rowOf(id));
    } catch (err) {
      if (err instanceof Problem) throw err;
      // Not the connector's answer (a parse or a database error): stored as internal, never `target-undefined`.
      const ce = err instanceof CrpError ? err : new CrpError("internal", String((err as Error)?.message ?? err));
      return fail(failCode(ce.code), ce.message.slice(0, 500));
    }
  }

  /**
   * After a cancel or decline of a sent request: the target unmonitors what no other open request there still wants
   * (CRP `withdraw`). Best effort: a failure is logged and moves the target's health, never the cancel.
   */
  async function withdraw(r: RequestRow) {
    if (!r.externalRef || !r.targetId) return;
    const t = await targetRow(r.targetId).catch(() => null);
    if (!t?.secret || !t.described?.capabilities.withdraw) return;
    const others = await db.db
      .select({ seasons: request.seasons, episodes: request.episodes })
      .from(request)
      .where(
        and(
          eq(request.targetId, t.id),
          or(eq(request.externalRef, r.externalRef), eq(request.subject, r.subject)),
          inArray(request.status, ["pending", "approved", "processing"]),
          ne(request.id, r.id),
        ),
      );
    let scope = scopeOf(r);
    if (others.length) {
      // Only a series' seasons and episodes can be split; anything else another request still wants stays.
      if (r.kind !== "series" || (!r.seasons && !r.episodes) || others.some((o) => !o.seasons && !o.episodes)) return;
      // A season stays while another wants it whole or one of its episodes; an episode while another wants it.
      const whole = new Set(others.flatMap((o) => o.seasons ?? []));
      const touched = new Set(others.flatMap((o) => (o.episodes ?? []).map((e) => e.season)));
      const eps = new Set(others.flatMap((o) => (o.episodes ?? []).map(epKey)));
      const s = r.seasons?.filter((n) => !whole.has(n) && !touched.has(n)) ?? [];
      const e = r.episodes?.filter((x) => !whole.has(x.season) && !eps.has(epKey(x))) ?? [];
      if (!s.length && !e.length) return;
      scope = { ...(s.length ? { seasons: s } : {}), ...(e.length ? { episodes: e } : {}) };
    }
    await call(t, "withdraw", { externalRef: r.externalRef, scope }, z.unknown()).catch(() => {});
  }

  // --- Files an admin changed ---------------------------------------------------------------------------------

  /**
   * The targets that fill a library: those that list it, else the ones that list none and ask for its language (or
   * any), or the kind's only one. `unsure`: a target may fill it, but which one its language does not tell.
   */
  async function filling(kind: Kind, library: string) {
    const all = await enabledTargets(kind);
    const lang = (await files.libraries()).find((l) => l.id === library)?.language ?? null;
    const open = all.filter((t) => !t.libraries.length);
    const ts = all.filter((t) =>
      t.libraries.length ? t.libraries.includes(library) : !t.language || t.language === lang || all.length === 1,
    );
    return { ts, unsure: !ts.length && open.length > 0 && !lang };
  }

  /**
   * Whether the service behind a library learns of changed files: `told`; `cannot` (it does not take them yet, or no
   * target can be picked), so it may download again what it misses; null: nothing downloads for it.
   */
  async function toldOf(kind: Kind, library: string): Promise<"told" | "cannot" | null> {
    const { ts, unsure } = await filling(kind, library);
    if (unsure || ts.some((t) => !t.described?.capabilities.changed)) return "cannot";
    return ts.length ? "told" : null;
  }

  /** Queues one call per target that fills the library (or the one the title went to). */
  async function filesChanged(c: FilesChanged): Promise<void> {
    const src = (await filling(c.kind, c.library)).ts;
    const dst = c.to ? (await filling(c.kind, c.to.library)).ts : [];
    const both = (x: TargetRow) => dst.some((t) => t.id === x.id);
    const stay = (folder: string | null) => (folder ? { folder: { from: folder, to: folder } } : {});
    const calls: [TargetRow, Omit<ChangedCall, "subjects" | "language">][] = [
      ...src.map((t): [TargetRow, Omit<ChangedCall, "subjects" | "language">] => {
        if (!c.to) return [t, { ...stay(c.folder), ...(c.gone ? { unwanted: c.gone } : {}) }];
        // The target the title left, or one that cannot be told which folder to follow, has nothing to look for.
        if (!both(t) || !c.folder || !c.to.folder) return [t, { ...stay(c.folder), unwanted: {} }];
        return [t, { folder: { from: c.folder, to: c.to.folder } }];
      }),
      ...dst
        .filter((t) => !src.some((s) => s.id === t.id))
        .map((t): [TargetRow, Omit<ChangedCall, "subjects" | "language">] => [t, stay(c.to?.folder ?? null)]),
    ];
    for (const [t, body] of calls)
      if (t.described?.capabilities.changed)
        await jobs.enqueue(CHANGED, { target: t.id, body: { subjects: uniq(c.subjects).slice(0, 5), ...body } });
  }

  /**
   * One queued call; the job retries until the service answered. A refusal (`invalid`) would be refused again.
   * shortcut: two renames of one title while the service is down may be told in the wrong order, the title is then no
   * longer followed there; queue them per title if a household hits it.
   */
  async function tellChanged({ target, body }: { target: string; body: ChangedCall }): Promise<void> {
    const t = await targetRow(target).catch(() => null);
    if (!t?.enabled || !t.secret) return;
    try {
      await call(t, "changed", { ...body, ...lang(t) }, z.unknown());
    } catch (err) {
      const { code, message } = err as CrpError;
      throw Object.assign(new Error(message), { code: failCode(code), retryable: code !== "invalid" });
    }
  }

  // --- Availability -------------------------------------------------------------------------------------------

  /** Whether the library now holds a request in its language, inside its target's libraries (spec §6). */
  async function holds(r: RequestRow, t: TargetRow | null): Promise<string | null> {
    const cat = needCatalog();
    // A request again: only a file newer than the request counts (the old one is why it was asked again).
    let h = await cat.have(r.subject, libs(t), r.again ? r.createdAt : undefined);
    // A target's own item is known by its name there, which the files that came since may carry shorter (`since`).
    if (!h.titleId && !r.again && ownSubject(r.subject)) h = await cat.have(r.subject, libs(t), r.createdAt);
    // An artist's albums: the library never says "all of them"; the sync job flips it once the target is done.
    if (!h.titleId || r.kind === "artist") return null;
    if (r.kind !== "series") return movieThere(h, r.language) ? h.titleId : null;
    const d = await cat.describe(r.subject, "en");
    if (!d) return null;
    if (r.episodes) {
      // Single episodes: every aired one in the language (an episode up to the season's aired count has aired).
      const aired = r.episodes.filter((e) => e.episode <= (d.seasons.find((s) => s.number === e.season)?.aired ?? 0));
      return aired.length && !missingEpisodes(h, r.language, aired).length ? h.titleId : null;
    }
    // Unaired seasons do not hold a request back, but one whose scope has nothing aired yet waits for the target.
    const scope = d.seasons.filter((s) => (r.seasons ? r.seasons.includes(s.number) : s.number > 0));
    if (!scope.some((s) => s.aired > 0)) return null;
    return missingSeasons(d, h, r.language, r.seasons).length === 0 ? h.titleId : null;
  }

  /**
   * The availability check for every active request, or those of some subjects, or those a scan of one library can
   * hold (their target lands files there, or in every library); flips what the library has.
   */
  async function recheck(subjects?: string[], library?: string): Promise<number> {
    if (!catalog) return 0;
    const reaches = db.db
      .select({ id: requestTarget.id })
      .from(requestTarget)
      .where(
        sql`${requestTarget.libraries} = '[]'::jsonb or ${requestTarget.libraries} @> jsonb_build_array(${library ?? ""}::text)`,
      );
    const rows = await db.db
      .select()
      .from(request)
      .where(
        and(
          inArray(request.status, ACTIVE),
          subjects ? inArray(request.subject, subjects) : undefined,
          library ? or(isNull(request.targetId), inArray(request.targetId, reaches)) : undefined,
        ),
      );
    const byTarget = new Map<string, TargetRow | null>();
    let flipped = 0;
    for (const r of rows) {
      const key = r.targetId ?? "";
      if (!byTarget.has(key)) byTarget.set(key, r.targetId ? await targetRow(r.targetId).catch(() => null) : null);
      try {
        const titleId = await holds(r, byTarget.get(key) ?? null);
        if (!titleId) continue;
        await db.db.transaction((tx) => transition(tx, r.id, "arrive", null, { titleId, availableAt: at() }));
        flipped++;
      } catch (err) {
        if (!(err instanceof Problem && err.def === requestErrors.invalidState))
          log("warn", "availability check failed", { request: r.id, err });
      }
    }
    return flipped;
  }

  // --- The sync job -------------------------------------------------------------------------------------------

  async function sync(): Promise<{ polled: number; resent: number; available: number }> {
    // What each service serves (scopes, webhooks, 4K) changes with its config file: one describe per target.
    const live = await db.db
      .select()
      .from(requestTarget)
      .where(and(eq(requestTarget.enabled, true), sql`${requestTarget.secret} is not null`));
    for (const t of live) {
      const d = await call(t, "describe", {}, Describe).catch(() => null);
      if (d) await db.db.update(requestTarget).set({ described: d }).where(eq(requestTarget.id, t.id));
    }
    const processing = await db.db
      .select()
      .from(request)
      .where(eq(request.status, "processing"))
      .orderBy(sql`${request.polledAt} asc nulls first`, asc(request.id))
      .limit(SYNC_BATCH);
    // Complete at the target and still not available here: no webhook said a file arrived (Tidarr has none, an arr's
    // may point at an old address). The first time, the target's libraries are scanned (one queued scan per target per
    // run); the availability check then finds the files. Only the first time: a request the library never matches must
    // not rescan it every 5 minutes.
    const scanned = new Set<string>();
    for (const r of processing) {
      const t = r.targetId ? await targetRow(r.targetId).catch(() => null) : null;
      if (!t || !r.externalRef) continue;
      try {
        const s = await call(t, "status", { externalRef: r.externalRef, scope: scopeOf(r) }, StatusResult);
        // The catalogue is down: the last wait stands.
        const phase =
          s.phase.kind === "waiting" || s.phase.kind === "not-found"
            ? await waitingOf(r).then(
                (w) => expectedPhase(s.phase, r.kind, w, now()),
                () =>
                  r.phase?.kind === "waiting"
                    ? withoutFlag(r.phase)
                    : s.phase.kind === "waiting"
                      ? waitingFor(null)
                      : s.phase,
              )
            : s.phase;
        await db.db.transaction(async (tx) => {
          await tx
            .update(request)
            .set({ phase: { ...phase, ...(s.complete ? { complete: true as const } : {}) }, polledAt: at() })
            .where(eq(request.id, r.id));
          if (phaseMoved(r.phase, phase)) await tell(tx, r, "request.phase-changed", { phase });
        });
        if (s.complete && !r.phase?.complete && !scanned.has(t.id)) {
          scanned.add(t.id);
          await scanTargetLibraries(t);
        }
        // An artist's albums: done at the target and the library has the artist (spec §6).
        if (s.complete && r.kind === "artist") {
          const titleId = (await needCatalog().have(r.subject, libs(t))).titleId;
          if (titleId)
            await db.db.transaction((tx) => transition(tx, r.id, "arrive", null, { titleId, availableAt: at() }));
        }
      } catch (err) {
        const ce = err as CrpError;
        if (ce instanceof CrpError && ce.code === "gone")
          await db.db
            .transaction((tx) =>
              transition(tx, r.id, "fail", null, { detailCode: "request.target-gone", detailMessage: ce.message }),
            )
            .catch(() => {});
        // Unreachable and the rest keep the last phase; the target's health shows it.
        else await db.db.update(request).set({ polledAt: at() }).where(eq(request.id, r.id));
      }
    }
    // A crash between approve and send leaves `approved`: send again after 5 minutes.
    const stuck = await db.db
      .select({ id: request.id })
      .from(request)
      .where(and(eq(request.status, "approved"), lt(request.updatedAt, new Date(now() - SYNC_MS))));
    for (const r of stuck) await send(r.id);
    return { polled: processing.length, resent: stuck.length, available: await recheck() };
  }

  // --- The webhook door ---------------------------------------------------------------------------------------

  async function scanTargetLibraries(t: TargetRow) {
    const ids = t.libraries.length ? t.libraries : (await files.libraries()).map((l) => l.id);
    for (const id of ids) await files.scan(id, "system").catch(() => {});
  }

  /** `POST /api/v1/request-targets/{tg}/hooks/{secret}` (spec §7). Answers nothing; throws the problems. */
  async function hook(tg: string, secret: string, body: unknown): Promise<void> {
    const [t] = await db.db.select().from(requestTarget).where(eq(requestTarget.id, tg));
    const want = t?.enabled ? tokenbox.open(t.hookSecret, hookAd(t.id)) : undefined;
    const a = Buffer.from(secret);
    const b = Buffer.from(want ?? "\0".repeat(a.length + 1));
    if (!t || !want || a.length !== b.length || !timingSafeEqual(a, b)) throw new Problem(requestErrors.hookInvalid);
    const hits = (hookHits.get(t.id) ?? []).filter((x) => x > now() - 60_000);
    if (hits.length >= HOOKS_PER_MINUTE) throw new Problem(requestErrors.hookThrottled);
    hookHits.set(t.id, [...hits, now()]);
    if (!webhooks(t)) return;
    const hook = { body };
    let signals: z.infer<typeof Signals>;
    try {
      signals = await rpc(connection(t), "ingest", { ...route(t), hook }, Signals);
    } catch (err) {
      // Something changed at the backend all the same: a library scan finds it.
      log("warn", "webhook not understood", { target: t.id, code: (err as CrpError).code });
      return scanTargetLibraries(t);
    }
    await signal(t, signals);
  }

  /**
   * Signals into core/files (spec §7): one-folder rescans and exact move pairs; a path outside every library folder
   * scans the target's libraries. The service already mapped the backend's paths to this server's (its path map).
   */
  async function signal(t: TargetRow, signals: z.infer<typeof Signals>) {
    let wide = false;
    const folder = async (p: string) => {
      if (!(await files.rescanFolder(dirname(p)))) wide = true;
    };
    for (const s of signals) {
      if (s.type === "file.imported") {
        if (s.replaces) await folder(s.replaces);
        await folder(s.path);
      } else if (s.type === "file.deleted") await folder(s.path);
      else {
        if (!(await files.moved(s.from, s.to)).length) wide = true;
      }
    }
    if (wide) await scanTargetLibraries(t);
  }

  // --- Requests -----------------------------------------------------------------------------------------------

  async function find(c: Caller, subject: string): Promise<RequestFind> {
    const kind = kindOf(subject);
    const cat = needCatalog();
    const d = await cat.describe(subject, c.language);
    if (!d) throw new Problem(requestErrors.notAtTarget);
    const all = await cat.have(subject, c.libraries);
    // Who may not request (a kids profile, no `request` flag) sees no targets, no requests and causes no lookups.
    const may = mayRequest(c) || manages(c);
    const ts = may ? await enabledTargets(kind) : [];
    const mine = await chooseTarget(kind, c).catch(() => null);
    ts.sort((a, b) => Number(b.id === mine?.id) - Number(a.id === mine?.id));
    const fits = await Promise.all(
      ts.map(async (t) => {
        const base = { id: t.id, name: t.name, language: t.language, scopes: scopesFor(t), quality: null };
        const h = await cat.have(subject, libs(t));
        const missing = kind === "series" ? missingSeasons(d, h, t.language, null) : null;
        // An artist is never "available": more albums can always come.
        const there = kind === "artist" ? false : kind !== "series" ? movieThere(h, t.language) : missing?.length === 0;
        // Available and requested can still be asked for again (`again`): `existing` says better-quality can go.
        const again = { ...base, quality: has4k(t) ? ("existing" as const) : null };
        if (there) return { ...again, state: "available" as const, seasons: kind === "series" ? [] : null };
        const asked = { subject, kind, name: d.name, artist: d.artist ?? null };
        const cov = await covered(db.db, { ...asked, releases: kind === "artist" ? "all" : null }, t.id, false);
        const left = missing?.filter((n) => !cov.seasons.has(n)) ?? null;
        if (cov.all || (left && !left.length)) return { ...again, state: "requested" as const, seasons: left };
        try {
          const lk = await call(
            t,
            "lookup",
            { subjects: uniq([subject, ...d.alt]).slice(0, 5), ...lang(t) },
            LookupResult,
          );
          // HD or 4K only for a new entry at the target: an existing one keeps its profile (spec §4.4).
          const quality = has4k(t) ? (lk.externalRef ? ("existing" as const) : ("choose" as const)) : null;
          return { ...base, state: "requestable" as const, seasons: left, quality };
        } catch (err) {
          if (err instanceof Problem) throw err;
          return {
            ...base,
            state: (err as CrpError).code === "not-found" ? ("not-found" as const) : ("unreachable" as const),
            seasons: null,
          };
        }
      }),
    );
    const active = may
      ? await db.db
          .select()
          .from(request)
          .where(and(eq(request.subject, subject), inArray(request.status, ACTIVE)))
          .orderBy(asc(request.createdAt))
      : [];
    return {
      subject,
      kind,
      name: d.name,
      year: d.year,
      overview: d.overview,
      posterUrl: d.posterUrl,
      seasons: d.seasons.map((s) => ({ number: s.number, episodes: s.episodes })),
      waiting: d.waiting ?? null,
      titleId: all.titleId,
      languages: all.languages.map((l) => ({ lang: l.lang, items: l.items, of: l.of })),
      targets: fits,
      requests: active.map((r) => ({
        id: r.id,
        status: r.status,
        seasons: r.seasons ?? null,
        episodes: r.episodes ?? null,
        language: r.language,
        own: r.personId === c.personId,
      })),
    };
  }

  async function create(c: Caller, input: RequestInput): Promise<RequestDto> {
    if (!mayRequest(c)) throw new Problem(requestErrors.notAllowed);
    const kind = kindOf(input.subject);
    const cat = needCatalog();
    const t = await chooseTarget(kind, c, input.language, input.targetId);
    // Music has no languages to ask for: any copy of an album holds it.
    const music = kind === "album" || kind === "track" || kind === "artist";
    const language = music ? null : (t.language ?? input.language ?? c.audio[0] ?? null);
    // Seasons and episodes only for a series, not both at once; releases only for an artist (spec §4.3).
    if (kind !== "series" && (input.seasons || input.episodes)) throw new Problem(requestErrors.invalidScope);
    if (input.seasons && input.episodes) throw new Problem(requestErrors.invalidScope, { scope: "episodes" });
    if (kind !== "artist" && input.releases) throw new Problem(requestErrors.invalidScope, { scope: "releases" });
    // An artist is never "had" (more albums can come), so there is nothing to ask for again.
    if (kind === "artist" && input.again) throw new Problem(requestErrors.invalidScope, { scope: "again" });
    const again = input.again ?? null;
    // Better quality is 4K: from the target's 4K profile, also for the entry it has already (spec §4.4).
    const quality = again?.problem === "better-quality" ? "4k" : (input.quality ?? "hd");
    const releases = kind === "artist" ? (input.releases ?? "all") : null;
    // A scope the target's service does not list never reaches it (CRP §2): `all` is what every artist backend does.
    const lacking = unsupported(described(t), {
      ...(input.episodes ? { episodes: input.episodes } : {}),
      ...(releases === "new" ? { releases } : {}),
    });
    if (lacking.length) throw new Problem(requestErrors.invalidScope, { scope: lacking[0] });
    const d = await cat.describe(input.subject, c.language);
    if (!d) throw new Problem(requestErrors.notAtTarget);
    // 4K needs the target's 4K profile and a new entry there; an existing entry keeps its profile (spec §4.4).
    if (quality === "4k") {
      if (!has4k(t)) throw new Problem(requestErrors.qualityUnavailable);
      if (!again) {
        const lk = await call(
          t,
          "lookup",
          { subjects: uniq([input.subject, ...d.alt]).slice(0, 5), ...lang(t) },
          LookupResult,
        );
        if (lk.externalRef) throw new Problem(requestErrors.qualityUnavailable);
      }
    }
    const asked = input.seasons ? uniq(input.seasons).sort((a, b) => a - b) : null;
    for (const n of asked ?? [])
      if (!d.seasons.some((s) => s.number === n)) throw new Problem(requestErrors.invalidScope, { season: n });
    const askedEps = input.episodes ? sortEpisodes(input.episodes) : null;
    for (const e of askedEps ?? [])
      if (!d.seasons.some((s) => s.number === e.season && e.episode <= s.episodes))
        throw new Problem(requestErrors.invalidScope, { season: e.season, episode: e.episode });
    const h = await cat.have(input.subject, libs(t));
    let seasons: number[] | null = null;
    let episodes: Episode[] | null = null;
    if (again) {
      // Asked again: the scope as asked, whatever the library holds (null seasons: the whole series).
      episodes = askedEps;
      seasons = askedEps ? null : asked;
    } else if (askedEps) {
      // The library's episodes in the language are left out; unaired ones stay (the target monitors them).
      episodes = missingEpisodes(h, language, askedEps);
      if (!episodes.length) throw new Problem(requestErrors.alreadyAvailable, { titleId: h.titleId });
    } else if (kind === "series") {
      const missing = missingSeasons(d, h, language, asked);
      // Asked seasons TMDB lists but that have not aired yet are kept: the target monitors them.
      const future = (asked ?? []).filter((n) => !(d.seasons.find((s) => s.number === n)?.aired ?? 0));
      const want = uniq([...missing, ...future]).sort((a, b) => a - b);
      if (!want.length) throw new Problem(requestErrors.alreadyAvailable, { titleId: h.titleId });
      // Nothing of it in the language and no seasons asked: the whole series (later seasons too).
      const nothing = langHave(h, language).every((l) => l.items === 0);
      seasons = !asked && nothing ? null : want;
    } else if (kind !== "artist" && movieThere(h, language))
      // An artist is never already there: more albums can come (spec §4a).
      throw new Problem(requestErrors.alreadyAvailable, { titleId: h.titleId });
    const auto = c.flags.autoApprove || manages(c);
    const id = newId("rq", now());
    await db.db.transaction(async (tx) => {
      const asked = { subject: input.subject, kind, name: d.name, artist: d.artist ?? null, releases };
      await lock(tx, asked);
      const cov = await covered(tx, asked, t.id, !!again);
      if (cov.all) throw new Problem(requestErrors.alreadyRequested, { requestId: cov.all });
      if (episodes) {
        const left = episodes.filter((e) => !cov.has(e));
        if (!left.length) throw new Problem(requestErrors.alreadyRequested, { requestId: cov.rows[0]?.id ?? null });
        episodes = left;
      } else if (kind === "series") {
        const all = seasons ?? d.seasons.filter((s) => s.number > 0).map((s) => s.number);
        const left = all.filter((n) => !cov.seasons.has(n));
        if (!left.length) throw new Problem(requestErrors.alreadyRequested, { requestId: cov.rows[0]?.id ?? null });
        if (left.length < all.length) seasons = left;
      }
      const stamp = at();
      const row = {
        id,
        personId: c.personId,
        subject: input.subject,
        alt: d.alt.filter((a) => a !== input.subject).slice(0, 4),
        kind,
        seasons,
        episodes,
        releases,
        quality,
        again,
        language,
        name: d.name,
        artist: d.artist ?? null,
        year: d.year,
        posterUrl: d.posterUrl,
        titleId: h.titleId,
        status: (auto ? "approved" : "pending") as Status,
        targetId: t.id,
        decidedBy: auto ? c.personId : null,
        decidedAt: auto ? stamp : null,
        createdAt: stamp,
        updatedAt: stamp,
      };
      await tx.insert(request).values(row);
      await tell(tx, row, "request.created", { status: row.status });
      await audit.record(tx, { kind: requestActivities.created, actor: c.actor, subject: id });
    });
    if (auto) await send(id);
    return one(id, c);
  }

  async function list(
    c: Caller,
    q: { status?: string; mine?: "true" | "false"; since?: string; cursor?: string; limit: number },
  ) {
    const statuses = q.status?.split(",").filter((s): s is Status => contract.RequestStatus.safeParse(s).success);
    const own = !manages(c) || q.mine === "true";
    const [cu, ci] = q.cursor ? Buffer.from(q.cursor, "base64url").toString().split("|") : [];
    if (q.cursor && !(cu && ci && Number.isFinite(Date.parse(cu))))
      throw new Problem(kernelErrors.invalidInput, {
        issues: [{ path: "cursor", message: "not a cursor of this list" }],
      });
    const rows = await selectRequests()
      .where(
        and(
          own ? eq(request.personId, c.personId) : undefined,
          statuses ? (statuses.length ? inArray(request.status, statuses) : sql`false`) : undefined,
          q.since ? gt(request.updatedAt, new Date(q.since)) : undefined,
          cu && ci
            ? or(lt(request.updatedAt, new Date(cu)), and(eq(request.updatedAt, new Date(cu)), lt(request.id, ci)))
            : undefined,
        ),
      )
      .orderBy(desc(request.updatedAt), desc(request.id))
      .limit(q.limit + 1);
    const items = rows.slice(0, q.limit).map((x) => dto(x, manages(c)));
    const last = rows.length > q.limit ? rows[q.limit - 1]?.r : undefined;
    return {
      items,
      nextCursor: last ? Buffer.from(`${last.updatedAt.toISOString()}|${last.id}`).toString("base64url") : null,
    };
  }

  const requireManager = (c: Caller) => {
    if (!manages(c)) throw new Problem(requestErrors.notFound);
  };

  /** An artist's new albums, switched on: available once sent, and on until someone switches it off. */
  const standing = (r: Pick<RequestRow, "releases" | "status">) => r.releases === "new" && r.status === "available";

  /** Switches them off, at the target first: what still comes there is never shown as off. */
  async function stop(c: Caller, r: RequestRow): Promise<RequestDto> {
    const t = r.targetId ? await targetRow(r.targetId).catch(() => null) : null;
    if (t && r.externalRef) {
      if (!t.described?.capabilities.withdraw) throw new Problem(requestErrors.cannotStop);
      try {
        await call(t, "withdraw", { externalRef: r.externalRef, scope: scopeOf(r) }, z.unknown());
      } catch (err) {
        throw err instanceof Problem ? err : refused(err);
      }
    }
    // A failed one sent again stands beside the one that took its place: both are off now.
    const same = and(
      eq(request.targetId, r.targetId ?? ""),
      eq(request.externalRef, r.externalRef ?? ""),
      eq(request.releases, "new"),
      eq(request.status, "available"),
    );
    await db.db.transaction(async (tx) => {
      const twins = await tx
        .select({ id: request.id })
        .from(request)
        .where(and(same, ne(request.id, r.id)));
      for (const { id } of [r, ...twins]) await transition(tx, id, "stop", c.actor);
    });
    return one(r.id, c);
  }

  async function decide(
    c: Caller,
    id: string,
    action: "approve" | "decline" | "cancel" | "retry",
    opts: { targetId?: string; reason?: string } = {},
  ): Promise<RequestDto> {
    const r = await rowOf(id);
    const on = standing(r);
    if (action === "cancel" && !manages(c)) {
      if (r.personId !== c.personId) throw new Problem(requestErrors.notFound);
      if (r.status !== "pending" && !on) throw new Problem(requestErrors.invalidState);
    } else if (action === "retry" && !manages(c)) {
      if (r.personId !== c.personId) throw new Problem(requestErrors.notFound);
      if (resendable(r) && !retryable(r, false)) throw new Problem(requestErrors.retryLater);
    } else requireManager(c);
    if (action === "retry" && !resendable(r)) throw new Problem(requestErrors.invalidState);
    if (action === "cancel" && on) return stop(c, r);
    const decided = { decidedBy: c.personId, decidedAt: at() };
    const set = {
      ...(action === "cancel" ? {} : decided),
      ...(action === "decline" ? { reason: opts.reason?.trim() || null } : {}),
      ...(action === "retry" ? { detailCode: null, detailMessage: null, phase: null, retriedAt: at() } : {}),
    };
    // A new target: the one a manager names, or, when the request's target was removed or turned off, the enabled one
    // for its kind and language (chosen before the transition, so a retry without one is not used up).
    const current = r.targetId ? await targetRow(r.targetId).catch(() => null) : null;
    const t =
      action === "approve" && opts.targetId && opts.targetId !== r.targetId
        ? await chooseTarget(r.kind, c, undefined, opts.targetId)
        : (action === "approve" || action === "retry") && !current?.enabled
          ? await chooseTarget(r.kind, { ...c, audio: [] }, r.language ?? undefined)
          : null;
    if (t) {
      const lacking = unsupported(described(t), scopeOf(r));
      if (lacking.length) throw new Problem(requestErrors.invalidScope, { scope: lacking[0] });
      // A 4K request goes only where 4K is: never quietly sent as HD.
      if (r.quality === "4k" && !has4k(t)) throw new Problem(requestErrors.qualityUnavailable);
      await db.db.transaction(async (tx) => {
        await lock(tx, r);
        const cov = await covered(tx, r, t.id, !!r.again);
        const clash =
          cov.all ??
          (r.episodes
            ? r.episodes.every(cov.has)
              ? cov.rows[0]?.id
              : null
            : r.seasons
              ? r.seasons.every((n) => cov.seasons.has(n))
                ? cov.rows[0]?.id
                : null
              : cov.rows[0]?.id);
        if (clash) throw new Problem(requestErrors.alreadyRequested, { requestId: clash });
        await transition(tx, id, action, c.actor, { ...set, targetId: t.id, language: t.language ?? r.language });
      });
    } else {
      // The row as it left: `r` may be from before the send that gave it its `externalRef`.
      const left = await db.db.transaction((tx) => transition(tx, id, action, c.actor, set));
      if (action === "cancel" || action === "decline") await withdraw(left);
    }
    if (action === "approve" || action === "retry") await send(id);
    return one(id, c);
  }

  async function counts(c: Caller) {
    requireManager(c);
    const [x] = await db.db
      .select({
        pending: sql<number>`count(*) filter (where ${request.status} = 'pending')::int`,
        failed: sql<number>`count(*) filter (where ${request.status} = 'failed')::int`,
      })
      .from(request);
    return { pending: x?.pending ?? 0, failed: x?.failed ?? 0 };
  }

  /** Music: what a hit of this kind was asked for already, under either ID; for an artist also its new albums. */
  async function askedFor(
    c: Caller,
    kind: Kind = "album",
  ): Promise<(x: Named) => Pick<Requestable, "requested" | "newAlbums">> {
    if (!catalog?.same) return () => ({});
    const rows = await db.db
      .select({ r: request, described: requestTarget.described })
      .from(request)
      .innerJoin(requestTarget, eq(requestTarget.id, request.targetId))
      .where(
        and(
          eq(request.kind, kind),
          eq(requestTarget.enabled, true),
          or(inArray(request.status, ACTIVE), and(eq(request.releases, "new"), eq(request.status, "available"))),
        ),
      );
    return (x: Named) => {
      const of = rows.filter((y) => sameAs(x, y.r));
      const requested = of.some((y) => y.r.releases !== "new" && !y.r.again);
      if (kind !== "artist") return { requested };
      const w = of.find((y) => y.r.releases === "new" && y.r.status !== "failed");
      if (!w) return { requested, newAlbums: null };
      // As `decide` allows it: on, the target has to let go of the artist; before, as any request.
      const may = standing(w.r) ? w.described?.capabilities.withdraw : manages(c) || w.r.status === "pending";
      const canStop = !!may && (manages(c) || w.r.personId === c.personId);
      return { requested, newAlbums: { request: w.r.id, pending: w.r.status === "pending", canStop } };
    };
  }

  /** The targets' own searches (CRP `search`); null when none could. */
  async function searchTargets(c: Caller, q: string, kind?: Kind): Promise<Requestable[] | null> {
    const cat = needCatalog();
    const ts = (await db.db.select().from(requestTarget).where(eq(requestTarget.enabled, true))).filter(
      (t) => (!kind || t.kind === kind) && t.described?.search?.includes(t.kind),
    );
    const answers = await Promise.all(
      ts.map((t) =>
        call(t, "search", { ...route(t), q }, SearchResult).then(
          (r) => r.items.filter((f) => subjectKind(f.subject) === t.kind),
          () => null,
        ),
      ),
    );
    if (answers.every((a) => !a)) return null;
    const found = [...new Map(answers.flatMap((a) => a ?? []).map((f) => [f.subject, f])).values()].slice(0, 20);
    found.forEach(remember);
    const asked = await askedFor(c, kind);
    return Promise.all(
      found.map(async (f) => {
        const k = kindOf(f.subject);
        const h = await cat.have(f.subject, c.libraries);
        return {
          subject: f.subject,
          kind: k,
          name: f.artist ? `${f.name} · ${f.artist}` : f.name,
          year: f.year,
          posterUrl: f.posterUrl ?? null,
          titleId: h.titleId,
          have: heldIn(h, k),
          release: f.release,
          tracks: f.tracks,
          ...asked(f),
        };
      }),
    );
  }

  async function search(c: Caller, q: string, kind?: Kind, limit = 20) {
    if (!mayRequest(c) && !manages(c)) throw new Problem(requestErrors.notAllowed);
    const cat = needCatalog();
    // Music: the targets' own search first, which answers at once; no kind means albums, as in its catalogue.
    const own = cat.same ? await searchTargets(c, q, kind ?? "album") : null;
    if (own?.length) return { items: own, catalogue: "target" as const };
    const found = await cat.search(q, kind, c.language);
    // "Could not ask" is not "nothing found": the app offers to try again only for the first.
    if (!found) {
      const items = cat.same ? own : await searchTargets(c, q, kind);
      return items ? { items, catalogue: "target" as const } : { items: [], catalogue: "unreachable" as const };
    }
    const asked = await askedFor(c, kind);
    const items = await Promise.all(
      found.slice(0, limit).map(async ({ called, ...x }) => ({
        ...x,
        have: x.titleId ? heldIn(await cat.have(x.subject, c.libraries), x.kind) : [],
        ...asked({ subject: x.subject, name: x.name, artist: null, ...called }),
      })),
    );
    return { items, catalogue: "ok" as const };
  }

  return {
    useCatalog(hook: RequestCatalog) {
      catalog = hook;
    },
    transition,
    send,
    recheck,
    sync,
    toldOf,
    filesChanged,
    tellChanged,
    hook,
    signal,
    find,
    search,
    create,
    list,
    get: one,
    decide,
    counts,
    targets,
    /** For video.health: each target's last call result. */
    async targetsHealth() {
      return (await db.db.select().from(requestTarget)).map((t) => ({
        id: t.id,
        name: t.name,
        enabled: t.enabled,
        ok: t.healthOk,
        code: t.healthCode,
        checkedAt: iso(t.healthAt),
      }));
    },
    /** Titles this person's requests brought since then, newest first (video's Home "Deine Wünsche sind da"). */
    async arrived(personId: string, since: Date): Promise<string[]> {
      const rows = await db.db
        .select({ titleId: request.titleId })
        .from(request)
        .where(and(eq(request.personId, personId), eq(request.status, "available"), gt(request.availableAt, since)))
        .orderBy(desc(request.availableAt), desc(request.id));
      return [...new Set(rows.flatMap((r) => r.titleId ?? []))];
    },
    /** Active requests for a subject (the title screen's request state). */
    async activeFor(subject: string) {
      return db.db
        .select({
          id: request.id,
          status: request.status,
          seasons: request.seasons,
          episodes: request.episodes,
          language: request.language,
        })
        .from(request)
        .where(and(eq(request.subject, subject), inArray(request.status, ACTIVE)));
    },
  };
}

export type RequestsCore = ReturnType<typeof createRequests>;

/** The public webhook route (spec §7): at most 1 MB, read once by the JSON validator, then the core's `hook`. */
export function mountRequestHook(app: OpenAPIHono, hook: () => RequestsCore["hook"]) {
  app.use(
    contract.receiveRequestHook.getRoutingPath(),
    bodyLimit({
      maxSize: HOOK_BYTES,
      onError: () => {
        throw new Problem(kernelErrors.invalidInput, { issues: [{ path: "", message: "body over 1 MB" }] });
      },
    }),
  );
  app.openapi(contract.receiveRequestHook, async (x) => {
    const { tg, secret } = x.req.valid("param");
    await hook()(tg, secret, x.req.valid("json"));
    return x.body(null, 204);
  });
}
