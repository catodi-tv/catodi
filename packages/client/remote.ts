// Play on TV (products/video/remote/spec.md), the TV side both TV apps share (tv-web, the app's Android TV build): the
// long poll for a phone's commands. No SSE on TVs: one request held open up to 25 s, then the next. ES2019 only.
import type { Schemas } from "./index.ts";

export type Delivered = Schemas["DeliveredTvCommand"];
export type TvCommand = Schemas["TvCommand"];
export type TvWait = Schemas["TvWait"];

/** Set once a phone sent anything: only then does the player report its state (a TV nobody steers sends nothing). */
export const steered = { on: false };

/**
 * Waits for commands until `stop()`; `wait` is the fetch (a fake in tests). The first wait leaves `since` out: it
 * answers with where the TV stands, so a restarted listener never replays older commands. A failed wait (server away,
 * network) tries again after `retryMs`. `stop()` aborts the wait in flight. `onStale`: the person's play progress
 * changed on another device (`stale`), so screens showing it revalidate. A 401 (the session was revoked or expired)
 * stops the loop and calls `onSignedOut`, which forgets the token and shows sign-in.
 */
export function listen(
  wait: (since: number | undefined, signal: AbortSignal) => Promise<TvWait>,
  onCommand: (c: Delivered) => void,
  retryMs = 5000,
  onStale?: () => void,
  onSignedOut?: () => void,
): () => void {
  let stopped = false;
  let since: number | undefined;
  let timer = 0;
  const abort = new AbortController();
  const next = () => {
    if (stopped) return;
    wait(since, abort.signal).then(
      (r) => {
        if (stopped) return;
        since = r.since;
        for (const c of r.commands) {
          steered.on = true;
          onCommand(c);
        }
        if (r.stale && onStale) onStale();
        next();
      },
      (e: unknown) => {
        if (stopped) return;
        if (e && (e as { status?: number }).status === 401) {
          stopped = true;
          if (onSignedOut) onSignedOut();
          return;
        }
        timer = setTimeout(next, retryMs) as unknown as number;
      },
    );
  };
  next();
  return () => {
    stopped = true;
    clearTimeout(timer);
    abort.abort();
  };
}
