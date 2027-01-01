// A profile's ListenBrainz and Last.fm accounts and the scrobble pipeline (spec.md, "Accounts and scrobbling").
// The pipeline is a pull: plays past the cursor that count as a listen go into the outbox for every account of that
// profile with sending on, and the `music.scrobble` job sends them with the play's own start time.
import { randomBytes } from "node:crypto";
import { defineError, type Logger, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Tx } from "@catodi/kernel/events";
import type { Tokenbox } from "@catodi/tokenbox";
import { and, count, eq, inArray, isNotNull, lte, max, sql } from "drizzle-orm";
import { isScrobble, type MusicSources, type Viewer } from "../taste/sources.ts";
import { musicConnection, musicDiscoverCache, musicScrobbleCursor, musicScrobbleOutbox } from "./schema.ts";
import {
  type Clock,
  createGate,
  LASTFM_MAX_BATCH,
  LASTFM_MIN_INTERVAL_MS,
  type Lastfm,
  LB_MAX_BATCH,
  LB_MIN_INTERVAL_MS,
  type Listen,
  type ListenBrainz,
  realClock,
  type SendResult,
} from "./services.ts";

export type Service = "listenbrainz" | "lastfm";
export const SCROBBLE_JOB = "music.scrobble";
export const SCROBBLE_EVERY_MS = 60_000;
/** How long a Last.fm start waits for its finish; Last.fm's own token lives 60 minutes. */
export const LASTFM_START_TTL_MS = 30 * 60_000;
const PULL_PAGE = 1000;
const MAX_BACKOFF_MS = 6 * 3600_000;
const backoff = (attempts: number) => Math.min(60_000 * 2 ** attempts, MAX_BACKOFF_MS);

export const accountErrors = {
  kids: defineError({
    code: "account.kids-profile",
    status: 403,
    title: "A kids profile connects no outside account.",
  }),
  notAvailable: defineError({
    code: "account.not-available",
    status: 409,
    title: "This service is not set up on the server (Last.fm needs the server's API account).",
  }),
  notConnected: defineError({ code: "account.not-connected", status: 404, title: "Not connected." }),
  invalidToken: defineError({ code: "account.invalid-token", status: 400, title: "The service refused the token." }),
  invalidState: defineError({
    code: "account.invalid-state",
    status: 400,
    title: "This sign-in link is not yours or has expired.",
  }),
  unreachable: defineError({
    code: "account.unreachable",
    status: 502,
    title: "The service did not answer; try again.",
  }),
  busy: defineError({ code: "account.busy", status: 429, title: "A check is already running." }),
};

export type Connection = {
  service: Service;
  available: boolean;
  connected: boolean;
  username: string | null;
  scrobble: boolean;
  pending: number;
  lastSentAt: string | null;
  lastError: string | null;
};

export function createAccounts(deps: {
  db: Db;
  log: Logger;
  tokenbox: Tokenbox;
  sources: () => MusicSources;
  listenbrainz: ListenBrainz;
  lastfm: Lastfm;
  publicUrl: () => string;
  clock?: Clock;
}) {
  const d = deps.db.db;
  const clock = deps.clock ?? realClock;
  const at = () => new Date(clock.now());
  const bind = (profileId: string, service: Service) => `${profileId}:${service}`;
  const whereConn = (profileId: string, service: Service) =>
    and(eq(musicConnection.profileId, profileId), eq(musicConnection.service, service));
  const whereOutbox = (profileId: string, service: Service) =>
    and(eq(musicScrobbleOutbox.profileId, profileId), eq(musicScrobbleOutbox.service, service));
  const available = (s: Service) => s === "listenbrainz" || deps.lastfm.configured();
  const checking = new Set<string>();
  // shortcut: Last.fm starts live in this process, lost on restart; move them to the db for several processes.
  const starts = new Map<string, { state: string; until: number }>();

  const targets = {
    listenbrainz: {
      maxBatch: LB_MAX_BATCH,
      gate: createGate(LB_MIN_INTERVAL_MS, clock),
      send: (secret: string, l: Listen[]) => deps.listenbrainz.submit(secret, l),
    },
    lastfm: {
      maxBatch: LASTFM_MAX_BATCH,
      gate: createGate(LASTFM_MIN_INTERVAL_MS, clock),
      send: (secret: string, l: Listen[]) => deps.lastfm.scrobble(secret, l),
    },
  } as const;

  async function read(v: Viewer, service: Service): Promise<Connection> {
    const [row] = await d.select().from(musicConnection).where(whereConn(v.profileId, service));
    const [{ n } = { n: 0 }] = await d
      .select({ n: count() })
      .from(musicScrobbleOutbox)
      .where(whereOutbox(v.profileId, service));
    return {
      service,
      available: available(service),
      connected: !!row && row.lastError !== "invalid-token",
      username: row?.username ?? null,
      scrobble: row?.scrobble ?? false,
      pending: n,
      lastSentAt: row?.lastSentAt?.toISOString() ?? null,
      lastError: row?.lastError ?? null,
    };
  }

  /** Stores a checked token. The same account keeps its start (late plays still go); another starts afresh. */
  async function store(v: Viewer, service: Service, secret: string, username: string) {
    const [was] = await d.select().from(musicConnection).where(whereConn(v.profileId, service));
    const same = was?.username === username;
    const set = {
      sealed: deps.tokenbox.seal(secret, bind(v.profileId, service)),
      username,
      connectedAt: same && was ? was.connectedAt : at(),
      lastError: null,
    };
    await d.transaction(async (tx) => {
      if (was && !same) await tx.delete(musicScrobbleOutbox).where(whereOutbox(v.profileId, service));
      await tx
        .insert(musicConnection)
        .values({ profileId: v.profileId, service, ...set })
        .onConflictDoUpdate({ target: [musicConnection.profileId, musicConnection.service], set });
    });
  }

  /** One check per profile at a time, so nobody fills the shared one-per-second line. */
  async function once<T>(v: Viewer, fn: () => Promise<T>): Promise<T> {
    if (checking.has(v.profileId)) throw new Problem(accountErrors.busy);
    checking.add(v.profileId);
    try {
      return await fn();
    } finally {
      checking.delete(v.profileId);
    }
  }

  const grown = (v: Viewer) => {
    if (v.kids) throw new Problem(accountErrors.kids);
  };

  // --- The pipeline --------------------------------------------------------------------------------------------

  /** Reads plays past the cursor into the outbox. Plays from before the profile connected stay private. */
  async function pull() {
    for (;;) {
      const [cur] = await d.select().from(musicScrobbleCursor).where(eq(musicScrobbleCursor.id, 1));
      const from = cur?.seq ?? 0;
      const plays = await deps.sources().playsAfter(from, PULL_PAGE);
      if (plays.length === 0) return;
      const facts = new Map(
        (await deps.sources().tracks([...new Set(plays.map((p) => p.trackId))])).map((t) => [t.id, t]),
      );
      const profiles = [...new Set(plays.map((p) => p.profileId))];
      const conns = await d
        .select({
          profileId: musicConnection.profileId,
          service: musicConnection.service,
          connectedAt: musicConnection.connectedAt,
        })
        .from(musicConnection)
        .where(and(inArray(musicConnection.profileId, profiles), eq(musicConnection.scrobble, true)));
      const rows = plays.flatMap((p) => {
        const t = facts.get(p.trackId);
        if (!t || !isScrobble(p.playedMs, t.durationMs)) return [];
        return conns
          .filter((c) => c.profileId === p.profileId && available(c.service) && p.startedAt >= c.connectedAt.getTime())
          .map((c) => ({
            profileId: p.profileId,
            service: c.service,
            playId: p.id,
            trackId: p.trackId,
            listenedAt: new Date(p.startedAt),
            nextAt: new Date(0),
          }));
      });
      const last = plays.at(-1)?.seq ?? from;
      await d.transaction(async (tx) => {
        if (rows.length) await tx.insert(musicScrobbleOutbox).values(rows).onConflictDoNothing();
        await tx
          .insert(musicScrobbleCursor)
          .values({ id: 1, seq: last })
          .onConflictDoUpdate({ target: musicScrobbleCursor.id, set: { seq: last } });
      });
      if (plays.length < PULL_PAGE) return;
    }
  }

  async function listens(rows: { playId: string; trackId: string; listenedAt: Date }[]): Promise<Listen[]> {
    const facts = new Map((await deps.sources().tracks(rows.map((r) => r.trackId))).map((t) => [t.id, t]));
    return rows.flatMap((r) => {
      const t = facts.get(r.trackId);
      // Gone from the library, or no artist or title: a service refuses the whole batch for one such listen.
      const artist = t?.artists.join(", ").trim();
      if (!t || !artist || !t.title.trim()) return [];
      return [
        {
          playId: r.playId,
          trackId: r.trackId,
          listenedAt: r.listenedAt.getTime(),
          durationMs: t.durationMs,
          title: t.title,
          artist,
          album: t.album,
          trackNumber: t.trackNumber,
          recordingMbid: t.recordingMbid,
          releaseMbid: t.releaseMbid,
          artistMbids: t.artistMbids.filter(Boolean),
        },
      ];
    });
  }

  const mark = (profileId: string, service: Service, set: Partial<typeof musicConnection.$inferInsert>) =>
    d.update(musicConnection).set(set).where(whereConn(profileId, service));

  async function sendAll(signal: AbortSignal) {
    for (const service of (["listenbrainz", "lastfm"] as const).filter(available)) {
      const target = targets[service];
      const due = await d
        .selectDistinct({ profileId: musicScrobbleOutbox.profileId })
        .from(musicScrobbleOutbox)
        .where(and(eq(musicScrobbleOutbox.service, service), lte(musicScrobbleOutbox.nextAt, at())));
      for (const { profileId } of due) {
        const [c] = await d.select().from(musicConnection).where(whereConn(profileId, service));
        // A refused token waits for a new connect; the outbox keeps the listens.
        if (!c?.scrobble || c.lastError === "invalid-token") continue;
        const secret = deps.tokenbox.open(c.sealed, bind(profileId, service));
        if (!secret) {
          await mark(profileId, service, { lastError: "invalid-token" });
          continue;
        }
        const where = (ids: string[]) => and(whereOutbox(profileId, service), inArray(musicScrobbleOutbox.playId, ids));
        while (!signal.aborted) {
          const rows = await d
            .select()
            .from(musicScrobbleOutbox)
            .where(and(whereOutbox(profileId, service), lte(musicScrobbleOutbox.nextAt, at())))
            .orderBy(musicScrobbleOutbox.listenedAt)
            .limit(target.maxBatch);
          if (rows.length === 0) break;
          const batch = await listens(rows);
          const sendable = new Set(batch.map((l) => l.playId));
          const gone = rows.filter((r) => !sendable.has(r.playId)).map((r) => r.playId);
          if (gone.length) await d.delete(musicScrobbleOutbox).where(where(gone)); // nothing a service would take
          if (batch.length === 0) continue;
          /** Sends; a refused batch is split in halves so only the listens refused alone are dropped. */
          const deliver = async (part: Listen[]): Promise<SendResult> => {
            await target.gate.wait();
            const result = await target.send(secret, part).catch(() => "retry" as const);
            if (result === "drop" && part.length > 1) {
              const mid = Math.ceil(part.length / 2);
              const first = await deliver(part.slice(0, mid));
              return first === "ok" || first === "drop" ? deliver(part.slice(mid)) : first;
            }
            if (result === "ok" || result === "drop") {
              await d.delete(musicScrobbleOutbox).where(where(part.map((l) => l.playId)));
              await mark(
                profileId,
                service,
                result === "ok" ? { lastSentAt: at(), lastError: null } : { lastError: "rejected" },
              );
              if (result === "drop") deps.log("warn", "scrobbles refused", { service, count: part.length });
            }
            return result;
          };
          const result = await deliver(batch);
          if (result === "ok" || result === "drop") continue;
          if (result === "disconnected") await mark(profileId, service, { lastError: "invalid-token" });
          else {
            const attempts = Math.max(...rows.map((r) => r.attempts)) + 1;
            await d
              .update(musicScrobbleOutbox)
              .set({ attempts, nextAt: new Date(clock.now() + backoff(attempts)) })
              .where(where([...sendable]));
            await mark(profileId, service, { lastError: "unreachable" });
          }
          break;
        }
      }
    }
  }

  return {
    read,
    /** The opened ListenBrainz token of a profile ("created for you"); never leaves this module. */
    async token(profileId: string, service: Service): Promise<{ secret: string; username: string | null } | null> {
      const [c] = await d.select().from(musicConnection).where(whereConn(profileId, service));
      const secret = c ? deps.tokenbox.open(c.sealed, bind(profileId, service)) : undefined;
      return c && secret && c.lastError !== "invalid-token" ? { secret, username: c.username } : null;
    },

    async connectListenBrainz(v: Viewer, token: string) {
      grown(v);
      const checked = await once(v, () => deps.listenbrainz.validate(token));
      if (checked === null) throw new Problem(accountErrors.unreachable);
      if (checked === "invalid") throw new Problem(accountErrors.invalidToken);
      await store(v, "listenbrainz", token, checked.username);
      return read(v, "listenbrainz");
    },

    /** The Last.fm page where the person approves; it comes back to the app's settings page with the state. */
    lastfmStart(v: Viewer): { url: string } {
      grown(v);
      const origin = deps.publicUrl().replace(/\/+$/, "");
      if (!deps.lastfm.configured() || !origin) throw new Problem(accountErrors.notAvailable);
      const state = randomBytes(16).toString("base64url");
      const url = deps.lastfm.authUrl(`${origin}/settings?lastfm=${state}`);
      if (!url) throw new Problem(accountErrors.notAvailable);
      starts.set(v.profileId, { state, until: clock.now() + LASTFM_START_TTL_MS });
      return { url };
    },

    async lastfmFinish(v: Viewer, state: string, token: string) {
      grown(v);
      if (!deps.lastfm.configured()) throw new Problem(accountErrors.notAvailable);
      // Only the profile's own open start, once: a token from someone else's link is refused (no login CSRF).
      const start = starts.get(v.profileId);
      if (!start || start.state !== state || start.until < clock.now()) throw new Problem(accountErrors.invalidState);
      starts.delete(v.profileId);
      const s = await once(v, () => deps.lastfm.session(token));
      if (s === null) throw new Problem(accountErrors.unreachable);
      if (s === "invalid") throw new Problem(accountErrors.invalidToken);
      await store(v, "lastfm", s.key, s.username);
      return read(v, "lastfm");
    },

    async update(v: Viewer, service: Service, change: { scrobble?: boolean }) {
      const [row] = await d.select().from(musicConnection).where(whereConn(v.profileId, service));
      if (!row) throw new Problem(accountErrors.notConnected);
      if (change.scrobble !== undefined) {
        const scrobble = change.scrobble;
        await d.transaction(async (tx) => {
          await tx.update(musicConnection).set({ scrobble }).where(whereConn(v.profileId, service));
          // Sending switched off: listens still waiting never leave either.
          if (!scrobble) await tx.delete(musicScrobbleOutbox).where(whereOutbox(v.profileId, service));
        });
      }
      return read(v, service);
    },

    /** Drops the token, everything still waiting for the service and what was cached from it. */
    async disconnect(v: Viewer, service: Service) {
      await d.transaction(async (tx) => {
        await tx.delete(musicConnection).where(whereConn(v.profileId, service));
        await tx.delete(musicScrobbleOutbox).where(whereOutbox(v.profileId, service));
        if (service === "listenbrainz")
          await tx
            .delete(musicDiscoverCache)
            .where(and(eq(musicDiscoverCache.owner, v.profileId), sql`${musicDiscoverCache.key} like 'foryou:%'`));
      });
    },

    /** For admins: per service, how many profiles, what waits, the last send and one error code (never whose). */
    async status() {
      return Promise.all(
        (["listenbrainz", "lastfm"] as const).map(async (service) => {
          const [people] = await d
            .select({ n: count(), lastSentAt: max(musicConnection.lastSentAt) })
            .from(musicConnection)
            .where(eq(musicConnection.service, service));
          const [pending] = await d
            .select({ n: count() })
            .from(musicScrobbleOutbox)
            .where(eq(musicScrobbleOutbox.service, service));
          const [err] = await d
            .select({ e: musicConnection.lastError })
            .from(musicConnection)
            .where(and(eq(musicConnection.service, service), isNotNull(musicConnection.lastError)))
            .limit(1);
          return {
            service,
            available: available(service),
            profiles: people?.n ?? 0,
            pending: pending?.n ?? 0,
            lastSentAt: people?.lastSentAt ? new Date(people.lastSentAt).toISOString() : null,
            lastError: err?.e ?? null,
          };
        }),
      );
    },

    /** One pull and send, as the job does it. */
    async run(signal: AbortSignal = new AbortController().signal) {
      await pull();
      await sendAll(signal);
    },

    /** Listens that still wait to be sent name the track that stayed (a duplicate went to the trash). */
    async replaceTrack(tx: Tx, from: string, to: string) {
      await tx.update(musicScrobbleOutbox).set({ trackId: to }).where(eq(musicScrobbleOutbox.trackId, from));
    },
  };
}

export type Accounts = ReturnType<typeof createAccounts>;
