// Library health (spec.md "Health"): untagged files, albums without a cover, duplicate files and imported playlist
// entries that match no track, as a query over the scan's tables (and music.playlists' `skipped`) (the scan already read every tag). No trash here: the media stays read-only (D20); core.files'
// inert trash and duplicate pairs are its own.
import { createHash } from "node:crypto";
import type { Db } from "@catodi/kernel/db";
import { sql } from "drizzle-orm";

export type HealthKind = "untagged" | "missing-art" | "duplicate" | "playlist-entry";
export type HealthFile = { fileId: string; trackId: string; path: string; size: number };
export type HealthIssue = {
  id: string;
  kind: HealthKind;
  albumId: string | null;
  detail: string[];
  files: HealthFile[];
};

type Row = {
  trackId: string;
  fileId: string;
  albumId: string;
  title: string;
  discNumber: number;
  trackNumber: number | null;
  audioSig: string | null;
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

/** A title without the ASCII whitespace around it: the same rule as `btrim(title, E' \t\n\r\f\x0b')` in counts(). */
const bare = (title: string) => title.replace(/^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$/g, "");

export function createHealth(db: Db) {
  async function issues(): Promise<HealthIssue[]> {
    // Present files only; the path relative to the longest library folder holding it.
    const rows = [
      // `j` is fenced so the track-file join is a hash join: the library-folder join under it is misestimated.
      ...(await db.db.execute(sql`with j as materialized (
          select t.id, f.id as file_id, t.album_id, t.title, t.disc_number, t.track_number, t.audio_sig, t.untagged,
            f.library_id, f.path, f.size
          from track t join media_file f on f.id = t.file_id where f.missing_since is null and f.trashed_at is null
        )
        select distinct on (j.id) j.id as "trackId", j.file_id as "fileId", j.album_id as "albumId",
        j.title, j.disc_number as "discNumber", j.track_number as "trackNumber", j.audio_sig as "audioSig", j.untagged,
        a.cover_path is not null as "hasCover", substr(j.path, length(lp.path) + 2) as path, j.size::int as size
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
        out.push({ id: keyOf("untagged", files), kind: "untagged", albumId: r.albumId, detail: r.untagged, files });
      }
    const byAlbum = new Map<string, Row[]>();
    for (const r of rows) if (!r.hasCover) byAlbum.set(r.albumId, [...(byAlbum.get(r.albumId) ?? []), r]);
    for (const [albumId, list] of byAlbum) {
      const files = list.map(file);
      out.push({ id: keyOf("missing-art", files), kind: "missing-art", albumId, detail: [], files });
    }
    // Duplicates: the same audio (FLAC's MD5), or two files at the same place of one album with the same title.
    const groups = new Map<string, { reason: string; rows: Row[] }>();
    const add = (key: string, reason: string, r: Row) => {
      const g = groups.get(key) ?? { reason, rows: [] };
      g.rows.push(r);
      groups.set(key, g);
    };
    for (const r of rows) {
      if (r.audioSig) add(`sig:${r.audioSig}`, "same-audio", r);
      if (r.trackNumber != null)
        add(
          `pos:${r.albumId}|${r.discNumber}|${r.trackNumber}|${bare(r.title).toLowerCase()}`,
          "same-album-position",
          r,
        );
    }
    const dups = new Map<string, HealthIssue>();
    for (const g of groups.values()) {
      if (g.rows.length < 2) continue;
      const files = g.rows.map(file);
      const id = keyOf("duplicate", files);
      const seen = dups.get(id);
      if (seen) seen.detail.push(g.reason);
      else {
        const albums = new Set(g.rows.map((r) => r.albumId));
        dups.set(id, {
          id,
          kind: "duplicate",
          albumId: albums.size === 1 ? (g.rows[0] as Row).albumId : null,
          detail: [g.reason],
          files,
        });
      }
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
        }),
      );
    return [...out, ...dups.values(), ...skips];
  }

  return {
    issues,
    /** The same numbers as `issues()` gives, counted in Postgres: reading every track into the server took 0.3–0.8 s. */
    async counts(): Promise<Record<HealthKind, number>> {
      // `j` is fenced so the track-file join is a hash join: the library-folder test under it is misestimated.
      const [r] = (await db.db.execute(sql`with j as materialized (
          select t.file_id, t.album_id, t.disc_number, t.track_number, t.title, t.audio_sig, t.untagged, f.library_id,
            f.path
          from track t join media_file f on f.id = t.file_id where f.missing_since is null and f.trashed_at is null
        ),
        t as (select * from j where exists (select 1 from library_path lp
          where lp.library_id = j.library_id and starts_with(j.path, lp.path || '/'))),
        dup as (
          select array_agg(file_id order by file_id collate "C") from t where audio_sig is not null
            group by audio_sig collate "C" having count(*) > 1
          union
          select array_agg(file_id order by file_id collate "C") from t where track_number is not null
            group by album_id, disc_number, track_number, lower(btrim(title, E' \t\n\r\f\x0b')) collate "C"
            having count(*) > 1
        )
        select (select count(*)::int from t where cardinality(untagged) > 0) as untagged,
          (select count(distinct t.album_id)::int from t join album a on a.id = t.album_id where a.cover_path is null)
            as "missing-art",
          (select count(*)::int from dup) as duplicate,
          (select coalesce(sum(cardinality(skipped)), 0)::int from music_playlist) as "playlist-entry"`)) as unknown as Record<
        HealthKind,
        number
      >[];
      return r ?? { untagged: 0, "missing-art": 0, duplicate: 0, "playlist-entry": 0 };
    },
    async page(q: { kind?: HealthKind; cursor?: string; limit: number }) {
      const all = (await issues()).filter((i) => !q.kind || i.kind === q.kind);
      const at = Math.max(0, Number(q.cursor ?? 0) || 0);
      return {
        items: all.slice(at, at + q.limit),
        nextCursor: at + q.limit < all.length ? String(at + q.limit) : null,
      };
    },
  };
}
