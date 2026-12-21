// Events (architecture §9): an outbox row per state change, written in the same transaction as the change, and an SSE
// hub that streams committed rows to signed-in clients on `GET /api/v1/events`. See spec.md next to this file.
import { asc, desc, eq, gt, lt } from "drizzle-orm";
import { sql } from "drizzle-orm/sql";
import { type Db, dbModule } from "../db/index.ts";
import { defineError, Problem, problemResponse } from "../errors.ts";
import type { Logger } from "../log.ts";
import { defineModule } from "../module.ts";
import { event } from "./schema.ts";

export { event } from "./schema.ts";

/** Rows older than this are deleted; a client resuming from before it gets `event: reset`. */
export const KEEP_MS = 48 * 3600_000;
export const KEEP_ALIVE_MS = 25_000;
export const RECHECK_MS = 60_000;
const PRUNE_MS = 3600_000;
const CHANNEL = "catodi_events";
const PAGE = 500;

/** A Drizzle database or transaction. Emit with the transaction that makes the change. */
export type Tx = Pick<Db["db"], "execute" | "insert" | "select" | "update" | "delete">;

export type NewEvent = { type: string; subject: string; audience: string; data?: unknown };
export type EventRow = { id: number; type: string; subject: string; audience: string; data: unknown; at: string };

/** Who holds a stream. Made by core/identity from the request's session. */
export type Viewer = {
  personId: string;
  sessionId: string;
  /** Whether this person may see the event (access.can on its audience). */
  can: (e: EventRow) => boolean;
  /** Called every 60 s; false (or a throw) closes the stream. */
  recheck: () => Promise<boolean>;
};
export type Authorize = (req: Request) => Promise<Viewer | null>;

export const eventsErrors = {
  signInRequired: defineError({
    code: "events.sign-in-required",
    status: 401,
    title: "Sign in to follow live updates.",
  }),
};

type Client = {
  viewer: Viewer;
  topics: Set<string> | null;
  /** Highest event ID this client has been given (or skipped). */
  sent: number;
  /** Live rows that arrive while the missed ones are replayed. */
  buffer: EventRow[] | null;
  send: (text: string) => void;
  close: () => void;
};

const toRow = (r: typeof event.$inferSelect): EventRow => ({ ...r, at: r.at.toISOString() });
const frame = (e: EventRow) =>
  `id: ${e.id}\nevent: ${e.type}\ndata: ${JSON.stringify({ type: e.type, subject: e.subject, data: e.data, at: e.at })}\n\n`;
/** `data.origin`: the session (device) that caused the event; its own streams do not get it. */
export const originOf = (e: Pick<EventRow, "data">): string | undefined => {
  const o = (e.data as { origin?: unknown } | null)?.origin;
  return typeof o === "string" ? o : undefined;
};
/**
 * `data.profile` (and `data.firstProfile`): an event for one profile of its audience person (a music queue). Only that
 * profile's sessions get it; a session with no profile selected acts as the person's first one (core/profiles).
 */
export const forProfile = (e: Pick<EventRow, "data">, profile: { id: string } | null): boolean => {
  const d = e.data as { profile?: unknown; firstProfile?: unknown } | null;
  if (typeof d?.profile !== "string") return true;
  return profile ? profile.id === d.profile : d.firstProfile === true;
};
/** `requests`, `request` → `request`; `me` stays. */
const topicOf = (t: string) => (t === "me" ? t : t.replace(/s$/, ""));

export type Events = ReturnType<typeof createEvents>;

export function createEvents(deps: { db: Db; log: Logger; now?: () => number }) {
  const { db, log } = deps;
  const now = deps.now ?? Date.now;
  const clients = new Set<Client>();
  const listeners = new Set<(e: EventRow) => void>();
  /** Highest event ID the hub has read. */
  let cursor = 0;
  let authorize: Authorize = async () => null;
  let chain: Promise<void> = Promise.resolve();
  let pending: Promise<void> | null = null;
  const stops: (() => unknown)[] = [];

  function deliver(c: Client, e: EventRow) {
    if (c.buffer) return void c.buffer.push(e);
    if (e.id <= c.sent) return;
    c.sent = e.id;
    if (e.type === "session.revoked" && e.subject === c.viewer.sessionId) return c.close();
    // The session that caused it already knows (a playing device and its own progress).
    if (originOf(e) === c.viewer.sessionId) return;
    const topic = e.type.split(".")[0] ?? "";
    const wanted = !c.topics || c.topics.has(topic) || (c.topics.has("me") && e.audience === c.viewer.personId);
    if (wanted && c.viewer.can(e)) c.send(frame(e));
  }

  /** Reads every committed row after the cursor and hands it to clients and listeners. */
  async function read() {
    for (;;) {
      const rows = await db.db.select().from(event).where(gt(event.id, cursor)).orderBy(asc(event.id)).limit(PAGE);
      for (const r of rows.map(toRow)) {
        cursor = r.id;
        for (const c of clients) deliver(c, r);
        for (const l of listeners) l(r);
      }
      if (rows.length < PAGE) return;
    }
  }

  /** Resolves once every row committed before the call has been delivered. */
  function wake(): Promise<void> {
    if (pending) return chain;
    const p = chain.then(() => {
      pending = null;
      return read();
    });
    pending = p;
    chain = p.catch((err) => log("error", "event hub read failed", { err }));
    return chain;
  }

  async function replay(c: Client, last: number | null, upTo: number) {
    try {
      if (last !== null) {
        const [hit] = await db.db.select({ id: event.id }).from(event).where(eq(event.id, last));
        if (!hit) {
          // Pruned (older than 48 h) or from another database: the client refetches everything.
          c.send(`id: ${upTo}\nevent: reset\ndata: {}\n\n`);
          c.sent = upTo;
        } else {
          const missed = await db.db
            .select()
            .from(event)
            .where(sql`${event.id} > ${last} and ${event.id} <= ${upTo}`)
            .orderBy(asc(event.id));
          const buffered = c.buffer;
          c.buffer = null;
          c.sent = last;
          for (const r of missed) deliver(c, toRow(r));
          c.buffer = buffered;
          c.sent = Math.max(c.sent, upTo);
        }
      } else c.sent = upTo;
    } catch (err) {
      log("error", "event replay failed", { err });
      return c.close();
    }
    const buffered = c.buffer ?? [];
    c.buffer = null;
    for (const r of buffered) deliver(c, r);
  }

  /** The SSE response for a signed-in viewer. */
  function stream(req: Request, viewer: Viewer): Response {
    const url = new URL(req.url);
    const raw = req.headers.get("last-event-id") ?? url.searchParams.get("lastEventId");
    const last = raw && /^\d{1,15}$/.test(raw) ? Number(raw) : null;
    const list = url.searchParams.get("topics");
    const topics = list
      ? new Set(
          list
            .split(",")
            .map((t) => topicOf(t.trim()))
            .filter(Boolean),
        )
      : null;
    const enc = new TextEncoder();
    let ctrl: ReadableStreamDefaultController<Uint8Array> | undefined;
    let open = true;
    const client: Client = {
      viewer,
      topics,
      sent: 0,
      buffer: [],
      send: (text) => {
        if (open) ctrl?.enqueue(enc.encode(text));
      },
      close: () => {
        clients.delete(client);
        if (!open) return;
        open = false;
        try {
          ctrl?.close();
        } catch {}
      },
    };
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        ctrl = c;
      },
      cancel: () => {
        open = false;
        clients.delete(client);
      },
    });
    clients.add(client);
    client.send(": connected\n\n");
    void replay(client, last, cursor);
    return new Response(body, {
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
      },
    });
  }

  return {
    /** Writes the outbox row in `tx`. Delivered after commit; a rolled-back transaction emits nothing. */
    async emit(tx: Tx, e: NewEvent) {
      // Held until commit, so rows become visible in ID order and a reader after `id > cursor` never skips one.
      // ponytail: serialises every transaction that emits; fine for a household, shard the lock if it ever is not.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('catodi.events'))`);
      await tx.insert(event).values({ ...e, data: e.data ?? null, at: new Date(now()) });
      // NOTIFY is sent only on commit, which is the "after commit" wake-up.
      await tx.execute(sql`select pg_notify(${CHANNEL}, '')`);
    },
    /** `GET /api/v1/events`: authorises the request, then streams. */
    async handler(req: Request): Promise<Response> {
      const viewer = await authorize(req);
      return viewer ? stream(req, viewer) : problemResponse(new Problem(eventsErrors.signInRequired));
    },
    /** core/identity sets how a request becomes a viewer. Until it does, every stream is refused. */
    authorizeWith(fn: Authorize) {
      authorize = fn;
    },
    /** In-process listeners (core/jobs wakes its runner). Called after commit, in ID order. */
    onEvent(fn: (e: EventRow) => void) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    stream,
    wake,
    keepAlive() {
      for (const c of clients) c.send(": keep-alive\n\n");
    },
    async recheck() {
      await Promise.all(
        [...clients].map(async (c) => {
          const ok = await c.viewer.recheck().catch(() => false);
          if (!ok) c.close();
        }),
      );
    },
    prune: () => db.db.delete(event).where(lt(event.at, new Date(now() - KEEP_MS))),
    /** Number of open streams. */
    get size() {
      return clients.size;
    },
    /** Starts at the newest row and listens for commits. `timers: false` in tests, which call the steps by hand. */
    async start(opts: { timers?: boolean } = {}) {
      const [top] = await db.db.select({ id: event.id }).from(event).orderBy(desc(event.id)).limit(1);
      cursor = top?.id ?? 0;
      const { unlisten } = await db.sql.listen(CHANNEL, () => void wake());
      stops.push(unlisten);
      if (opts.timers === false) return;
      const every = (ms: number, fn: () => unknown) => {
        const t = setInterval(fn, ms);
        t.unref?.();
        stops.push(() => clearInterval(t));
      };
      every(KEEP_ALIVE_MS, () => this.keepAlive());
      every(RECHECK_MS, () => this.recheck());
      every(PRUNE_MS, () => this.prune().catch((err) => log("error", "event prune failed", { err })));
    },
    async stop() {
      for (const s of stops.splice(0)) await s();
      for (const c of clients) c.close();
      await chain;
    },
  };
}

/** `core.events`: lists `core.db`; modules that emit list it in `needs` and use `ctx.need(eventsModule).emit`. */
export const eventsModule = defineModule({
  id: "core.events",
  needs: ["core.db"],
  schema: { event },
  errors: Object.values(eventsErrors),
  start: async (ctx) => {
    const events = createEvents({ db: ctx.need(dbModule), log: ctx.log });
    await events.start();
    return events;
  },
});
