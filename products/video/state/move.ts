// What people watched, chose and listed follows a title that merges into another (match spec "Identify and fix").
// Only the schemas are imported here: the catalogue calls this, and video.state and video.lists need the catalogue.
import type { Tx } from "@catodi/kernel/events";
import { and, eq, inArray, isNull, notExists, sql } from "drizzle-orm";
import { alias as as } from "drizzle-orm/pg-core";
import { listEntry } from "../lists/schema.ts";
import { playbackSession } from "../playback/schema.ts";
import { playEvent, playState, trackMemory, versionPick } from "./schema.ts";

/** An entry takes the new ref; a list that already has it (or `also`, another form of it) just loses the old one. */
async function moveEntries(tx: Tx, from: string, to: string, also: string[] = []) {
  const other = as(listEntry, "other");
  await tx
    .update(listEntry)
    .set({ ref: to })
    .where(
      and(
        eq(listEntry.ref, from),
        notExists(
          tx
            .select()
            .from(other)
            .where(and(eq(other.listId, listEntry.listId), inArray(other.ref, [to, ...also]))),
        ),
      ),
    );
  await tx.delete(listEntry).where(eq(listEntry.ref, from));
}

/** Every profile's watch state, history, open sessions and list entries of one item. Both watched: the newer place, all the credit. */
export async function moveItemState(tx: Tx, from: string, to: string) {
  if (from === to) return;
  const newer = (c: string) =>
    sql.raw(`case when excluded.updated_at > play_state.updated_at then excluded.${c} else play_state.${c} end`);
  const rows = await tx.delete(playState).where(eq(playState.itemId, from)).returning();
  if (rows.length)
    await tx
      .insert(playState)
      .values(rows.map((r) => ({ ...r, itemId: to })))
      .onConflictDoUpdate({
        target: [playState.profileId, playState.itemId],
        set: {
          positionMs: newer("position_ms"),
          durationMs: newer("duration_ms"),
          lastFileId: newer("last_file_id"),
          lastEdition: newer("last_edition"),
          audioLang: newer("audio_lang"),
          subtitle: newer("subtitle"),
          hidden: newer("hidden"),
          watched: sql`${playState.watched} or excluded.watched`,
          playCount: sql`greatest(${playState.playCount}, excluded.play_count)`,
          finishedAt: sql`greatest(${playState.finishedAt}, excluded.finished_at)`,
          updatedAt: sql`greatest(${playState.updatedAt}, excluded.updated_at)`,
        },
      });
  await tx.update(playEvent).set({ itemId: to }).where(eq(playEvent.itemId, from));
  // A film playing right now goes on saving its place, on the item that stays.
  await tx
    .update(playbackSession)
    .set({ itemId: to })
    .where(and(eq(playbackSession.itemId, from), isNull(playbackSession.endedAt)));
  await moveEntries(tx, from, to);
}

/** Every profile's track and version choice (the surviving title's own stays) and list entries of one title. */
export async function moveTitleState(tx: Tx, from: string, to: string, subject: string) {
  for (const table of [trackMemory, versionPick]) {
    const rows = await tx.delete(table).where(eq(table.titleId, from)).returning();
    if (rows.length)
      await tx
        .insert(table)
        .values(rows.map((r) => ({ ...r, titleId: to })) as (typeof table.$inferInsert)[])
        .onConflictDoNothing();
  }
  await moveEntries(tx, from, to, [subject]);
}

/** Which of these items anyone has a watch state, history, an open session or a list entry of. */
export async function withState(tx: Tx, itemIds: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const open = await tx
    .select({ id: playbackSession.itemId })
    .from(playbackSession)
    .where(isNull(playbackSession.endedAt));
  const all = new Set(itemIds);
  for (const s of open) if (all.has(s.id)) found.add(s.id);
  for (let i = 0; i < itemIds.length; i += 500) {
    const ids = itemIds.slice(i, i + 500);
    for (const r of [
      ...(await tx.select({ id: playState.itemId }).from(playState).where(inArray(playState.itemId, ids))),
      ...(await tx.select({ id: playEvent.itemId }).from(playEvent).where(inArray(playEvent.itemId, ids))),
      ...(await tx.select({ id: listEntry.ref }).from(listEntry).where(inArray(listEntry.ref, ids))),
    ])
      found.add(r.id);
  }
  return found;
}
