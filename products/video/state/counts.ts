// video.state's episode counts (spec.md "Episode counts"): per series and season, the episodes in the library, how
// many the profile watched and how many are new since it last played the series. One grouped query for any number
// of titles, so a screen of 60 cards costs one query, not 60.
import type { videoCommon } from "@catodi/contract";
import type { Db } from "@catodi/kernel/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { item, season } from "../catalog/schema.ts";
import { playState } from "./schema.ts";

export type Episodes = z.infer<typeof videoCommon.Episodes>;
export type EpisodeCounts = {
  /** The card's band: every season but the specials (0). */
  eps: Episodes;
  /** By season number (0 and episodes without a season under their own keys; no season: -1). */
  seasons: Map<number, Episodes>;
};

/**
 * Counts for these titles (movies simply have no row). Episodes with a file, joined parts left out (as smartlists
 * `watchedTitles`). New: unwatched and added after the profile's last play of any episode of the series, the rule
 * of `seriesWithNewEpisodes`. `profileId` null (no profile): watched and new are 0.
 */
export async function episodeCounts(
  d: Db["db"],
  profileId: string | null,
  titleIds: string[],
): Promise<Map<string, EpisodeCounts>> {
  const out = new Map<string, EpisodeCounts>();
  if (!titleIds.length) return out;
  // ponytail: "" matches no profile, so a guest runs the same query; counts ignore library restrictions (a viewer
  // limited to some libraries sees every episode counted). Filter by version library if a household needs it.
  const pid = profileId ?? "";
  const last = d
    .select({ titleId: item.titleId, at: sql<Date>`max(${playState.updatedAt})`.as("last_at") })
    .from(playState)
    .innerJoin(item, eq(item.id, playState.itemId))
    .where(and(eq(playState.profileId, pid), eq(item.kind, "episode"), inArray(item.titleId, titleIds)))
    .groupBy(item.titleId)
    .as("last");
  const rows = await d
    .select({
      titleId: item.titleId,
      season: season.number,
      total: sql<number>`count(*)::int`,
      watched: sql<number>`(count(*) filter (where ${playState.watched}))::int`,
      new: sql<number>`(count(*) filter (where not coalesce(${playState.watched}, false) and ${item.addedAt} > ${last.at}))::int`,
    })
    .from(item)
    .leftJoin(season, eq(season.id, item.seasonId))
    .leftJoin(playState, and(eq(playState.itemId, item.id), eq(playState.profileId, pid)))
    .leftJoin(last, eq(last.titleId, item.titleId))
    .where(and(inArray(item.titleId, titleIds), eq(item.kind, "episode"), isNull(item.virtual), isNull(item.joinedTo)))
    .groupBy(item.titleId, season.number);
  for (const r of rows) {
    const c = out.get(r.titleId) ?? { eps: { total: 0, watched: 0, new: 0 }, seasons: new Map() };
    const n = { total: r.total, watched: r.watched, new: r.new };
    c.seasons.set(r.season ?? -1, n);
    if (r.season !== 0) {
      c.eps.total += n.total;
      c.eps.watched += n.watched;
      c.eps.new += n.new;
    }
    out.set(r.titleId, c);
  }
  return out;
}

/**
 * Series whose newest episode file arrived after the profile last played any of its episodes ("Neue Folgen").
 * Episodes TMDB knew before their file came count from the file (the catalogue moves `addedAt` then).
 */
export async function seriesWithNewEpisodes(d: Db["db"], profileId: string): Promise<Set<string>> {
  const rows = await d
    .select({ id: item.titleId })
    .from(item)
    .leftJoin(playState, and(eq(playState.itemId, item.id), eq(playState.profileId, profileId)))
    .where(and(eq(item.kind, "episode"), isNull(item.virtual)))
    .groupBy(item.titleId)
    .having(sql`max(${playState.updatedAt}) is not null and max(${item.addedAt}) > max(${playState.updatedAt})`);
  return new Set(rows.map((r) => r.id));
}
