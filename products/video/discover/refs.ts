// video.discover (spec.md "Titles Catodi remembers"): the IMDb ID, English name and dates of listed titles, asked of
// TMDB one title at a time in the background and kept in `discover_ref`.
import type { Db } from "@catodi/kernel/db";
import { inArray, lt, sql } from "drizzle-orm";
import type { Tmdb, TmdbMovie } from "../catalog/tmdb.ts";
import type { Ref } from "./cards.ts";
import { discoverRef } from "./schema.ts";

/** Titles asked at once, and at most waiting: more than a screen needs is left for the next visit. */
const AT_ONCE = 8;
const QUEUE = 400;
const DAY = 24 * 3600_000;
/** Older than this is read again behind the answer: dates move, a new film gets its IMDb ID late. */
const STALE_MS = 3 * DAY;
/** Not listed for this long: forgotten. */
const KEEP_MS = 90 * DAY;
/** After a failure TMDB is left alone this long. */
const PAUSE_MS = 60_000;

export const CINEMA = [2, 3];
export const HOME = [4, 5];

/** The first day of these release types per country. */
export function datesOf(x: Pick<TmdbMovie, "release_dates">, types: number[]): Record<string, string> {
  return Object.fromEntries(
    (x.release_dates?.results ?? []).flatMap((r) => {
      const [first] = r.release_dates
        .filter((d) => types.includes(d.type) && /^\d{4}-\d{2}-\d{2}/.test(d.release_date))
        .map((d) => d.release_date.slice(0, 10))
        .sort();
      return first ? [[r.iso_3166_1, first]] : [];
    }),
  );
}

/** The promise's value, or undefined after `ms`; the work goes on. */
export async function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: Timer | undefined;
  try {
    return await Promise.race([p, new Promise<undefined>((r) => (timer = setTimeout(r, Math.max(0, ms))))]);
  } finally {
    clearTimeout(timer);
  }
}

export function createRefs(deps: { db: Db["db"]; tmdb: Pick<Tmdb, "brief">; now?: () => number }) {
  const { db, tmdb } = deps;
  const now = deps.now ?? Date.now;
  const asked = new Map<string, Promise<void>>();
  const queue: (() => void)[] = [];
  let running = 0;
  let pausedUntil = 0;
  let swept = 0;

  async function read(subject: string) {
    const [, kind, id] = subject.split(":") as [string, "movie" | "tv", string];
    if (running >= AT_ONCE) await new Promise<void>((r) => queue.push(r));
    else running++;
    try {
      if (now() < pausedUntil) return;
      const x = await tmdb.brief(kind, Number(id));
      const row = {
        imdbId: x?.external_ids?.imdb_id || null,
        name: x?.title || x?.name || null,
        released: x?.release_date || x?.first_air_date || null,
        cinema: x ? datesOf(x, CINEMA) : {},
        home: x ? datesOf(x, HOME) : {},
        checkedAt: new Date(now()),
      };
      await db
        .insert(discoverRef)
        .values({ subject, ...row })
        .onConflictDoUpdate({ target: discoverRef.subject, set: row });
      if (now() - swept > DAY) {
        swept = now();
        await db.delete(discoverRef).where(lt(discoverRef.checkedAt, new Date(now() - KEEP_MS)));
      }
    } catch {
      // TMDB (or the database) is not there: the cards do without, the next visit after the pause asks again.
      pausedUntil = now() + PAUSE_MS;
    } finally {
      const next = queue.shift();
      if (next) next();
      else running--;
      asked.delete(subject);
    }
  }
  const ask = (subject: string) => {
    const had = asked.get(subject);
    if (had) return had;
    if (asked.size >= QUEUE || now() < pausedUntil) return undefined;
    const p = read(subject);
    asked.set(subject, p);
    return p;
  };

  return {
    async of(subjects: string[]): Promise<Map<string, Ref>> {
      if (!subjects.length) return new Map();
      const rows = await db.select().from(discoverRef).where(inArray(discoverRef.subject, subjects));
      return new Map(rows.map(({ subject, checkedAt: _, ...r }) => [subject, r]));
    },
    /** Asks for the subjects not known yet and waits for them at most `ms`; old ones are read again behind. */
    async fill(subjects: string[], ms: number): Promise<void> {
      if (!subjects.length) return;
      const rows = await db
        .select({
          subject: discoverRef.subject,
          old: sql<boolean>`${discoverRef.checkedAt} < ${new Date(now() - STALE_MS).toISOString()}::timestamptz`,
        })
        .from(discoverRef)
        .where(inArray(discoverRef.subject, subjects));
      const known = new Set(rows.map((r) => r.subject));
      const missing = subjects.filter((s) => !known.has(s)).flatMap((s) => ask(s) ?? []);
      for (const r of rows) if (r.old) ask(r.subject);
      if (missing.length) await within(Promise.all(missing), ms);
    },
  };
}

export type Refs = ReturnType<typeof createRefs>;
