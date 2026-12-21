// Reads video.screens needs from the tables of its neighbours (kept here so tests wire the same ones).
import type { Db } from "@catodi/kernel/db";
import { and, eq, like, lte, max, sql } from "drizzle-orm";
import { externalId, item, title, tmdbValue } from "../catalog/index.ts";
import { playState } from "../state/schema.ts";

const TMDB = /^tmdb:(movie|tv):(\d+)$/;

/** The title a TMDB subject is in the library as, or null. */
export async function titleOfSubject(d: Db["db"], subject: string): Promise<string | null> {
  const m = TMDB.exec(subject);
  if (!m) return null;
  const [r] = await d
    .select({ id: externalId.owner })
    .from(externalId)
    .where(
      and(
        eq(externalId.source, "tmdb"),
        eq(externalId.value, tmdbValue(m[1] as "movie" | "tv", Number(m[2]))),
        like(externalId.owner, "ti_%"),
      ),
    );
  return r?.id ?? null;
}

/** Titles the profile finished an item of, newest first ("Weil du … geschaut hast"). */
export async function lastWatchedTitles(d: Db["db"], profileId: string, limit: number): Promise<string[]> {
  const last = max(playState.finishedAt);
  const rows = await d
    .select({ id: item.titleId })
    .from(playState)
    .innerJoin(item, eq(item.id, playState.itemId))
    .where(and(eq(playState.profileId, profileId), eq(playState.watched, true)))
    .groupBy(item.titleId)
    .orderBy(sql`${last} desc nulls last`, item.titleId)
    .limit(limit);
  return rows.map((r) => r.id);
}

/**
 * The date each title counts by for Home's top 10 (top.ts), in one aggregate: a film's release date, a show's last
 * episode aired by today (else its first air date). Titles without either are left out.
 */
export async function releaseDates(d: Db["db"], today: string): Promise<Map<string, string>> {
  const rows = await d
    .select({ id: title.id, date: sql<string | null>`coalesce(max(${item.airDate}), ${title.released})::text` })
    .from(title)
    .leftJoin(
      item,
      and(eq(item.titleId, title.id), eq(title.kind, "series"), eq(item.kind, "episode"), lte(item.airDate, today)),
    )
    .groupBy(title.id);
  return new Map(rows.flatMap((r) => (r.date ? [[r.id, r.date] as const] : [])));
}
