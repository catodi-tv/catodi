// Structured JSON logs, one line per event. Nothing secret may reach a line: any field whose name looks secret is
// masked, Catodi bearer tokens (`ctk_<kind>_…`) are masked inside every string, and request lines name the route pattern, never the path.

export const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
export type Level = keyof typeof LEVELS;
export type Fields = Record<string, unknown>;
export type Logger = ((level: Level, msg: string, fields?: Fields) => void) & { level: Level };

const REDACTED = "[redacted]";
const SECRET_KEY = /authorization|cookie|token|secret|password|passwd|api[-_]?key|signature/i;
// Secrets by their shape, wherever they appear: messages, stderr tails, argv, player events, notes. Catodi bearer
// tokens (docs/specs/ids.md §6), `/s/` capability tokens (the path keeps its shape), `Bearer …` and secret-named
// headers or `key=value` pairs (cookies, API keys), JWTs (the TMDB read token) and sealed token-box values.
const SHAPES: [RegExp, string][] = [
  [/ctk_([a-z])_[A-Za-z0-9_-]+/g, "ctk_$1_[redacted]"],
  [/\/s\/[A-Za-z0-9._~%-]{10,}/g, "/s/…"],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [redacted]"],
  [/\b((?:set-)?cookie|authorization|x-api-key|api-key)(["']?\s*[:=]\s*)[^\r\n]+/gi, "$1$2[redacted]"],
  [/\b(api[-_]?key|access[-_]?token|token|password|passwd|secret|signature|sig)=[^\s&"';]+/gi, "$1=[redacted]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, "[redacted-jwt]"],
  [/\bv1\.[A-Za-z0-9_-]{40,}/g, "v1.[redacted]"],
];

export function parseLevel(value: string | undefined): Level {
  const v = value?.toLowerCase();
  return v && v in LEVELS ? (v as Level) : "info";
}

export const maskTokens = (text: string) => SHAPES.reduce((t, [re, to]) => t.replace(re, to), text);

export function mask(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return maskTokens(value);
  if (value === null || typeof value !== "object") return value;
  // Past the depth limit we can't check key names, so never write the raw subtree.
  if (depth > 4) return "[truncated]";
  if (value instanceof Error) return mask({ name: value.name, message: value.message, stack: value.stack }, depth);
  if (Array.isArray(value)) return value.map((v) => mask(v, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? REDACTED : mask(v, depth + 1)]),
  );
}

export function createLogger(
  level: Level = "info",
  write: (line: string) => void = (l) => console.log(l),
  now: () => Date = () => new Date(),
): Logger {
  const log = ((lvl: Level, msg: string, fields: Fields = {}) => {
    if (LEVELS[lvl] < LEVELS[log.level]) return;
    // Fixed keys last, so a caller field can't overwrite level, msg or time.
    write(JSON.stringify({ ...(mask(fields) as Fields), time: now().toISOString(), level: lvl, msg: maskTokens(msg) }));
  }) as Logger;
  log.level = level;
  return log;
}

/** A request slower than this is logged as a warning ("slow request"). */
export const SLOW_REQUEST_MS = 1000;

// Routes asked every few seconds by machines (the health probe, the transcode workers' claims and heartbeats, the TV
// remote's long poll): a fine answer is a debug line, so the info log shows what people did.
const CHATTY = /^\/api\/v1\/(health$|workers\/|remote\/wait$)/;
// Routes that wait on purpose (the workers' job-claim long poll holds up to LONG_POLL_MS, the TV remote's wait about
// 25 s): never a "slow request".
const LONG_POLL = /^\/api\/v1\/(workers\/:wk\/claims|remote\/wait)$/;

// The route pattern that answered each request, noted by the server's first middleware (Hono's `routePath`).
const routes = new WeakMap<Request, string>();
/** Notes the route pattern (`/api/v1/albums/:al`) that answered `req`, for its request line. */
export const noteRoute = (req: Request, pattern: string) => void routes.set(req, pattern);

/**
 * Writes the one line per request: method, route pattern (never the raw path, which carries IDs and tokens, nor the
 * query), status and duration in ms, and for a refused request (4xx or 5xx with a problem body) its `code` and
 * `params`, masked like every field. A request no route answered (the web files) has route "web" when `web`, else "-".
 * A 5xx is an error line, one slower than `SLOW_REQUEST_MS` a warning (except a long poll, which waits on purpose), a fine answer on a machine route (health,
 * worker claims and heartbeats) debug, everything else info.
 */
export async function logRequest(log: Logger, req: Request, res: Response, ms: number, web = false): Promise<void> {
  const route = routes.get(req) ?? (web ? "web" : "-");
  const fields: Fields = { method: req.method, route, status: res.status, ms: Math.round(ms) };
  if (res.status >= 400 && res.headers.get("content-type")?.startsWith("application/problem+json")) {
    try {
      const p = (await res.clone().json()) as { code?: unknown; params?: Record<string, unknown> };
      fields.code = p.code;
      if (p.params && Object.keys(p.params).length) fields.params = p.params;
    } catch {} // an unreadable body still leaves the line without its code
  }
  if (res.status >= 500) log("error", "request", fields);
  else if (ms > SLOW_REQUEST_MS && !LONG_POLL.test(route)) log("warn", "slow request", fields);
  else log(res.status < 400 && CHATTY.test(route) ? "debug" : "info", "request", fields);
}
