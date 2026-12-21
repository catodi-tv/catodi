// The last `LOG_LINES` log lines in memory, for the admin log viewer (`searchLogs`, `server_logs`) until core has one
// (architecture §15). servers/music/main.ts tees the logger's `write` into `logBuffer.push`, so a line arrives here
// exactly as written: already masked by core/kernel's log. Nothing is written to disk; a restart empties it.
import type { admin } from "@catodi/contract/music";
import type { z } from "zod";

type LogLine = z.infer<typeof admin.LogLine>;
type LogQuery = z.output<typeof admin.searchLogs.request.query>;
type Level = LogLine["level"];

/** ~5000 short JSON lines are a few MB: an evening of a household's requests. */
export const LOG_LINES = 5000;
const RANK: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
/** The message diagnostics writes for a report an app sent. */
export const CLIENT_MSG = "client diagnostics";

type Parsed = LogLine & { text: string; ms: number };

function parse(raw: string, now: number): Parsed {
  let obj: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(raw);
    obj = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : { msg: raw };
  } catch {
    obj = { msg: raw };
  }
  const { time, level, msg, ...fields } = obj;
  const at = typeof time === "string" ? Date.parse(time) : Number.NaN;
  const ms = Number.isFinite(at) ? at : now;
  const m = typeof msg === "string" ? msg : "";
  return {
    at: new Date(ms).toISOString(),
    ms,
    level: typeof level === "string" && level in RANK ? (level as Level) : "info",
    source: m === CLIENT_MSG ? "client" : "server",
    msg: m,
    fields,
    // What the search matches: the message and the field values, lower-cased once.
    text: `${m} ${JSON.stringify(fields)}`.toLowerCase(),
  };
}

/** A ring of parsed lines; `query` answers newest first. */
export function createLogBuffer(max = LOG_LINES, now = Date.now) {
  const ring: Parsed[] = [];
  let next = 0;
  return {
    push(line: string) {
      const parsed = parse(line, now());
      if (ring.length < max) ring.push(parsed);
      else ring[next] = parsed;
      next = (next + 1) % max;
    },
    query(q: LogQuery): { items: LogLine[] } {
      const needle = q.q?.trim().toLowerCase();
      const items: LogLine[] = [];
      for (let i = 1; i <= ring.length && items.length < q.limit; i++) {
        const l = ring[(next - i + ring.length * 2) % ring.length];
        if (!l || RANK[l.level] < RANK[q.level]) continue;
        if (q.source && l.source !== q.source) continue;
        if (needle && !l.text.includes(needle)) continue;
        const { text: _t, ms: _m, ...line } = l;
        items.push(line);
      }
      return { items };
    },
  };
}

/** The one buffer of this process (one server per process, as in the core modules). */
export const logBuffer = createLogBuffer();
