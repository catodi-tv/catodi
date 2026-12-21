// Lyrics (spec.md): a sidecar `.lrc` next to the file, then the tags (synced before plain), then LRCLIB on demand
// behind `lyrics.lrclib`, cached in `lyrics_cache`. No translation (spec.md).
import { readFile, stat } from "node:fs/promises";
import { mediaFile } from "@catodi/files";
import type { Logger } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { eq } from "drizzle-orm";
import { parseFile } from "music-metadata";
import type { Track } from "../library/query.ts";
import { track } from "../scan/schema.ts";
import { type Found, type LyricLine, language, parseLrc } from "./lrc.ts";
import { lyricsCache } from "./schema.ts";

const DAY = 86_400_000;
/** LRCLIB said "not found": not asked again for this long. */
export const LRCLIB_BACKOFF_MS = 7 * DAY;
/** LRCLIB allows about 45 calls a minute without an identified client: one per 1.4 s, server-wide. */
export const LRCLIB_INTERVAL_MS = 1400;
/** After a 429 without Retry-After, and after LRCLIB could not be reached, nobody asks it for this long. */
const LRCLIB_PAUSE_MS = 60_000;
const LRCLIB_DOWN_PAUSE_MS = 30_000;
/** A caller that would wait longer than this for its turn gets "nothing now" (not cached) instead of hanging. */
const MAX_WAIT_MS = 5000;
const MAX_SIDECAR_BYTES = 1 << 20;
const TIMEOUT_MS = 10_000;
const USER_AGENT = "Catodi Music (self-hosted music server)";

export type Lyrics = {
  trackId: string;
  source: "sidecar" | "embedded" | "lrclib";
  synced: LyricLine[] | null;
  plain: string | null;
  instrumental: boolean;
  language: string | null;
};

/** `turn` waits for a free slot `intervalMs` after the last one, false when that is more than `maxWaitMs` away;
 * `pause` keeps every slot shut for `ms` (a 429, a service that is down). */
export function slotLimiter(intervalMs: number, maxWaitMs = MAX_WAIT_MS) {
  let next = 0;
  return {
    async turn() {
      const now = Date.now();
      const at = Math.max(now, next);
      if (at - now > maxWaitMs) return false;
      next = at + intervalMs;
      if (at > now) await Bun.sleep(at - now);
      return true;
    },
    pause(ms: number) {
      next = Math.max(next, Date.now() + ms);
    },
  };
}

const retryAfterMs = (res: Response) => {
  const s = Number(res.headers.get("retry-after"));
  return Number.isFinite(s) && s > 0 ? s * 1000 : LRCLIB_PAUSE_MS;
};
const str = (v: unknown) => (typeof v === "string" ? v : "");
const sigOf = (size: number, mtimeMs: number, kind: string) => `${kind}:${size}:${Math.floor(mtimeMs)}`;

/** Embedded lyrics: an entry with timed lines wins over plain text (which may itself be LRC). */
async function fromTags(path: string): Promise<Found | null> {
  const meta = await parseFile(path, { skipCovers: true, duration: false }).catch(() => null);
  let plain: Found | null = null;
  for (const e of meta?.common.lyrics ?? []) {
    const lang = language(e.language);
    // timeStampFormat 2 = milliseconds; MPEG-frame stamps cannot be turned into time without the audio.
    const timed = e.timeStampFormat === 2 ? e.syncText.filter((l) => typeof l.timestamp === "number") : [];
    if (timed.length > 0) {
      const synced = timed.map((l) => ({ ms: Math.max(0, Math.round(l.timestamp as number)), text: l.text.trim() }));
      synced.sort((a, b) => a.ms - b.ms);
      return { synced, plain: synced.map((l) => l.text).join("\n"), language: lang };
    }
    const parsed = e.text ? parseLrc(e.text) : null;
    if (parsed?.synced) return { ...parsed, language: parsed.language ?? lang };
    if (parsed && !plain) plain = { ...parsed, language: parsed.language ?? lang };
  }
  return plain;
}

type Row = typeof lyricsCache.$inferSelect;
const toLyrics = (row: Row): Lyrics => ({
  trackId: row.trackId,
  source: row.source as Lyrics["source"],
  synced: row.synced ? (JSON.parse(row.synced) as LyricLine[]) : null,
  plain: row.plain,
  instrumental: row.instrumental,
  language: row.language,
});

export function createLyrics(deps: {
  db: Db;
  log: Logger;
  /** Whether LRCLIB may be asked (the admin switch). */
  lrclib: () => boolean;
  fetch?: typeof fetch;
  lrclibUrl?: string;
  lrclibIntervalMs?: number;
  now?: () => number;
}) {
  const { db, log } = deps;
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const lrclibUrl = (deps.lrclibUrl ?? "https://lrclib.net").replace(/\/+$/, "");
  const slots = slotLimiter(deps.lrclibIntervalMs ?? LRCLIB_INTERVAL_MS);
  const asking = new Map<string, Promise<Found | "instrumental" | "not_found" | null>>();

  const save = (row: Row) =>
    db.db.insert(lyricsCache).values(row).onConflictDoUpdate({ target: lyricsCache.trackId, set: row });

  /** Found, instrumental, not found (cached with back-off) or null: busy or unreachable (not cached). */
  async function askLrclib(t: Track): Promise<Found | "instrumental" | "not_found" | null> {
    if (!(await slots.turn())) return null;
    const artist = t.artists
      .filter((a) => a.role === "main")
      .map((a) => a.name)
      .join(", ");
    const q = new URLSearchParams({
      track_name: t.title,
      artist_name: artist,
      album_name: t.albumTitle,
      duration: String(Math.round(t.durationMs / 1000)),
    });
    try {
      const res = await doFetch(`${lrclibUrl}/api/get?${q}`, {
        headers: { "user-agent": USER_AGENT, accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 404) return "not_found";
      if (res.status === 429) {
        slots.pause(retryAfterMs(res));
        log("warn", "lrclib asked us to slow down", { retryAfter: res.headers.get("retry-after") });
        return null;
      }
      if (!res.ok) {
        log("warn", "lrclib answered with an error", { status: res.status });
        return null;
      }
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body !== "object") return null;
      if (body.instrumental === true) return "instrumental";
      return parseLrc(str(body.syncedLyrics)) ?? parseLrc(str(body.plainLyrics)) ?? "not_found";
    } catch (err) {
      // Down or slow: everyone gets "nothing now" at once for a while instead of each waiting out the timeout.
      slots.pause(LRCLIB_DOWN_PAUSE_MS);
      log("warn", "lrclib could not be reached", { err });
      return null;
    }
  }

  /** The lyrics of a track the caller may see, or null. */
  async function get(t: Track): Promise<Lyrics | null> {
    const [file] = await db.db
      .select({ path: mediaFile.path, size: mediaFile.size, mtime: mediaFile.mtime })
      .from(track)
      .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
      .where(eq(track.id, t.id));
    if (!file) return null;
    const sidecar = `${file.path.replace(/\.[^./]+$/, "")}.lrc`;
    const side = await stat(sidecar).catch(() => null);
    const usable = side?.isFile() && side.size <= MAX_SIDECAR_BYTES ? side : null;
    const sig = usable ? sigOf(usable.size, usable.mtimeMs, "lrc") : sigOf(file.size, file.mtime.getTime(), "audio");

    let [row] = await db.db.select().from(lyricsCache).where(eq(lyricsCache.trackId, t.id));
    if (!row || row.fileSig !== sig) {
      const lrc = usable ? parseLrc(await readFile(sidecar, "utf8").catch(() => "")) : null;
      const found = lrc ?? (await fromTags(file.path));
      row = {
        trackId: t.id,
        source: lrc ? "sidecar" : found ? "embedded" : null,
        synced: found?.synced ? JSON.stringify(found.synced) : null,
        plain: found?.plain ?? null,
        instrumental: false,
        language: found?.language ?? null,
        fileSig: sig,
        checkedAt: null,
      };
      await save(row);
    }

    const checked = row.checkedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
    if (!row.source && deps.lrclib() && now() - checked >= LRCLIB_BACKOFF_MS) {
      // Two people opening the same track at once make one call.
      let pending = asking.get(t.id);
      if (!pending) {
        pending = askLrclib(t).finally(() => asking.delete(t.id));
        asking.set(t.id, pending);
      }
      const got = await pending;
      if (got !== null) {
        const found = typeof got === "string" ? null : got;
        row = {
          ...row,
          source: got === "not_found" ? null : "lrclib",
          synced: found?.synced ? JSON.stringify(found.synced) : null,
          plain: found?.plain ?? null,
          instrumental: got === "instrumental",
          language: found?.language ?? null,
          checkedAt: new Date(now()),
        };
        await save(row);
      }
    }
    return row.source ? toLyrics(row) : null;
  }

  return { get };
}
