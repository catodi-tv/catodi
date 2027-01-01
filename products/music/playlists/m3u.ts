// Imported playlists (spec.md "Imported"): every `.m3u` / `.m3u8` file in a music library is a read-only playlist of
// the tracks its entries name, in the file's order. The import walks the library's folders after a place run, matches
// entries to tracks by path, and keeps one playlist per file: changed with the file, gone with it.
import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { libraryPath, mediaFile, walk } from "@catodi/files";
import { newId } from "@catodi/ids";
import type { Logger } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { musicKey, track } from "../scan/schema.ts";
import { MAX_ITEMS } from "./playlists.ts";
import { musicPlaylist, musicPlaylistItem } from "./schema.ts";

const LISTS = new Set(["m3u", "m3u8"]);

/** UTF-8 when the bytes are valid UTF-8 (a BOM dropped), else Latin-1 (Windows-1252, as old `.m3u` files are). */
export function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export type ParsedList = { name: string; entries: { raw: string; path: string | null }[] };

/**
 * A playlist file's name (`#PLAYLIST:`, else the file name) and entries in order: each as written and as an absolute
 * path, resolved against the file's folder (`file://` URLs too); null for a stream (`http:` and other schemes).
 */
export function parseM3u(text: string, file: string): ParsedList {
  let name = basename(file, extname(file));
  const entries: ParsedList["entries"] = [];
  for (const line of text.split(/\r?\n/)) {
    const raw = line.trim();
    if (!raw) continue;
    if (raw.startsWith("#")) {
      if (/^#PLAYLIST:/i.test(raw)) name = raw.slice(10).trim() || name;
      continue;
    }
    let path: string | null = null;
    if (/^file:/i.test(raw)) {
      try {
        path = fileURLToPath(raw);
      } catch {}
    } else if (!/^[a-z][a-z0-9+.-]+:/i.test(raw)) path = resolve(dirname(file), raw.replaceAll("\\", "/"));
    entries.push({ raw, path });
  }
  return { name, entries };
}

const inside = (p: string, root: string) => p.startsWith(root + sep);

/** The `music_key` of a file that went to the trash as a duplicate: it names the track that stayed (music.cleanup). */
export const fileKey = (path: string) => `file:${path}`;

export function createImporter(deps: { db: Db; log?: Logger; now?: () => number }) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;

  /** Imports every playlist file of one library; returns how many it holds and how many entries matched nothing. */
  async function run(libraryId: string): Promise<{ playlists: number; skipped: number }> {
    const roots = (
      await d.select({ path: libraryPath.path }).from(libraryPath).where(eq(libraryPath.libraryId, libraryId))
    ).map((r) => r.path);
    const files: string[] = [];
    const down: string[] = [];
    for (const root of roots) {
      // An empty or missing folder is an unmounted disk: its playlists stay until it is back.
      if (!(await readdir(root).catch(() => [])).length) down.push(root);
      else
        files.push(
          ...(await walk(root, await realpath(root), { videos: [], subs: [] }, LISTS)).videos.map((v) => v.path),
        );
    }
    const rows = await d
      .select({ id: musicPlaylist.id, sourcePath: musicPlaylist.sourcePath, libraryId: musicPlaylist.libraryId })
      .from(musicPlaylist)
      .where(isNotNull(musicPlaylist.sourcePath));
    const byPath = new Map(rows.map((r) => [r.sourcePath as string, r]));
    let skippedTotal = 0;
    for (const file of files) {
      let list: ParsedList;
      try {
        list = parseM3u(decode(await readFile(file)), file);
      } catch (err) {
        deps.log?.("warn", "music playlist file not readable", { file, err: err instanceof Error ? err.message : err });
        continue;
      }
      const entries = list.entries.slice(0, MAX_ITEMS);
      const paths = [
        ...new Set(entries.flatMap((e) => (e.path && roots.some((r) => inside(e.path as string, r)) ? [e.path] : []))),
      ];
      const present = and(
        eq(mediaFile.libraryId, libraryId),
        isNull(mediaFile.missingSince),
        isNull(mediaFile.trashedAt),
      );
      const ids = new Map(
        paths.length
          ? (
              await d
                .select({ path: mediaFile.path, id: track.id })
                .from(track)
                .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
                .where(and(present, inArray(mediaFile.path, paths)))
            ).map((r) => [r.path, r.id])
          : [],
      );
      const lost = paths.filter((p) => !ids.has(p));
      if (lost.length)
        for (const r of await d
          .select({ key: musicKey.key, id: track.id })
          .from(musicKey)
          .innerJoin(track, eq(track.id, musicKey.id))
          .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
          .where(and(present, eq(musicKey.kind, "track"), inArray(musicKey.key, lost.map(fileKey)))))
          ids.set(r.key.slice(fileKey("").length), r.id);
      const trackIds: string[] = [];
      const skipped: string[] = [];
      for (const e of entries) {
        const id = e.path ? ids.get(e.path) : undefined;
        if (id) trackIds.push(id);
        else skipped.push(e.raw);
      }
      skippedTotal += skipped.length;
      await save(libraryId, file, byPath.get(file)?.id, list.name.slice(0, 120), trackIds, skipped);
    }
    const found = new Set(files);
    const gone = rows.filter(
      (r) =>
        r.libraryId === libraryId &&
        !found.has(r.sourcePath as string) &&
        !down.some((root) => inside(r.sourcePath as string, root)),
    );
    if (gone.length)
      await d.delete(musicPlaylist).where(
        inArray(
          musicPlaylist.id,
          gone.map((r) => r.id),
        ),
      );
    return { playlists: files.length, skipped: skippedTotal };
  }

  /** Writes one imported playlist when something about it changed; its ID stays with its file. */
  async function save(
    libraryId: string,
    file: string,
    id: string | undefined,
    name: string,
    trackIds: string[],
    skipped: string[],
  ) {
    const at = new Date(now());
    await d.transaction(async (tx) => {
      const plId = id ?? newId("ls", at.getTime());
      if (id) {
        const [row] = await tx.select().from(musicPlaylist).where(eq(musicPlaylist.id, id)).for("update");
        const had = await tx
          .select({ trackId: musicPlaylistItem.trackId })
          .from(musicPlaylistItem)
          .where(eq(musicPlaylistItem.playlistId, id))
          .orderBy(musicPlaylistItem.position);
        const same = (a: readonly string[], b: readonly string[]) =>
          a.length === b.length && a.every((x, i) => x === b[i]);
        if (
          row &&
          row.name === name &&
          row.libraryId === libraryId &&
          same(row.skipped, skipped) &&
          same(
            had.map((h) => h.trackId),
            trackIds,
          )
        )
          return;
        await tx.update(musicPlaylist).set({ name, libraryId, skipped, updatedAt: at }).where(eq(musicPlaylist.id, id));
        await tx.delete(musicPlaylistItem).where(eq(musicPlaylistItem.playlistId, id));
      } else
        await tx.insert(musicPlaylist).values({
          id: plId,
          ownerId: null,
          name,
          description: null,
          kind: "imported",
          rules: null,
          libraryId,
          sourcePath: file,
          skipped,
          createdAt: at,
          updatedAt: at,
        });
      if (trackIds.length)
        await tx.insert(musicPlaylistItem).values(
          trackIds.map((trackId, position) => ({
            id: `${plId}-${position}`,
            playlistId: plId,
            trackId,
            position,
            addedBy: null,
            addedAt: at,
          })),
        );
    });
  }

  return { run };
}
