// What the library knows a trashed duplicate by, kept for the file that stays (spec.md "What moves").
// These are music.scan's tables (`music_key`, `album.cover_path`); the writes take the placer's lock.
import { stat } from "node:fs/promises";
import { mediaFile } from "@catodi/files";
import type { Db } from "@catodi/kernel/db";
import type { Tx } from "@catodi/kernel/events";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { fileKey } from "../playlists/m3u.ts";
import { folderCover } from "../scan/read.ts";
import { album, musicKey, track } from "../scan/schema.ts";

/**
 * The keys of track `from` name track `to` from now on, its path too. Otherwise the next time the kept file is read it
 * would take the trashed track's ID, and an imported playlist would lose the entry that names the trashed path.
 */
async function keepKeys(tx: Tx, from: { track: string; path: string }, to: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('music.place'))`);
  await tx
    .update(musicKey)
    .set({ id: to })
    .where(and(eq(musicKey.kind, "track"), eq(musicKey.id, from.track)));
  await tx
    .insert(musicKey)
    .values({ kind: "track", key: fileKey(from.path), id: to })
    .onConflictDoUpdate({ target: [musicKey.kind, musicKey.key], set: { id: to } });
}

/** Everything that hangs on the trashed track goes to the one that stays; each module moves what it owns. */
export const followers =
  (owners: { replaceTrack(tx: Tx, from: string, to: string): Promise<void> }[]) =>
  async (tx: Tx, from: { track: string; path: string }, to: string) => {
    for (const o of owners) await o.replaceTrack(tx, from.track, to);
    await keepKeys(tx, from, to);
  };

/** Albums whose cover went to the trash with a file, or came back with one, get the one their folder or songs have. */
export async function refreshCovers(db: Db, albums: string[]) {
  for (const id of albums) {
    const list = await db.db
      .select({ path: mediaFile.path, picture: track.hasPicture, cover: album.coverPath })
      .from(track)
      .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
      .innerJoin(album, eq(album.id, track.albumId))
      .where(and(eq(track.albumId, id), isNull(mediaFile.trashedAt), isNull(mediaFile.missingSince)))
      .orderBy(asc(track.discNumber), sql`${track.trackNumber} nulls last`, asc(mediaFile.path));
    const [lead] = list;
    if (!lead || (lead.cover && (await stat(lead.cover).catch(() => null)))) continue;
    const coverPath = (await folderCover(lead.path)) ?? list.find((x) => x.picture)?.path ?? null;
    await db.db.update(album).set({ coverPath }).where(eq(album.id, id));
  }
}
