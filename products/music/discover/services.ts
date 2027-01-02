// The two outside services (spec.md, "Accounts and scrobbling"): THE one ListenBrainz client and THE one Last.fm
// client of the server. Every call waits its turn on the service's gate. Tokens go into a header (ListenBrainz) or
// the signed body (Last.fm) only, never into a URL, a log line or an answer. Tests pass a fake `fetch`.
import { createHash } from "node:crypto";
import type { Logger } from "@catodi/kernel";

export const LB_BASE_URL = "https://api.listenbrainz.org";
/** ListenBrainz' data sets that have no place in its main API yet, run by the same people; no account. */
export const LB_LABS_URL = "https://labs.api.listenbrainz.org";
/** Sessions of the last years, the artists most often heard together in one: the data behind its similar artists. */
const LB_SIMILAR = "session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30";
export const LB_MIN_INTERVAL_MS = 1000;
/** ListenBrainz takes up to 1000 listens per submit; smaller batches keep one bad listen from holding back many. */
export const LB_MAX_BATCH = 100;
export const LASTFM_API_URL = "https://ws.audioscrobbler.com/2.0/";
export const LASTFM_AUTH_URL = "https://www.last.fm/api/auth/";
export const LASTFM_MAX_BATCH = 50;
/** Last.fm asks for no more than five calls a second from one server. */
export const LASTFM_MIN_INTERVAL_MS = 250;
const USER_AGENT = "CatodiMusic";
const CALL_MS = 20_000;

export type Clock = { now(): number; sleep(ms: number): Promise<void> };
export const realClock: Clock = { now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/** Calls in line, each starting at least `minMs` after the one before. `later` pushes the next start back (a 429). */
export function createGate(minMs: number, clock: Clock) {
  let next = 0;
  let line: Promise<void> = Promise.resolve();
  return {
    wait(): Promise<void> {
      const turn = line.then(async () => {
        const wait = next - clock.now();
        if (wait > 0) await clock.sleep(wait);
        next = clock.now() + minMs;
      });
      line = turn;
      return turn;
    },
    later(ms: number) {
      next = Math.max(next, clock.now() + ms);
    },
  };
}

export type SendResult = "ok" | "retry" | "drop" | "disconnected";

/** One listen as a service gets it: the library's names, MusicBrainz IDs where known. */
export type Listen = {
  playId: string;
  trackId: string;
  listenedAt: number;
  durationMs: number;
  title: string;
  artist: string;
  album: string;
  trackNumber: number | null;
  recordingMbid: string | null;
  releaseMbid: string | null;
  artistMbids: string[];
};

/** What ListenBrainz counts the listeners of, by MusicBrainz ID. */
export type Counted = "recording" | "release-group" | "artist";

export type ServiceOptions = { fetch?: typeof fetch; clock?: Clock; log: Logger };

const lbResult = (status: number | null): SendResult =>
  status === null || status === 429 || status >= 500
    ? "retry"
    : status === 401
      ? "disconnected"
      : status < 300
        ? "ok"
        : "drop";

export function createListenBrainz(opts: ServiceOptions & { baseUrl?: string }) {
  const doFetch = opts.fetch ?? fetch;
  const base = opts.baseUrl ?? LB_BASE_URL;
  const gate = createGate(LB_MIN_INTERVAL_MS, opts.clock ?? realClock);

  /** One call in line. null: unreachable. */
  async function request(
    method: "GET" | "POST",
    path: string,
    o: { query?: Record<string, string>; body?: unknown; token?: string; root?: string } = {},
  ): Promise<{ status: number; body: unknown } | null> {
    await gate.wait();
    const qs = o.query ? `?${new URLSearchParams(o.query)}` : "";
    const headers: Record<string, string> = { accept: "application/json", "user-agent": USER_AGENT };
    if (o.token) headers.authorization = `Token ${o.token}`;
    if (o.body !== undefined) headers["content-type"] = "application/json";
    try {
      const res = await doFetch(`${o.root ?? `${base}/1`}/${path}${qs}`, {
        method,
        headers,
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
        redirect: "error",
        signal: AbortSignal.timeout(CALL_MS),
      });
      if (res.status === 429) {
        const reset = Number(res.headers.get("x-ratelimit-reset-in"));
        gate.later((Number.isFinite(reset) && reset > 0 ? reset : 10) * 1000);
      }
      return { status: res.status, body: await res.json().catch(() => null) };
    } catch (err) {
      opts.log("warn", "listenbrainz unreachable", { path: path.split("/")[0], err: (err as Error)?.name });
      return null;
    }
  }

  return {
    /** GET as JSON; null when not found or unreachable. */
    async get(path: string, query?: Record<string, string>, token?: string): Promise<unknown | null> {
      const res = await request("GET", path, { query, token });
      return res?.status === 200 ? res.body : null;
    },
    /** The artists people listen to in the same sessions (raw rows); null when unreachable. */
    async similarArtists(mbid: string): Promise<unknown | null> {
      const query = { artist_mbids: mbid, algorithm: LB_SIMILAR };
      const res = await request("GET", "similar-artists/json", { query, root: LB_LABS_URL });
      return res?.status === 200 ? res.body : null;
    },
    /** The recordings that fit "artist title", best first (raw rows, at most 10); null when unreachable. */
    async searchRecordings(query: string): Promise<unknown | null> {
      const res = await request("GET", "recording-search/json", { query: { query }, root: LB_LABS_URL });
      return res?.status === 200 ? res.body : null;
    },
    /** How many people listened to each of up to 1000 (raw rows); null when unreachable. */
    async listeners(kind: Counted, mbids: string[]): Promise<unknown | null> {
      const res = await request("POST", `popularity/${kind}`, {
        body: { [`${kind.replace("-", "_")}_mbids`]: mbids },
      });
      return res?.status === 200 ? res.body : null;
    },
    /** `validate-token`: the account name, "invalid", or null when ListenBrainz could not be asked. */
    async validate(token: string): Promise<{ username: string } | "invalid" | null> {
      const res = await request("GET", "validate-token", { token });
      if (!res || res.status === 429 || res.status >= 500) return null;
      const body = res.body as { valid?: boolean; user_name?: string } | null;
      return res.status === 200 && body?.valid && body.user_name ? { username: body.user_name } : "invalid";
    },
    async submit(token: string, listens: Listen[]): Promise<SendResult> {
      const payload = listens.map((l) => ({
        listened_at: Math.floor(l.listenedAt / 1000),
        track_metadata: {
          artist_name: l.artist,
          track_name: l.title,
          release_name: l.album,
          additional_info: {
            duration_ms: l.durationMs,
            ...(l.trackNumber ? { tracknumber: l.trackNumber } : {}),
            ...(l.recordingMbid ? { recording_mbid: l.recordingMbid } : {}),
            ...(l.releaseMbid ? { release_mbid: l.releaseMbid } : {}),
            ...(l.artistMbids.length ? { artist_mbids: l.artistMbids } : {}),
            media_player: "Catodi Music",
            submission_client: "Catodi Music",
          },
        },
      }));
      const res = await request("POST", "submit-listens", {
        token,
        body: { listen_type: payload.length === 1 ? "single" : "import", payload },
      });
      return lbResult(res?.status ?? null);
    },
  };
}
export type ListenBrainz = ReturnType<typeof createListenBrainz>;

/** Last.fm's api_sig: md5 of every parameter but `format` and `callback`, sorted by name as name+value, then the secret. */
export function sign(params: Record<string, string>, secret: string) {
  const text = Object.keys(params)
    .filter((k) => k !== "format" && k !== "callback")
    .sort()
    .map((k) => `${k}${params[k]}`)
    .join("");
  return createHash("md5").update(`${text}${secret}`, "utf8").digest("hex");
}

/** Error codes (last.fm/api/errorcodes): 9 = the session key no longer works; these are worth another try. */
const RETRY_CODES = new Set([8, 10, 11, 13, 16, 26, 29]);
type Answer = { status: number; body: Record<string, unknown> | null } | null;
const lfmResult = (res: Answer): SendResult => {
  // No JSON on a 2xx is a proxy's page, not Last.fm: keep the listens.
  if (!res || res.status === 429 || res.status >= 500 || !res.body) return "retry";
  const code = res.body.error;
  if (typeof code !== "number") return res.status < 300 ? "ok" : "drop";
  if (code === 9) return "disconnected";
  return RETRY_CODES.has(code) ? "retry" : "drop";
};

export function createLastfm(
  opts: ServiceOptions & { baseUrl?: string; account: { key: string; secret: string } | null },
) {
  const doFetch = opts.fetch ?? fetch;
  const base = opts.baseUrl ?? LASTFM_API_URL;
  const gate = createGate(LASTFM_MIN_INTERVAL_MS, opts.clock ?? realClock);
  const acc = opts.account;

  async function call(params: Record<string, string>): Promise<Answer> {
    if (!acc) return null;
    const all = { ...params, api_key: acc.key };
    const body = new URLSearchParams({ ...all, api_sig: sign(all, acc.secret), format: "json" });
    await gate.wait();
    try {
      const res = await doFetch(base, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": USER_AGENT },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(CALL_MS),
      });
      return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null };
    } catch (err) {
      opts.log("warn", "lastfm unreachable", { method: params.method, err: (err as Error)?.name });
      return null;
    }
  }

  return {
    configured: () => !!acc,
    /** Where the person approves Catodi Music; Last.fm comes back to `cb` with `token=` added. */
    authUrl: (cb: string) => (acc ? `${LASTFM_AUTH_URL}?${new URLSearchParams({ api_key: acc.key, cb })}` : null),
    /** auth.getSession: the account name and session key, "invalid", or null when Last.fm could not be asked. */
    async session(token: string): Promise<{ username: string; key: string } | "invalid" | null> {
      const res = await call({ method: "auth.getSession", token });
      const r = lfmResult(res);
      if (r === "retry") return null;
      const s = (res?.body?.session ?? null) as { name?: string; key?: string } | null;
      return r === "ok" && s?.name && s.key ? { username: s.name, key: s.key } : "invalid";
    },
    async scrobble(sessionKey: string, listens: Listen[]): Promise<SendResult> {
      const params: Record<string, string> = { method: "track.scrobble", sk: sessionKey };
      listens.forEach((l, i) => {
        params[`artist[${i}]`] = l.artist;
        params[`track[${i}]`] = l.title;
        params[`timestamp[${i}]`] = String(Math.floor(l.listenedAt / 1000));
        params[`album[${i}]`] = l.album;
        params[`duration[${i}]`] = String(Math.round(l.durationMs / 1000));
        if (l.trackNumber) params[`trackNumber[${i}]`] = String(l.trackNumber);
        if (l.recordingMbid) params[`mbid[${i}]`] = l.recordingMbid;
      });
      return lfmResult(await call(params));
    },
  };
}
export type Lastfm = ReturnType<typeof createLastfm>;
