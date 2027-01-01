// The persisted cache's pure parts (bun test covers them): what is kept, and a throttled persister over one slot.
import { passing } from "@catodi/account";
import type { Query } from "@tanstack/react-query";
import type { PersistedClient, Persister } from "@tanstack/react-query-persist-client";

/** What the viewer's pages are made of: the screens and search, never admin answers. */
export const isPage = (key: readonly unknown[]) => key[3] === "screen" || key[3] === "search";

/** Which finished queries go to disk. */
export const persistable = (q: Pick<Query, "queryKey" | "state">) => q.state.status === "success" && isPage(q.queryKey);

type Answer = {
  data: unknown;
  dataUpdatedAt: number;
  error: unknown;
  errorUpdatedAt: number;
  /** What a page on show is made of (`screen` and `search` answers), not a count in the bar. */
  page?: boolean;
};

/**
 * The server dropped out while the screens show what they loaded (the offline banner, src/ui.tsx `Toasts`): since it
 * last answered (a success or a refusal), a query that still shows its data failed in a way that may pass by itself
 * (`passing`). Not while a page has nothing to show: its own `Failed` says so, also while it tries again.
 */
export function droppedOut(answers: Iterable<Answer>) {
  let answered = 0;
  let failed = 0;
  let bare = 0;
  for (const a of answers) {
    const down = passing(a.error);
    answered = Math.max(answered, a.dataUpdatedAt, a.error && !down ? a.errorUpdatedAt : 0);
    if (down && a.data !== undefined) failed = Math.max(failed, a.errorUpdatedAt);
    if (a.page && a.data === undefined) bare = Math.max(bare, a.errorUpdatedAt);
  }
  return failed > answered && bare <= answered;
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
