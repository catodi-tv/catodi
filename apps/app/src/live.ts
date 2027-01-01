// Live refresh (APP-27): the server's event stream (packages/account-ui/events) marks what changed as stale, so open
// screens refetch on their own: a request's new status, titles a scan added, changed or removed. Events are thin;
// the screens' own queries fetch the news. Play progress (`play-state.updated`) is the person's own and throttled by
// the server (one per item per 30 s while playing); the playing device never gets its own.
// Pure (bun test covers it); the hook is `useLiveRefresh` in query.tsx.

/** The query families (the key part after the scope) an event makes stale, or none; `*` is all of them. */
export function staleFor(type: string): string[] {
  if (type === "reset") return ["*"];
  // A new target brings request buttons and Discover, the last one gone takes them away.
  if (type === "request.available" || type === "request-target.changed") return ["requests", "screen"];
  if (type.startsWith("request.")) return ["requests"];
  // Continue watching and the title page (screen), episode rows (season), next up, and history once watched.
  if (type === "play-state.updated") return ["screen", "season", "next-up", "history"];
  if (type.startsWith("title.") || type === "library.changed" || type === "collection.changed") return ["screen"];
  return [];
}

export const LIVE_TYPES = [
  "request.created",
  "request.approved",
  "request.declined",
  "request.cancelled",
  "request.sent",
  "request.failed",
  "request.available",
  "request.phase-changed",
  "request-target.changed",
  "title.added",
  "title.updated",
  "title.removed",
  "library.changed",
  "collection.changed",
  "play-state.updated",
  // The server lost the stream's place (asleep past the outbox's 48 h): everything may be stale.
  "reset",
] as const;

/**
 * Collects families and hands them over at most once per `ms`: a scan sends hundreds of `title.added`, the screens
 * refetch once per window, never per event.
 */
export function batcher(flush: (families: string[]) => void, ms: number) {
  const due = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    add(families: string[]) {
      for (const f of families) due.add(f);
      if (timer || !due.size) return;
      timer = setTimeout(() => {
        timer = null;
        const list = [...due];
        due.clear();
        flush(list);
      }, ms);
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      due.clear();
    },
  };
}
