// Things done while the server could not be reached (a heart, a dislike, a finished listen) wait here and go out
// later (W14.8; the rules are packages/account/outbox.ts, the same as in the video app). One entry per heart or
// listen: a newer write replaces the older one. A queued taste change goes out through music.sync's outbox with the
// time it was made, so a change made on another device meanwhile is not undone by an older one. Kept in `store`:
// localStorage on the web, a file in the app's documents folder in the apps (outbox-store.ts), so what was done
// offline survives closing the app. The whole box is rewritten on each change (a listen every few minutes), and it
// holds at most MAX_ENTRIES: past that the oldest listens go first, then the oldest of the rest.
import { enqueue, flush, type Outbox } from "@catodi/account";
import { key as opKey } from "./queue.ts";

export type Request = {
  path: string;
  body: unknown;
  /** A POST (a diagnostics report) instead of the PUT. */
  method?: "POST";
  /** A taste change (body = the change): sent later as a sync outbox item under `opId`, not as the PUT. */
  taste?: { kind: "track" | "album" | "artist"; id: string };
  opId?: string;
};
/** Sends a PUT (or `method`); throws an error with the HTTP `status` on a refusal, `status` 0 when the server cannot be reached. */
export type Put = (path: string, body: unknown, method?: "POST") => Promise<unknown>;
/** POSTs a batch to `/api/v1/music/sync/outbox`, failing like `Put`. */
export type Sync = (batch: { items: unknown[] }) => Promise<unknown>;
/** Where the box is kept, synchronously (localStorage's shape). Without one it lives in memory only. */
export type Store = { getItem(key: string): string | null; setItem(key: string, value: string): void };
const STORE = "catodi-music.outbox";
/** About 2000 * 3.5 min = 5 days of listening offline; a few hundred KB of JSON. */
export const MAX_ENTRIES = 2000;
const statusOf = (e: unknown) => (e as { status?: number } | null)?.status ?? 0;

/** Drops the oldest listens (`play|` keys), then the oldest of the rest, down to `max` entries. */
export function capped(box: Outbox<Request>, max = MAX_ENTRIES): Outbox<Request> {
  const keys = Object.keys(box);
  if (keys.length <= max) return box;
  const order = (k: string) => [k.startsWith("play|") ? 0 : 1, box[k]?.at ?? 0] as const;
  const drop = keys.sort((a, b) => order(a)[0] - order(b)[0] || order(a)[1] - order(b)[1]).slice(0, keys.length - max);
  const left = { ...box };
  for (const k of drop) delete left[k];
  return left;
}

export function createOutbox(put: Put, sync: Sync, store?: Store) {
  let memory: Outbox<Request> = {};
  const read = (): Outbox<Request> => {
    try {
      const raw = store?.getItem(STORE);
      if (!raw) return memory;
      const box = JSON.parse(raw) as unknown;
      // A box that is not an object (a half-written or foreign file) starts empty; the next write replaces it.
      return box && typeof box === "object" && !Array.isArray(box) ? (box as Outbox<Request>) : memory;
    } catch {
      return memory;
    }
  };
  const write = (box: Outbox<Request>) => {
    memory = capped(box);
    try {
      store?.setItem(STORE, JSON.stringify(memory));
    } catch {}
  };
  return {
    /**
     * Sends the PUT now. `sent` carries the server's answer; `queued` means it waits in the outbox under `key` (the
     * server could not be reached or failed); `refused` is a 4xx the server will not change its mind about.
     */
    async putLater<T = unknown>(
      scope: string,
      key: string,
      req: Request,
    ): Promise<{ state: "sent"; value: T } | { state: "queued" | "refused" }> {
      try {
        return { state: "sent", value: (await put(req.path, req.body, req.method)) as T };
      } catch (e) {
        const s = statusOf(e);
        if (s >= 400 && s < 500 && s !== 401) return { state: "refused" };
        // Keyed per scope too: the same heart from two profiles is two entries, not one replacing the other.
        write(enqueue(read(), `${key}|@${scope}`, scope, req.taste ? { ...req, opId: opKey() } : req, Date.now()));
        return { state: "queued" };
      }
    },
    /** Sends what is due for this person, oldest first. */
    async flush(scope: string): Promise<void> {
      const box = read();
      if (!Object.keys(box).length) return;
      const left = await flush(
        box,
        scope,
        async (_key, req, at) => {
          try {
            // Every item status (applied, duplicate, stale, rejected) is final; a 503 tries again later.
            if (req.taste && req.opId)
              await sync({
                items: [
                  { kind: "taste", opId: req.opId, at: new Date(at).toISOString(), ref: req.taste, change: req.body },
                ],
              });
            else await put(req.path, req.body, req.method);
            return 200;
          } catch (e) {
            if (statusOf(e) > 0) return statusOf(e);
            throw e;
          }
        },
        Date.now(),
      );
      // What was queued while this ran (a new listen, a newer heart) stays; what it sent or gave up on goes.
      const now = read();
      const merged: Outbox<Request> = {};
      for (const [k, e] of Object.entries(now)) {
        const kept = box[k]?.at === e.at ? left[k] : e;
        if (kept) merged[k] = kept;
      }
      write(merged);
    },
    /** How many changes of this person are still waiting. */
    waiting: (scope: string) => Object.values(read()).filter((e) => e.scope === scope).length,
  };
}
