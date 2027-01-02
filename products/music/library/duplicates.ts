// Duplicates (spec.md "Duplicates"): the files that share one place of one album (disc, track number, title). The same
// recording twice can go down to one without leaving a hole, and the rule here says which one stays; a file that
// differs (length, explicit, live in its name, another library, two editions of the album) is shown beside it, never
// chosen by itself.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { scanErrors } from "@catodi/files";
import type { Db } from "@catodi/kernel/db";
import { sql } from "drizzle-orm";
import { norm } from "../scan/names.ts";

export type Copy = {
  fileId: string;
  trackId: string;
  libraryId: string;
  /** The library folder that holds it, and the path below it. */
  root: string;
  path: string;
  size: number;
  mtime: number;
  albumId: string;
  album: string;
  title: string;
  disc: number;
  number: number | null;
  durationMs: number;
  explicit: boolean;
  codec: string;
  lossless: boolean;
  bitDepth: number | null;
  sampleRate: number;
  bitrateKbps: number | null;
  channels: number;
  audioSig: string | null;
  /** How many of title, artist and album the tags lack. */
  untagged: number;
  mbid: boolean;
  picture: boolean;
  gain: boolean;
  /** How many songs of this album its folder holds, and whether it holds no other album's. */
  beside: number;
  ownFolder: boolean;
};
/** Why two files at one place are not simply the same twice. */
export type Differs = "length" | "explicit" | "version" | "library" | "edition";
/** Why the first one stays: it sounds better, is tagged better, lies in the album's folder, or was there first. */
export type Why = "sound" | "tags" | "folder" | "older";
/** `copies`: the one that stays first. `differs` empty: the same recording, all but the first can go. */
export type Group = { id: string; albumId: string; copies: Copy[]; differs: Differs[]; why: Why | null };

/** Players and encoders pad and cut a song's ends by less than this. */
const SAME_MS = 2000;
const VERSION =
  /^(?:live|vivo|directo|unplugged|remix|remixed|rmx|mix|edit|extended|dub|acoustic|akustik|acustico|acustica|acoustique|instrumental|strumentale|karaoke|acapella|cappella|demo|remaster|remastered|mono|alternate|rehearsal|bootleg|clean|explicit|censored|uncensored)$/;
const versions = (s: string) =>
  norm(s)
    .split(" ")
    .filter((w) => VERSION.test(w));
/** The words in a file's path that name a version its title and album do not ("01 - Song (Live).flac"). */
function unsaid(c: Copy): string {
  const said = new Set(versions(`${c.title} ${c.album}`));
  return [...new Set(versions(c.path))]
    .filter((w) => !said.has(w))
    .sort()
    .join(" ");
}

export function differs(a: Copy, b: Copy): Differs | null {
  if (!a.audioSig || a.audioSig !== b.audioSig) {
    if (a.explicit !== b.explicit) return "explicit";
    if (Math.abs(a.durationMs - b.durationMs) > SAME_MS) return "length";
    if (a.channels !== b.channels || unsaid(a) !== unsaid(b)) return "version";
  }
  // Somebody may see only one of the two libraries.
  return a.libraryId === b.libraryId ? null : "library";
}

/** The first rule that tells two copies apart decides; the higher value stays. */
const RULES: [Why, (c: Copy) => number][] = [
  ["sound", (c) => Number(c.lossless)],
  ["sound", (c) => (c.lossless ? c.bitDepth : c.bitrateKbps) ?? 0],
  ["sound", (c) => (c.lossless ? c.sampleRate : 0)],
  ["tags", (c) => -c.untagged],
  ["tags", (c) => Number(c.mbid)],
  ["tags", (c) => Number(c.picture)],
  ["tags", (c) => Number(c.gain)],
  ["folder", (c) => Number(c.ownFolder)],
  ["folder", (c) => c.beside],
  ["older", (c) => -c.mtime],
];
/** `order` below 0: `a` stays. `why` is null for two files that only their paths tell apart. */
export function better(a: Copy, b: Copy): { order: number; why: Why | null } {
  for (const [why, of] of RULES) if (of(a) !== of(b)) return { order: of(b) - of(a), why };
  return { order: a.path < b.path ? -1 : 1, why: null };
}

const titleOf = (c: Copy) => c.title.trim().toLowerCase();

/** The files at each place: one disc and track number with the same title, or with the same audio under two titles. */
function places(rows: Copy[]): Copy[][] {
  // Without a track number only the title and the audio together say that it is the same place.
  const key = (c: Copy) =>
    [c.albumId, c.disc, ...(c.number === null ? ["-", titleOf(c), c.audioSig ?? c.fileId] : [c.number])].join("|");
  return [...Map.groupBy(rows, key).values()].flatMap((at) => {
    let out: Copy[][] = [];
    for (const c of at) {
      const mine = (p: Copy[]) =>
        p.some((o) => titleOf(o) === titleOf(c) || (!!c.audioSig && o.audioSig === c.audioSig));
      out = [...out.filter((p) => !mine(p)), [...out.filter(mine).flat(), c]];
    }
    return out;
  });
}

const folder = (c: Copy) => `${c.albumId}|${c.root}/${c.path.slice(0, c.path.lastIndexOf("/"))}`;
/**
 * Two album folders that Catodi shows as one album, with songs only one of them has: cleaning would leave one edition
 * with holes. Those groups are for a person; a folder that is in the other one whole can go.
 */
function editions(groups: Copy[][]): Set<Copy[]> {
  const out = (g: Copy[]) =>
    g.slice(1).filter((c) => c.ownFolder && g[0]?.ownFolder && folder(c) !== folder(g[0] as Copy));
  const going = Map.groupBy(groups.flatMap(out), folder);
  return new Set(groups.filter((g) => out(g).some((c) => (going.get(folder(c))?.length ?? 0) < c.beside)));
}

/** `kept`: two files somebody said should both stay (core.files' `duplicate_decision`). */
export function group(rows: Copy[], kept: (a: string, b: string) => boolean = () => false): Group[] {
  const out: Group[] = [];
  const same: Copy[][] = [];
  const add = (copies: Copy[], unlike: Differs[]) => {
    const [first, second] = copies;
    if (!first || !second) return;
    const ids = copies.map((c) => c.fileId).sort();
    out.push({
      id: createHash("sha256")
        .update(`duplicate\n${unlike.length ? "unlike\n" : ""}${ids.join("\n")}`)
        .digest("hex")
        .slice(0, 32),
      albumId: first.albumId,
      copies,
      differs: unlike,
      why: better(first, second).why,
    });
  };
  for (const at of places(rows)) {
    const recordings: Copy[][] = [];
    for (const c of at.sort((a, b) => better(a, b).order)) {
      const same = recordings.find(([head]) => head && !differs(head, c));
      if (same) same.push(c);
      else recordings.push([c]);
    }
    for (const [head, ...rest] of recordings)
      if (head) same.push([head, ...rest.filter((c) => !kept(head.fileId, c.fileId))]);
    const heads = recordings.flatMap(([head]) => head ?? []);
    const open = heads.filter((h) => heads.some((o) => o !== h && !kept(o.fileId, h.fileId)));
    add(open, [...new Set(open.slice(1).flatMap((h) => differs(open[0] as Copy, h) ?? []))]);
  }
  const apart = editions(same);
  for (const g of same) add(g, apart.has(g) ? ["edition"] : []);
  // What can be cleaned comes first, then what a person has to look at; each by path.
  const rank = (g: Group) => `${g.differs.length ? 1 : 0}${g.copies[0]?.path}`;
  return out.sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
}

/** Every group of the library's present files. Only places with two files leave the database. */
export async function duplicates(db: Db): Promise<Group[]> {
  // `j` is fenced so the track-file join is a hash join: the library-folder join under it is misestimated.
  const rows = [
    ...(await db.db.execute(sql`with j as materialized (
        select t.*, f.library_id, f.path, f.size, f.mtime from track t join media_file f on f.id = t.file_id
        where f.missing_since is null and f.trashed_at is null
      ),
      many as (
        select album_id, disc_number, coalesce(track_number, -1) as n from j group by 1, 2, 3 having count(*) > 1
      ),
      folder as (
        select regexp_replace(path, '/[^/]*$', '') as dir, album_id, count(*)::int as songs,
          count(*) over (partition by regexp_replace(path, '/[^/]*$', '')) = 1 as own from j group by 1, 2
      )
      select distinct on (j.id) j.file_id as "fileId", j.id as "trackId", j.library_id as "libraryId", lp.path as root,
        substr(j.path, length(lp.path) + 2) as path, j.size::float8 as size,
        (extract(epoch from j.mtime) * 1000)::float8 as mtime, j.album_id as "albumId", a.title as album, j.title,
        j.disc_number as disc, j.track_number as number, j.duration_ms as "durationMs", j.explicit, j.codec, j.lossless,
        j.bit_depth as "bitDepth", j.sample_rate as "sampleRate", j.bitrate_kbps as "bitrateKbps", j.channels,
        j.audio_sig as "audioSig", cardinality(j.untagged) as untagged, j.mbid is not null as mbid,
        j.has_picture as picture, j.rg_track_gain is not null as gain, d.songs as beside, d.own as "ownFolder"
      from j join many m on m.album_id = j.album_id and m.disc_number = j.disc_number
        and m.n = coalesce(j.track_number, -1)
      join album a on a.id = j.album_id
      join folder d on d.album_id = j.album_id and d.dir = regexp_replace(j.path, '/[^/]*$', '')
      join library_path lp on lp.library_id = j.library_id and starts_with(j.path, lp.path || '/')
      order by j.id, length(lp.path) desc`)),
  ] as Copy[];
  if (!rows.length) return [];
  const both = new Set(
    ([...(await db.db.execute(sql`select a, b from duplicate_decision`))] as { a: string; b: string }[]).map(
      (r) => `${r.a} ${r.b}`,
    ),
  );
  return group(rows, (a, b) => both.has(a < b ? `${a} ${b}` : `${b} ${a}`));
}

/** Why no file of this library folder can go to the trash now, as an error code; null: it can. */
export async function blocked(root: string): Promise<string | null> {
  const ok = await access(root, constants.W_OK).then(
    () => true,
    () => false,
  );
  if (ok) return null;
  return (await stat(root).catch(() => null)) ? scanErrors.readOnly.code : scanErrors.unavailable.code;
}
