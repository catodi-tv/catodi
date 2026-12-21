// Watch history (SettingsHistory): the finished plays of a profile, one entry per item, newest first. Removing an
// entry deletes its play events only; the watched mark and the resume point stay.
import type { Db } from "@catodi/kernel/db";
import { and, desc, eq, max, sql } from "drizzle-orm";
import { item, season } from "../catalog/schema.ts";
import { playEvent } from "../state/schema.ts";

export type Played = {
  itemId: string;
  titleId: string;
  season: number | null;
  episode: number | null;
  at: Date;
  plays: number;
};

export function createHistory(d: Db["db"]) {
  return {
    async list(profileId: string, offset: number, limit: number): Promise<Played[]> {
      const last = max(playEvent.at);
      const rows = await d
        .select({
          itemId: item.id,
          titleId: item.titleId,
          kind: item.kind,
          season: season.number,
          number: item.number,
          at: last,
          plays: sql<number>`count(*)::int`,
        })
        .from(playEvent)
        .innerJoin(item, eq(item.id, playEvent.itemId))
        .leftJoin(season, eq(season.id, item.seasonId))
        .where(eq(playEvent.profileId, profileId))
        .groupBy(item.id, item.titleId, item.kind, season.number, item.number)
        .orderBy(desc(last), item.id)
        .offset(offset)
        .limit(limit);
      return rows.map((r) => ({
        itemId: r.itemId,
        titleId: r.titleId,
        season: r.kind === "episode" ? r.season : null,
        episode: r.kind === "episode" ? r.number : null,
        at: r.at as Date,
        plays: r.plays,
      }));
    },
    async remove(profileId: string, itemId: string): Promise<void> {
      await d.delete(playEvent).where(and(eq(playEvent.profileId, profileId), eq(playEvent.itemId, itemId)));
    },
  };
}
