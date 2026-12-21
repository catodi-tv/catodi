// Claim order of a file's bulk analysis (keyframes, keyframes-scan, fingerprint) by what people see first
// (docs/reports/worker-speed.md §4.4): Continue watching, then Recently added, then the first episodes of a season
// (two of them give the intro and credits markers), then the rest. Play still hurries a file past all of these.
// The sprite backfill walks the whole library in the same order, behind everything else (`BACKGROUND`).
import { mediaFile, mediaStream } from "@catodi/files";
import { BACKGROUND, job } from "@catodi/jobs";
import type { Db } from "@catodi/kernel/db";
import { and, inArray, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { item } from "../catalog/schema.ts";
import { playState } from "../state/schema.ts";
import { playbackExtract } from "./schema.ts";

/** core/jobs `priority` per tier: lower is claimed first; the analysis kinds' own priority is 2. */
export const TIER = { watching: 2, recent: 3, firstEpisodes: 4, rest: 5 } as const;
/** "Recently added": on disk this recently (the file's mtime, so a reset does not make everything new). */
export const RECENT_MS = 30 * 24 * 3600_000;
/** A failed backfill sprite job is tried again after this: a NAS away for an hour fails a long row of them. */
export const BACKFILL_RETRY_MS = 24 * 3600_000;
/** Preview sprites exist only for files longer than this (spec.md, trickplay). */
export const TRICKPLAY_MIN_MS = 5 * 60_000;

/** The tier of the `media_file` row in a query that left-joins its `item`. */
function tierOf(nowMs: number, opts: { watching?: boolean; firstEpisodes?: boolean } = {}): SQL<number> {
  const since = new Date(nowMs - RECENT_MS).toISOString();
  const watching =
    opts.watching === false
      ? sql`false`
      : sql`exists (select 1 from ${playState} p where p.item_id = ${item.id} and p.position_ms > 0 and not p.watched)
          or exists (select 1 from ${playState} p join ${item} prev on prev.id = p.item_id
            where prev.season_id = ${item.seasonId} and prev.number = ${item.number} - 1
              and (p.watched or p.position_ms > 0))`;
  const first = opts.firstEpisodes === false ? sql`false` : sql`${item.kind} = 'episode' and ${item.number} <= 2`;
  return sql<number>`case
    when ${watching} then ${TIER.watching}
    when ${mediaFile.mtime} > ${since}::timestamptz then ${TIER.recent}
    when ${first} then ${TIER.firstEpisodes}
    else ${TIER.rest} end`;
}

/**
 * The tier of each file. `watching: false` leaves out Continue watching, for a module that starts before video.state
 * (video.markers): its table may not exist there.
 */
export async function analysisPriority(
  db: Db,
  fileIds: string[],
  nowMs: number,
  opts: { watching?: boolean } = {},
): Promise<Map<string, number>> {
  if (!fileIds.length) return new Map();
  const rows = await db.db
    .select({ id: mediaFile.id, tier: tierOf(nowMs, opts) })
    .from(mediaFile)
    .leftJoin(item, sql`${item.id} = ${mediaFile.itemId}`)
    .where(inArray(mediaFile.id, fileIds));
  return new Map(rows.map((r) => [r.id, Number(r.tier)]));
}

/**
 * Files that get preview sprites: present, probed without error, longer than 5 minutes, with a video stream.
 * `hasVideo` replaces the per-file stream lookup when the query already joined one (health counts every file).
 */
export const wantsSprites = (hasVideo?: SQL) =>
  and(
    isNull(mediaFile.missingSince),
    isNull(mediaFile.trashedAt),
    isNotNull(mediaFile.probedAt),
    isNull(mediaFile.probeError),
    sql`${mediaFile.durationMs} > ${TRICKPLAY_MIN_MS}`,
    hasVideo ??
      sql`exists (select 1 from ${mediaStream} where ${mediaStream.fileId} = ${mediaFile.id} and ${mediaStream.kind} = 'video')`,
  );

/**
 * The next `limit` files the sprite backfill queues, with their job priority: files that want sprites and have no
 * sprite job yet (a failed one counts for `BACKFILL_RETRY_MS`, so a broken file is tried once a day), in progress
 * and next up first, then recently added, then the rest; newest on disk first within a tier. The first-episodes tier
 * is for fingerprints and counts as the rest here.
 */
export async function backfillOrder(db: Db, nowMs: number, limit: number) {
  const tier = tierOf(nowMs, { firstEpisodes: false });
  const rows = await db.db
    .select({ id: mediaFile.id, tier })
    .from(mediaFile)
    .leftJoin(item, sql`${item.id} = ${mediaFile.itemId}`)
    .where(
      and(
        wantsSprites(),
        sql`not exists (select 1 from ${playbackExtract} x join ${job} j on j.id = x.job_id
          where x.file_id = ${mediaFile.id} and x.kind = 'trickplay'
            and (j.state <> 'failed' or j.finished_at > ${new Date(nowMs - BACKFILL_RETRY_MS).toISOString()}::timestamptz))`,
      ),
    )
    .orderBy(tier, sql`${mediaFile.mtime} desc`, mediaFile.id)
    .limit(limit);
  return rows.map((r) => ({ id: r.id, priority: BACKGROUND + Number(r.tier) }));
}
