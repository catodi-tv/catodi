// The persisted cache's pure parts (bun test covers them): what is kept, and a throttled persister over one slot.
import { passing } from "@catodi/account";
import type { Query } from "@tanstack/react-query";
import type { PersistedClient, Persister } from "@tanstack/react-query-persist-client";

/** Which finished queries go to disk: the viewer screens and search, never admin answers. */
export const persistable = (q: Pick<Query, "queryKey" | "state">) =>
  q.state.status === "success" && (q.queryKey[3] === "screen" || q.queryKey[3] === "search");

type Answer = { data: unknown; dataUpdatedAt: number; error: unknown; errorUpdatedAt: number };

/**
 * The server dropped out while the screens show what they loaded (the offline banner, src/ui.tsx `Toasts`): the
 * newest answer in the cache is a failure that may pass by itself (`passing`) of a query that still shows its data. A
 * load without data shows its own `Failed`; any newer success ends it.
 */
export function droppedOut(answers: Iterable<Answer>) {
  let at = 0;
  let out = false;
  for (const a of answers) {
    if (a.dataUpdatedAt > at) [at, out] = [a.dataUpdatedAt, false];
    if (a.error && a.errorUpdatedAt > at) [at, out] = [a.errorUpdatedAt, passing(a.error) && a.data !== undefined];
  }
  return out;
}

export type Store = { get(): Promise<string | null>; set(v: string): Promise<void>; del(): Promise<void> };

/** A persister over one string slot; writes at most once a second (every cache change calls it). */
export function slotPersister(store: Store, wait = 1000): Persister {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    persistClient(client: PersistedClient) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        store.set(JSON.stringify(client)).catch(() => {});
      }, wait);
    },
    async restoreClient() {
      try {
        const raw = await store.get();
        return raw ? (JSON.parse(raw) as PersistedClient) : undefined;
      } catch {
        return undefined; // unreadable or cut short: start without a cache
      }
    },
    async removeClient() {
      if (timer) clearTimeout(timer);
      await store.del().catch(() => {});
    },
  };
}
