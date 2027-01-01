// What outside services answered, kept in `music_discover_cache` so the screens work while they are down (spec.md).
import type { Logger } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { and, eq } from "drizzle-orm";
import { musicDiscoverCache } from "./schema.ts";

/** After a failed refresh nobody asks again for this long; the cache is shown meanwhile. */
export const RETRY_MS = 10 * 60_000;

/** `owner` "" = for everyone, else a profile ID. Each user of it has keys of its own (`charts:…`, `similar:…`). */
export function createCache(deps: { db: Db; log: Logger; now?: () => number }) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;
  const failedAt = new Map<string, number>();
  const inFlight = new Map<string, Promise<void>>();

  async function read<T>(owner: string, key: string) {
    const [row] = await d
      .select()
      .from(musicDiscoverCache)
      .where(and(eq(musicDiscoverCache.owner, owner), eq(musicDiscoverCache.key, key)));
    return row ? { body: row.body as T, fetchedAt: row.fetchedAt.getTime() } : null;
  }
  async function write(owner: string, key: string, body: unknown, fetchedAt = now()) {
    const set = { body, fetchedAt: new Date(fetchedAt) };
    await d
      .insert(musicDiscoverCache)
      .values({ owner, key, ...set })
      .onConflictDoUpdate({ target: [musicDiscoverCache.owner, musicDiscoverCache.key], set });
  }

  /** In line once per key; a failure is remembered so nobody asks again for `RETRY_MS`. */
  function refresh(key: string, run: () => Promise<boolean>): Promise<void> {
    const running = inFlight.get(key);
    if (running) return running;
    const p = run()
      .then((ok) => (ok ? failedAt.delete(key) : failedAt.set(key, now())))
      .catch((err) => {
        failedAt.set(key, now());
        deps.log("warn", "discover refresh failed", { key: key.split(":")[0], err: (err as Error)?.name });
      })
      .then(() => undefined)
      .finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p;
  }

  return {
    read,
    write,
    refresh,
    /** Whether the last refresh of this key failed: what is shown may be old. */
    stale: (key: string) => failedAt.has(key),

    /** Fresh: as is. Expired: as is while it refreshes in the background. Nothing yet: waits once. */
    async cached<T>(key: string, ttl: number, load: () => Promise<T | null>) {
      let row = await read<T>("", key);
      if (!row || now() - row.fetchedAt >= ttl) {
        const failed = failedAt.get(key);
        if (failed === undefined || now() - failed >= RETRY_MS) {
          const run = refresh(key, async () => {
            const body = await load();
            if (body) await write("", key, body);
            return !!body;
          });
          if (!row) {
            await run;
            row = await read("", key);
          }
        }
      }
      return {
        body: row?.body ?? null,
        fetchedAt: row ? new Date(row.fetchedAt).toISOString() : null,
        stale: failedAt.has(key),
      };
    },

    /** Resolves once no refresh is running (tests). */
    idle: () => Promise.all(inFlight.values()).then(() => undefined),
  };
}
export type Cache = ReturnType<typeof createCache>;
