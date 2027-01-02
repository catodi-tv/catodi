// THE one way to MusicBrainz (context.ts `MusicBrainz`): one call at a time, at least a second apart, with our
// User-Agent, for the whole server. Nothing here throws; nothing is logged but stable codes.
/** THE one way to MusicBrainz for the whole server: null when off, not found or unreachable; never throws. */
export type MusicBrainz = { get(path: string, query?: Record<string, string>): Promise<unknown | null> };

export type Clock = { now: () => number; sleep: (ms: number) => Promise<unknown> };
export const realClock: Clock = { now: Date.now, sleep: (ms) => Bun.sleep(ms) };

/** Why a call gave nothing. "off": the admin switch; the rest are what `EnrichStatus.lastError` shows. */
export type Miss = "off" | "not_found" | "unreachable" | "rate_limited";
export type Outcome = { data: unknown; error?: undefined } | { data?: undefined; error: Miss };

/**
 * A line: tasks run one after the other, each starting at least `minIntervalMs` after the one before ended.
 * A task that needs a second call (a retry) waits with `clock.sleep` inside its turn. An `urgent` task (a person
 * waiting) goes ahead of every queued one that is not, so a long background backlog never holds a search; it still
 * waits for the task in flight and the interval. `idle` is asked when the task's turn comes: true means it sends
 * nothing (given up, switched off, backing off), so it neither waits the interval nor makes the next one wait.
 */
export function createLine(minIntervalMs: number, clock: Clock = realClock) {
  const queue: { urgent: boolean; run: () => Promise<void> }[] = [];
  let busy = false;
  let last = Number.NEGATIVE_INFINITY;
  async function drain() {
    busy = true;
    while (queue.length) {
      const i = queue.findIndex((q) => q.urgent);
      const [next] = queue.splice(Math.max(i, 0), 1);
      await next?.run();
    }
    busy = false;
  }
  return <T>(task: () => Promise<T>, opts: { urgent?: boolean; idle?: () => boolean } = {}): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      queue.push({
        urgent: !!opts.urgent,
        run: async () => {
          const idle = opts.idle?.() ?? false;
          if (!idle) {
            const wait = last + minIntervalMs - clock.now();
            if (wait > 0) await clock.sleep(wait);
          }
          try {
            resolve(await task());
          } catch (err) {
            reject(err);
          } finally {
            if (!idle) last = clock.now();
          }
        },
      });
      if (!busy) void drain();
    });
}

export type HttpOptions = {
  fetch?: typeof fetch;
  clock?: Clock;
  /** One call may take this long. */
  timeoutMs?: number;
};

/**
 * GET or POST as JSON with a timeout, as an `Outcome`. 404 and 400 are "not_found" (asking again will not help),
 * 429 and 503 "rate_limited", everything else that is not 2xx with JSON "unreachable".
 * `status` says which (for the log).
 */
export async function fetchJson(
  url: string,
  init: RequestInit,
  opts: HttpOptions & { signal?: AbortSignal },
): Promise<Outcome & { retryAfterMs?: number; status?: number }> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
  try {
    const res = await (opts.fetch ?? fetch)(url, {
      ...init,
      signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout,
    });
    if (res.status === 404 || res.status === 400) return { error: "not_found" };
    if (res.status === 429 || res.status === 503) {
      const header = res.headers.get("retry-after") ?? "";
      // Seconds, or an HTTP date.
      const after = /^\d+$/.test(header.trim()) ? Number(header) * 1000 : Date.parse(header) - Date.now();
      return { error: "rate_limited", retryAfterMs: after > 0 ? after : undefined, status: res.status };
    }
    if (!res.ok) return { error: "unreachable" };
    const data: unknown = await res.json();
    return data === null || typeof data !== "object" ? { error: "unreachable" } : { data };
  } catch {
    return { error: "unreachable" };
  }
}

export const MB_INTERVAL_MS = 1000;
/** Two tries per call: with the network unplugged a call gives up after one retry, so the queue stops quickly. */
const TRIES = 2;
/** A few more on busy answers, while the pauses stay short: for a person waiting (an `urgent` client; its budget ends
 * it sooner), and whenever MusicBrainz names the pause. An overloaded MusicBrainz turns away every second call with
 * "Retry-After: 1" (2 Jan 2027), and asking a second later works. */
const BUSY_TRIES = 4;
const MAX_RETRY_WAIT_MS = 10_000;
/** After a busy answer the whole server waits: 2 s, 4 s, … up to 5 min (with jitter), and at least what Retry-After
 * says. The first `BUSY_TRIES` in a row wait only that, when it is given. */
export const BACKOFF_START_MS = 2000;
export const BACKOFF_CAP_MS = 5 * 60_000;
/** A longer Retry-After (hours, days) waits only this long: the backoff lives in memory, only a restart would end it. */
export const RETRY_AFTER_CAP_MS = 30 * 60_000;
// `artist`, `release-group`, `artist/<mbid>`: nothing else becomes part of the URL.
const PATH = /^[a-z-]+(\/[0-9a-f-]{36})?$/;

/** The CatodiMusic part of the User-Agent MusicBrainz asks for. */
export const UA_VERSION = "0.1";
/** "CatodiMusic/<version> ( <public URL> )": MusicBrainz asks for a contact; no personal e-mail. */
export const musicBrainzUserAgent = (version: string, contact: string) =>
  `CatodiMusic/${version}${contact.trim() ? ` ( ${contact.trim()} )` : ""}`;

/** One line and one backoff: every MusicBrainz client of a server shares one, so the server keeps MusicBrainz' rule
 * (one call a second, wait when busy) as a whole, not once per module. */
export function createMusicBrainzGate(clock: Clock = realClock, minIntervalMs = MB_INTERVAL_MS) {
  return {
    line: createLine(minIntervalMs, clock),
    /** MusicBrainz said "busy" `strikes` times in a row; nothing is sent before `until`. `limited` counts every
     *  "rate_limited" given (never reset), so a caller can tell that MusicBrainz was the busy one. */
    backoff: { strikes: 0, until: 0, status: null as number | null, limited: 0 },
  };
}
export type MusicBrainzGate = ReturnType<typeof createMusicBrainzGate>;
/** The server's MusicBrainz gate (music.enrich and music.requests both pass it). */
export const serverMusicBrainzGate = createMusicBrainzGate();

export type MusicBrainzOptions = HttpOptions & {
  baseUrl?: string;
  /** "CatodiMusic/<version> ( <public URL> )", asked per call: the public URL may be set after start. */
  userAgent: () => string;
  /** The admin switch, asked before every call. */
  enabled: () => boolean;
  minIntervalMs?: number;
  /** Jitter source; tests pass a fixed one. */
  random?: () => number;
  /** Shared with the server's other MusicBrainz clients; a client of its own without. */
  gate?: MusicBrainzGate;
  /** A person waits for this client's answers (music.requests): its calls go ahead of the background ones. */
  urgent?: boolean;
};

export function createMusicBrainzClient(opts: MusicBrainzOptions) {
  const clock = opts.clock ?? realClock;
  const interval = opts.minIntervalMs ?? MB_INTERVAL_MS;
  const base = (opts.baseUrl ?? "https://musicbrainz.org").replace(/\/+$/, "");
  const { line, backoff } = opts.gate ?? createMusicBrainzGate(clock, interval);
  const random = opts.random ?? Math.random;
  const held = () => backoff.until - clock.now();

  /** Like `get`, but says why there is no answer. `signal` gives up early (server shutdown). */
  function request(path: string, query: Record<string, string> = {}, signal?: AbortSignal): Promise<Outcome> {
    if (!opts.enabled()) return Promise.resolve({ error: "off" });
    if (!PATH.test(path)) return Promise.resolve({ error: "not_found" });
    const url = `${base}/ws/2/${path}?${new URLSearchParams({ ...query, fmt: "json" })}`;
    return line(
      async (): Promise<Outcome> => {
        const res = await ask();
        if (res.error === "rate_limited") backoff.limited++;
        return res;
      },
      {
        urgent: opts.urgent,
        // What `ask` turns away before sending anything.
        idle: () => !opts.enabled() || !!signal?.aborted || held() > (opts.urgent ? MAX_RETRY_WAIT_MS : 0),
      },
    );

    async function ask(): Promise<Outcome> {
      for (let attempt = 1; ; attempt++) {
        // Backing off: the background is busy without asking (the queue waits for `until` itself, see
        // `backoffState`); a person waiting sits out a short backoff, asking nothing meanwhile.
        if (held() > 0) {
          if (!opts.urgent || held() > MAX_RETRY_WAIT_MS) return { error: "rate_limited" };
          await clock.sleep(held());
        }
        // Switched off while waiting in line: nothing leaves the server.
        if (!opts.enabled()) return { error: "off" };
        if (signal?.aborted) return { error: "unreachable" };
        const res = await fetchJson(
          url,
          { headers: { "User-Agent": opts.userAgent(), Accept: "application/json" } },
          { ...opts, signal },
        );
        if (res.error === undefined || res.error === "not_found") {
          backoff.strikes = 0;
          backoff.until = 0;
          return res;
        }
        const miss = res.error;
        if (res.error === "rate_limited") {
          const told = Math.min(res.retryAfterMs ?? 0, RETRY_AFTER_CAP_MS);
          const step = backoff.strikes++ - (told ? BUSY_TRIES : 0);
          const exp = step < 0 ? 0 : Math.min(BACKOFF_CAP_MS, BACKOFF_START_MS * 2 ** step);
          backoff.until = Math.ceil(clock.now() + Math.max(exp / 2 + (random() * exp) / 2, told));
          backoff.status = res.status ?? null;
        }
        // A quick retry after the backoff's step, unless MusicBrainz asked for a longer pause.
        const pause = Math.max(held(), interval);
        // The extra tries are for a busy answer only: an unreachable MusicBrainz does not come back in a second.
        const tries = miss === "rate_limited" && (opts.urgent || res.retryAfterMs) ? BUSY_TRIES : TRIES;
        if (attempt >= tries || pause > MAX_RETRY_WAIT_MS) return { error: miss };
        await clock.sleep(pause);
      }
    }
  }

  const client: MusicBrainz = { get: async (path, query) => (await request(path, query)).data ?? null };
  /** When MusicBrainz may be asked again (0: now), the last busy status and how many in a row. */
  const backoffState = () => ({ ...backoff });
  return { ...client, request, backoffState };
}

export type MusicBrainzClient = ReturnType<typeof createMusicBrainzClient>;
