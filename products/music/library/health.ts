// Library health (spec.md "Health"): untagged files, albums without a cover, duplicate files (duplicates.ts) and
// imported playlist entries that match no track, as a query over the scan's tables (and music.playlists' `skipped`)
// (the scan already read every tag). It only reads; music.cleanup moves duplicates to the trash.
import { createHash } from "node:crypto";
import type { Db } from "@catodi/kernel/db";
import { sql } from "drizzle-orm";
import { blocked, type Copy, duplicates, type Group } from "./duplicates.ts";

export type HealthKind = "untagged" | "missing-art" | "duplicate" | "playlist-entry";
type Audio = Pick<Copy, "codec" | "lossless" | "bitDepth" | "sampleRate" | "bitrateKbps" | "durationMs">;
export type HealthFile = { fileId: string; trackId: string; path: string; size: number; audio?: Audio };
export type HealthIssue = {
  id: string;
  kind: HealthKind;
  albumId: string | null;
  detail: string[];
  files: HealthFile[];
  /** duplicate: the file that stays unless a person picks another; null: they differ, so a person picks. */
  stays: string | null;
  /** duplicate: why none of them can go to the trash now. */
  code: string | null;
};

type Row = {
  trackId: string;
  fileId: string;
  albumId: string;
  title: string;
  untagged: string[];
  hasCover: boolean;
  path: string;
  size: number;
};

const keyOf = (kind: string, files: HealthFile[]) =>
  createHash("sha256")
    .update(`${kind}\n${files.map((f) => f.fileId).join("\n")}`)
    .digest("hex")
    .slice(0, 32);

const plain = { stays: null, code: null };
const ofGroup = (g: Group, code: string | null): HealthIssue => ({
  id: g.id,
  kind: "duplicate",
  albumId: g.albumId,
  detail: g.differs.length ? g.differs : g.why ? [g.why] : [],
  files: g.copies.map(
    ({ fileId, trackId, path, size, codec, lossless, bitDepth, sampleRate, bitrateKbps, durationMs }) => ({
      fileId,
      trackId,
      path,
      size,
      audio: { codec, lossless, bitDepth, sampleRate, bitrateKbps, durationMs },
    }),
  ),
  stays: g.differs.length ? null : (g.copies[0]?.fileId ?? null),
  code,
});

export function createHealth(db: Db) {
  async function dups(): Promise<HealthIssue[]> {
    const groups = await duplicates(db);
    const roots = new Set(groups.flatMap((g) => g.copies.map((c) => c.root)));
    const codes = new Map(await Promise.all([...roots].map(async (r) => [r, await blocked(r)] as const)));
    return groups.map((g) =>
      ofGroup(
        g,
        g.copies.slice(1).reduce<string | null>((x, c) => x ?? codes.get(c.root) ?? null, null),
      ),
    );
  }

  async function issues(): Promise<HealthIssue[]> {
    // Present files only; the path relative to the longest library folder holding it.
    const rows = [
      // `j` is fenced so the track-file join is a hash join: the library-folder join under it is misestimated.
      ...(await db.db.execute(sql`with j as materialized (
          select t.id, f.id as file_id, t.album_id, t.title, t.untagged, f.library_id, f.path, f.size
          from track t join media_file f on f.id = t.file_id where f.missing_since is null and f.trashed_at is null
        )
        select distinct on (j.id) j.id as "trackId", j.file_id as "fileId", j.album_id as "albumId",
        j.title, j.untagged, a.cover_path is not null as "hasCover", substr(j.path, length(lp.path) + 2) as path, j.size::int as size
        from j join album a on a.id = j.album_id
        join library_path lp on lp.library_id = j.library_id and starts_with(j.path, lp.path || '/')
        order by j.id, length(lp.path) desc`)),
    ] as Row[];
    rows.sort((a, b) => (a.path < b.path ? -1 : 1));
    const file = (r: Row): HealthFile => ({ fileId: r.fileId, trackId: r.trackId, path: r.path, size: r.size });
    const out: HealthIssue[] = [];
    for (const r of rows)
      if (r.untagged.length) {
        const files = [file(r)];
        const id = keyOf("untagged", files);
        out.push({ id, kind: "untagged", albumId: r.albumId, detail: r.untagged, files, ...plain });
      }
    const byAlbum = new Map<string, Row[]>();
    for (const r of rows) if (!r.hasCover) byAlbum.set(r.albumId, [...(byAlbum.get(r.albumId) ?? []), r]);
    for (const [albumId, list] of byAlbum) {
      const files = list.map(file);
      out.push({ id: keyOf("missing-art", files), kind: "missing-art", albumId, detail: [], files, ...plain });
    }
    // An imported playlist's entries that match no track: one issue per playlist file.
    const lists = [
      ...(await db.db.execute(sql`select distinct on (p.id) p.id, substr(p.source_path, length(lp.path) + 2) as path,
          p.skipped from music_playlist p
        join library_path lp on lp.library_id = p.library_id and starts_with(p.source_path, lp.path || '/')
        where cardinality(p.skipped) > 0 order by p.id, length(lp.path) desc`)),
    ] as { id: string; path: string; skipped: string[] }[];
    const skips = lists
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map(
        (l): HealthIssue => ({
          id: createHash("sha256").update(`playlist-entry\n${l.id}`).digest("hex").slice(0, 32),
          kind: "playlist-entry",
          albumId: null,
          detail: [l.path, ...l.skipped],
          files: [],
          ...plain,
        }),
      );
    return [...out, ...(await dups()), ...skips];
  }

  return {
    issues,
    /** The same numbers as `issues()` gives, counted in Postgres: reading every track into the server took 0.3–0.8 s. */
    async counts(): Promise<Record<HealthKind, number>> {
      // `j` is fenced so the track-file join is a hash join: the library-folder test under it is misestimated.
      const [r] = (await db.db.execute(sql`with j as materialized (
          select t.album_id, t.untagged, f.library_id, f.path
          from track t join media_file f on f.id = t.file_id where f.missing_since is null and f.trashed_at is null
        ),
        t as (select * from j where exists (select 1 from library_path lp
          where lp.library_id = j.library_id and starts_with(j.path, lp.path || '/')))
        select (select count(*)::int from t where cardinality(untagged) > 0) as untagged,
          (select count(distinct t.album_id)::int from t join album a on a.id = t.album_id where a.cover_path is null)
            as "missing-art",
          (select coalesce(sum(cardinality(skipped)), 0)::int from music_playlist) as "playlist-entry"`)) as unknown as Omit<
        Record<HealthKind, number>,
        "duplicate"
      >[];
      const { length: duplicate } = await duplicates(db);
      return { ...(r ?? { untagged: 0, "missing-art": 0, "playlist-entry": 0 }), duplicate };
    },
    async page(q: { kind?: HealthKind; cursor?: string; limit: number }) {
      const all = q.kind === "duplicate" ? await dups() : (await issues()).filter((i) => !q.kind || i.kind === q.kind);
      const at = Math.max(0, Number(q.cursor ?? 0) || 0);
      return {
        items: all.slice(at, at + q.limit),
        nextCursor: at + q.limit < all.length ? String(at + q.limit) : null,
      };
    },
  };
}
