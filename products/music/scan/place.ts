// The placer (spec.md "Placing"): after core.files scanned a library, reads the tags of every file that is new or
// changed (path, size, mtime or the tag rules), gives every track, album, artist and genre its stable ID (spec.md
// "IDs") and writes the music tables in one transaction. core.files already kept the file identity (a rename, a move,
// a copy-then-delete keep the `mf_`, so the track keeps its ID through `file_id`); the keys and the audio fingerprint
// below carry an ID across what core.files cannot see (a retag and a move at once, a re-rip).
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { libraryPath, mediaFile } from "@catodi/files";
import type { Logger } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Tx } from "@catodi/kernel/events";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { albumLoudness } from "./loudness.ts";
import { bestType, makeRules, type Rules } from "./mapping.ts";
import { norm, sortKey } from "./names.ts";
import { type AlbumTags, artistImage, type FileStat, folderCover, type Name, type Parsed, readTrack } from "./read.ts";
import { album, albumArtist, artist, genre, musicKey, track, trackArtist, trackCredit, trackGenre } from "./schema.ts";

type Kind = "artist" | "album" | "track";
const PREFIX = { artist: "ar", album: "al", track: "tr", genre: "ge" } as const;
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
/** Files read at once; a NAS answers several header reads in parallel. */
const READERS = 8;

/**
 * A new ID: prefix + 80 bits of SHA-256 over the key, as 16 lower-case base32 characters. FROZEN (spec.md "IDs"),
 * the namespace string included. An ID the database already holds always wins over a new one.
 */
export function mintId(kind: keyof typeof PREFIX, key: string, salt = ""): string {
  const hash = createHash("sha256")
    .update(`catodi:1:${kind}:${key}${salt ? `\n${salt}` : ""}`)
    .digest();
  let bits = 0n;
  for (const b of hash.subarray(0, 10)) bits = (bits << 8n) | BigInt(b);
  let out = "";
  for (let i = 15; i >= 0; i--) out += B32[Number((bits >> BigInt(i * 5)) & 31n)];
  return `${PREFIX[kind]}_${out}`;
}

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i] as T);
      }
    }),
  );
  return out;
}

export type PlaceResult = { read: number; added: number; updated: number; errors: number; ms: number };

type Candidate = { fileId: string; path: string; size: number; mtime: Date; root: string };

export function createPlacer(deps: {
  db: Db;
  /** core.files' one writer of `media_file.item_id`. */
  setItem: (tx: Tx, fileId: string, itemId: string | null, edition: string | null) => Promise<void>;
  log: Logger;
  now?: () => number;
  rules?: Rules;
}) {
  const { db, log } = deps;
  const now = deps.now ?? Date.now;
  const rules = deps.rules ?? makeRules();

  /** Present files of the library whose track is missing or was read from another path, size, mtime or rules. */
  async function candidates(libraryId: string): Promise<Candidate[]> {
    const rows = await db.db
      .select({
        fileId: mediaFile.id,
        path: mediaFile.path,
        size: mediaFile.size,
        mtime: mediaFile.mtime,
        root: libraryPath.path,
      })
      .from(mediaFile)
      .innerJoin(libraryPath, eq(libraryPath.libraryId, mediaFile.libraryId))
      .leftJoin(track, eq(track.fileId, mediaFile.id))
      .where(
        and(
          eq(mediaFile.libraryId, libraryId),
          isNull(mediaFile.missingSince),
          isNull(mediaFile.trashedAt),
          sql`starts_with(${mediaFile.path}, ${libraryPath.path} || '/')`,
          sql`(${track.id} is null or ${track.readPath} <> ${mediaFile.path} or ${track.readSize} <> ${mediaFile.size}
            or ${track.readMtime} <> ${mediaFile.mtime} or ${track.rules} <> ${rules.stamp})`,
        ),
      )
      .orderBy(mediaFile.path);
    // Nested library folders: the longest folder holding the file is its root.
    const best = new Map<string, Candidate>();
    for (const r of rows) {
      const had = best.get(r.fileId);
      if (!had || r.root.length > had.root.length) best.set(r.fileId, r);
    }
    return [...best.values()];
  }

  async function run(libraryId: string, signal?: AbortSignal): Promise<PlaceResult> {
    const started = performance.now();
    const result: PlaceResult = { read: 0, added: 0, updated: 0, errors: 0, ms: 0 };
    const todo = await candidates(libraryId);
    const parsed = (
      await pool(todo, READERS, async (c) => {
        signal?.throwIfAborted();
        const file: FileStat = { path: c.path, root: c.root, size: c.size, mtimeMs: c.mtime.getTime() };
        try {
          return { ...(await readTrack(file, rules)), fileId: c.fileId, mtime: c.mtime };
        } catch (err) {
          result.errors++;
          log("warn", "music scan: file not readable", {
            file: c.fileId,
            err: err instanceof Error ? err.message : err,
          });
          return null;
        }
      })
    ).filter((p): p is Parsed & { fileId: string; mtime: Date } => p !== null);
    result.read = parsed.length;
    signal?.throwIfAborted();
    if (parsed.length) await db.db.transaction((tx) => write(tx, parsed, result));
    result.ms = Math.round(performance.now() - started);
    return result;
  }

  async function write(tx: Tx, parsed: (Parsed & { fileId: string; mtime: Date })[], result: PlaceResult) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('music.place'))`);
    const at = new Date(now());
    const aliases: Record<Kind, Map<string, string>> = { artist: new Map(), album: new Map(), track: new Map() };
    const hasMb = new Set<string>();
    const used = new Set<string>();
    for (const k of await tx.select().from(musicKey)) {
      aliases[k.kind].set(k.key, k.id);
      used.add(k.id);
      if (k.key.startsWith("mb")) hasMb.add(k.id);
    }
    const tracks = await tx
      .select({
        id: track.id,
        fileId: track.fileId,
        albumId: track.albumId,
        audioSig: track.audioSig,
        readPath: track.readPath,
        readSize: track.readSize,
        readMtime: track.readMtime,
        loudnessLufs: track.loudnessLufs,
        loudnessPeakDb: track.loudnessPeakDb,
        loudnessAt: track.loudnessAt,
        present: sql<boolean>`${mediaFile.missingSince} is null and ${mediaFile.trashedAt} is null`,
      })
      .from(track)
      .innerJoin(mediaFile, eq(mediaFile.id, track.fileId));
    for (const t of tracks) used.add(t.id);
    const byFile = new Map(tracks.map((t) => [t.fileId, t]));
    const byId = new Map(tracks.map((t) => [t.id, t]));
    const newKeys: { kind: Kind; key: string; id: string }[] = [];
    /** Binds a key to an ID unless the key is taken: keys never move. */
    const bind = (kind: Kind, key: string | undefined, id: string) => {
      if (!key || aliases[kind].has(key)) return;
      aliases[kind].set(key, id);
      if (key.startsWith("mb")) hasMb.add(id);
      newKeys.push({ kind, key, id });
    };
    const mint = (kind: Kind, key: string, salt: string) => {
      let id = mintId(kind, key);
      // Taken (a second copy of the same track, or a hash collision): salt with the path, then a counter.
      for (let n = 1; used.has(id); n++) id = mintId(kind, key, `${salt}#${n}`);
      used.add(id);
      return id;
    };
    /** A text key counts only when it does not contradict MusicBrainz: same name, other MusicBrainz ID = other thing. */
    const lookup = (kind: Kind, mbKeys: string[], text: string): string | undefined => {
      for (const k of mbKeys) if (aliases[kind].has(k)) return aliases[kind].get(k);
      const hit = aliases[kind].get(text);
      return hit && !(mbKeys.length > 0 && hasMb.has(hit)) ? hit : undefined;
    };

    // --- Tracks. A track whose present file is not read again is claimed; the others are free to be (re)placed.
    const readFiles = new Set(parsed.map((p) => p.fileId));
    const claimed = new Set(tracks.filter((t) => t.present && !readFiles.has(t.fileId)).map((t) => t.id));
    const idOf = new Map<Parsed, string>();
    const claim = (p: Parsed, id: string) => {
      claimed.add(id);
      idOf.set(p, id);
    };
    // Pass 1: the same file (core.files kept its `mf_` through renames and moves) and proof that it is the same
    // recording: the same audio, or a key the track is known by. Two files that swap names have neither.
    for (const p of parsed) {
      const t = byFile.get(p.fileId);
      if (!t || claimed.has(t.id)) continue;
      if (
        (p.audioSig && p.audioSig === t.audioSig) ||
        p.trackKeys.some((key) => aliases.track.get(key) === t.id) ||
        p.path !== t.readPath
      )
        claim(p, t.id);
    }
    // Pass 2: a new file takes over a track that lost its file, by key, then by audio (one to one only).
    for (const p of parsed) {
      if (idOf.has(p)) continue;
      const id = lookup(
        "track",
        p.trackKeys.filter((k) => k.startsWith("mb")),
        p.trackKeys.at(-1) as string,
      );
      if (id && !claimed.has(id)) claim(p, id);
    }
    const bySig = (rows: { audioSig: string | null }[]) => {
      const m = new Map<string, number>();
      for (const r of rows) if (r.audioSig) m.set(r.audioSig, (m.get(r.audioSig) ?? 0) + 1);
      return m;
    };
    const free = tracks.filter((t) => !claimed.has(t.id));
    const freeBySig = new Map(free.map((t) => [t.audioSig, t]));
    const freeSigs = bySig(free);
    const fileSigs = bySig(parsed.filter((p) => !idOf.has(p)));
    for (const p of parsed) {
      if (idOf.has(p) || !p.audioSig || fileSigs.get(p.audioSig) !== 1 || freeSigs.get(p.audioSig) !== 1) continue;
      const t = freeBySig.get(p.audioSig);
      if (t && !claimed.has(t.id)) claim(p, t.id);
    }
    // Pass 3: a known file with other tags is the same track, retagged. Pass 4: everything else is new.
    for (const p of parsed) {
      if (idOf.has(p)) continue;
      const t = byFile.get(p.fileId);
      if (t && !claimed.has(t.id)) claim(p, t.id);
      else claim(p, mint("track", p.trackKeys[0] as string, p.relPath));
    }
    for (const p of parsed) for (const k of p.trackKeys) bind("track", k, idOf.get(p) as string);

    // --- Albums of the files read.
    const reread = new Set(idOf.values());
    // Counted in memory: `tracks` holds every track, and an id list per query would hit Postgres's parameter cap.
    const staying = new Set(tracks.filter((t) => !reread.has(t.id)).map((t) => t.albumId));
    const albumOf = new Map<Parsed, string>();
    const unknown = new Map<string, Parsed[]>();
    const albumMb = (p: Parsed) => (p.albumKeys.mb ? [p.albumKeys.mb] : []);
    for (const p of parsed) {
      const id = lookup("album", albumMb(p), p.albumKeys.text);
      if (id) albumOf.set(p, id);
      else {
        const g = p.albumKeys.mb ?? p.albumKeys.text;
        unknown.set(g, [...(unknown.get(g) ?? []), p]);
      }
    }
    const taken = new Set(albumOf.values());
    // An album under a new key inherits the ID of the album its tracks were in, when that album would otherwise be
    // left empty: this is how a corrected album title keeps the album ID.
    for (const [group, members] of [...unknown].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1))) {
      const before = new Set(members.flatMap((p) => byId.get(idOf.get(p) as string)?.albumId ?? []));
      const [prev] = before;
      const first = members[0] as Parsed;
      const id =
        before.size === 1 && prev && !taken.has(prev) && !staying.has(prev)
          ? prev
          : (lookup("album", albumMb(first), first.albumKeys.text) ?? mint("album", group, ""));
      taken.add(id);
      for (const p of members) albumOf.set(p, id);
    }
    for (const p of parsed) {
      bind("album", p.albumKeys.mb, albumOf.get(p) as string);
      bind("album", p.albumKeys.text, albumOf.get(p) as string);
    }

    // --- Artists and genres.
    const artistRows = new Map((await tx.select().from(artist)).map((a) => [a.id, a]));
    const artistWrites = new Map<string, typeof artist.$inferInsert>();
    /** The artist's ID; creates the row when missing. `rename`: a freshly read artist tag may correct the spelling. */
    /** `notMbid`: an id the tags gave this name that is someone else's; a row that has it loses it. */
    const artistId = (a: Name, rename: boolean, sortName?: string, notMbid?: string): string => {
      const mb = a.m ? [`mb:${a.m}`] : [];
      const text = `n:${norm(a.n)}`;
      const id = lookup("artist", mb, text) ?? mint("artist", mb[0] ?? text, "");
      bind("artist", mb[0], id);
      bind("artist", text, id);
      const old = artistRows.get(id);
      // Only the main artist's credit carries a sort tag; every other mention keeps a sort name the tags gave.
      const tagged = old && old.sortName !== sortKey(old.name);
      const sort = sortName === undefined && tagged ? old.sortName : sortKey(sortName ?? a.n);
      const kept = old?.mbid && old.mbid !== notMbid ? old.mbid : null;
      const row = {
        id,
        name: a.n,
        sortName: sort,
        mbid: a.m ?? kept,
        imagePath: old?.imagePath ?? null,
        search: norm(a.n),
      };
      if (!old || (rename && (old.name !== row.name || old.sortName !== row.sortName || old.mbid !== row.mbid))) {
        artistRows.set(id, row);
        artistWrites.set(id, row);
      }
      return id;
    };
    const flushArtists = async () => {
      for (const chunk of chunks([...artistWrites.values()]))
        await tx
          .insert(artist)
          .values(chunk)
          .onConflictDoUpdate({
            target: artist.id,
            set: {
              name: sql`excluded.name`,
              sortName: sql`excluded.sort_name`,
              mbid: sql`excluded.mbid`,
              search: sql`excluded.search`,
            },
          });
      artistWrites.clear();
    };
    const genreNames = new Map((await tx.select().from(genre)).map((g) => [g.id, g.name]));
    const genreWrites = new Map<string, string>();
    const genreIds = new Map([...genreNames].map(([id, name]) => [norm(name), id]));
    const genreId = (name: string) => {
      const key = norm(name);
      const id = genreIds.get(key) ?? mintId("genre", key);
      genreIds.set(key, id);
      if (genreNames.get(id) !== name) {
        genreNames.set(id, name);
        genreWrites.set(id, name);
      }
      return id;
    };

    // --- The tracks that were read: rows first (credits name artists, so artists are collected meanwhile).
    const trackRows: (typeof track.$inferInsert)[] = [];
    const artistLinks: (typeof trackArtist.$inferInsert)[] = [];
    const genreLinks: (typeof trackGenre.$inferInsert)[] = [];
    const creditLinks: (typeof trackCredit.$inferInsert)[] = [];
    for (const p of parsed) {
      const id = idOf.get(p) as string;
      const old = byId.get(id);
      if (old) result.updated++;
      else result.added++;
      // The same audio as last time (read again only for the tag rules) keeps its measurement.
      const same =
        old?.fileId === p.fileId &&
        old.readSize === p.size &&
        old.readMtime.getTime() === p.mtime.getTime() &&
        old.audioSig === p.audioSig;
      const names: string[] = [];
      p.credits.forEach((c, i) => {
        // Only the artist tags spell an artist; remixer, composer and producer tags just mention a person.
        const spells = c.role === "main" || c.role === "featured";
        const aid = artistId(c.mbid ? { n: c.name, m: c.mbid } : { n: c.name }, spells, c.sortName, c.notMbid);
        // One person credited twice in a role: the insert keeps the first (its primary key).
        artistLinks.push({ trackId: id, artistId: aid, role: c.role, position: i });
        if (spells) names.push(c.name);
      });
      for (const g of p.genres) genreLinks.push({ trackId: id, genreId: genreId(g) });
      p.people.forEach((c, i) => {
        creditLinks.push({
          trackId: id,
          artistId: artistId({ n: c.name }, false),
          role: c.role,
          detail: c.detail,
          position: i,
        });
      });
      trackRows.push({
        id,
        fileId: p.fileId,
        albumId: albumOf.get(p) as string,
        title: p.title,
        sortTitle: p.sortTitle,
        discNumber: p.discNumber,
        trackNumber: p.trackNumber,
        durationMs: p.durationMs,
        explicit: p.explicit,
        codec: p.codec,
        lossless: p.lossless,
        bitDepth: p.bitDepth,
        sampleRate: p.sampleRate,
        bitrateKbps: p.bitrateKbps,
        channels: p.channels,
        readPath: p.path,
        readSize: p.size,
        readMtime: p.mtime,
        rules: rules.stamp,
        audioSig: p.audioSig,
        hasPicture: p.hasPicture,
        mbid: p.mbid,
        albumTags: JSON.stringify(p.album),
        untagged: p.untagged,
        rgTrackGain: p.replayGain.trackGain,
        rgTrackPeak: p.replayGain.trackPeak,
        rgAlbumGain: p.replayGain.albumGain,
        rgAlbumPeak: p.replayGain.albumPeak,
        // Measured again when the file changed or the track moved to another file. The album value is redone
        // below for every touched album, since its set of tracks may have changed.
        loudnessLufs: same ? old.loudnessLufs : null,
        loudnessAlbumLufs: null,
        loudnessPeakDb: same ? old.loudnessPeakDb : null,
        loudnessAt: same ? old.loudnessAt : null,
        search: norm([p.title, ...names].join(" ")),
      });
    }

    // Albums first exist as placeholders so tracks can point at them; their rows are rebuilt below.
    const touched = new Set([
      ...albumOf.values(),
      ...parsed.flatMap((p) => byId.get(idOf.get(p) as string)?.albumId ?? []),
    ]);
    const ids = [...reread];
    const albumIds = [...new Set(albumOf.values())];
    if (albumIds.length)
      await tx
        .insert(album)
        .values(albumIds.map((id) => ({ id, title: "", sortTitle: "", addedAt: at, search: "" })))
        .onConflictDoNothing();
    await flushArtists();
    for (const chunk of chunks([...genreWrites].map(([id, name]) => ({ id, name }))))
      await tx
        .insert(genre)
        .values(chunk)
        .onConflictDoUpdate({ target: genre.id, set: { name: sql`excluded.name` } });
    // A track that changes file: the old file is no longer placed.
    const moving = parsed.filter((p) => {
      const t = byId.get(idOf.get(p) as string);
      return t && t.fileId !== p.fileId;
    });
    for (const chunk of chunks(trackRows)) {
      const cols = Object.keys(chunk[0] as object).filter((k) => k !== "id");
      await tx
        .insert(track)
        .values(chunk)
        .onConflictDoUpdate({
          target: track.id,
          set: Object.fromEntries(cols.map((k) => [k, sql.raw(`excluded."${colName(k)}"`)])),
        });
    }
    for (const p of moving) {
      const t = byId.get(idOf.get(p) as string);
      if (t) await deps.setItem(tx, t.fileId, null, null);
    }
    for (const p of parsed) await deps.setItem(tx, p.fileId, idOf.get(p) as string, null);
    for (const chunk of chunks(ids)) {
      await tx.delete(trackArtist).where(inArray(trackArtist.trackId, chunk));
      // The filled-in ones are `fillGenres`' to judge, right after this.
      await tx.delete(trackGenre).where(and(inArray(trackGenre.trackId, chunk), eq(trackGenre.filled, false)));
      await tx.delete(trackCredit).where(inArray(trackCredit.trackId, chunk));
    }
    for (const chunk of chunks(artistLinks)) await tx.insert(trackArtist).values(chunk).onConflictDoNothing();
    for (const chunk of chunks(genreLinks))
      await tx
        .insert(trackGenre)
        .values(chunk)
        .onConflictDoUpdate({ target: [trackGenre.trackId, trackGenre.genreId], set: { filled: false } });
    for (const chunk of chunks(creditLinks)) await tx.insert(trackCredit).values(chunk).onConflictDoNothing();

    // --- Rebuild every touched album from its tracks.
    const readPaths = new Set(parsed.map((p) => p.path));
    for (const albumId of touched) {
      const list = await tx
        .select({
          path: mediaFile.path,
          mtime: mediaFile.mtime,
          hasPicture: track.hasPicture,
          albumTags: track.albumTags,
        })
        .from(track)
        .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
        .where(eq(track.albumId, albumId))
        .orderBy(track.discNumber, sql`${track.trackNumber} nulls last`, mediaFile.path);
      if (!list.length) continue;
      await albumLoudness(tx, albumId);
      const tags = list.map((m) => JSON.parse(m.albumTags) as AlbumTags);
      const first = tags[0] as AlbumTags;
      const same = (a: Name[]) => a.map((x) => norm(x.n)).join(";");
      // Without an album-artist tag: the artist every track agrees on, else it is a compilation.
      const agreed = tags.every((t) => same(t.f) === same(first.f));
      const names = first.a ?? (agreed ? first.f : []);
      const lead = list[0] as (typeof list)[number];
      const artistIds = [...new Set(names.map((n) => artistId(n, readPaths.has(lead.path))))];
      const [old] = await tx
        .select({ addedAt: album.addedAt, title: album.title })
        .from(album)
        .where(eq(album.id, albumId));
      await tx
        .update(album)
        .set({
          title: first.t,
          sortTitle: sortKey(first.s ?? first.t),
          year: tags.find((t) => t.y)?.y ?? null,
          isCompilation: tags.some((t) => t.c) || first.a?.length === 0 || (first.a === null && !agreed),
          coverPath: (await folderCover(lead.path)) ?? list.find((m) => m.hasPicture)?.path ?? null,
          mbid: first.m ?? null,
          type: bestType(tags.map((t) => t.r)) ?? null,
          search: norm([first.t, ...names.map((n) => n.n)].join(" ")),
          // A new album: its oldest file's time, so a first scan of an old library keeps the order it was filled in.
          addedAt: old?.title === "" ? new Date(Math.min(now(), ...list.map((m) => m.mtime.getTime()))) : old?.addedAt,
        })
        .where(eq(album.id, albumId));
      await flushArtists();
      await tx.delete(albumArtist).where(eq(albumArtist.albumId, albumId));
      if (artistIds.length)
        await tx.insert(albumArtist).values(artistIds.map((artistId, position) => ({ albumId, artistId, position })));
    }
    for (const chunk of chunks(newKeys)) await tx.insert(musicKey).values(chunk).onConflictDoNothing();
    await sweep(tx);
  }

  /** Drops what nothing points to any more (their keys stay, so they come back under the same ID). */
  async function sweep(tx: Tx) {
    await tx.execute(sql`delete from album where id not in (select album_id from track)`);
    await tx.execute(sql`delete from artist where id not in (select artist_id from track_artist)
      and id not in (select artist_id from album_artist) and id not in (select artist_id from track_credit)`);
    await tx.execute(sql`delete from genre where id not in (select genre_id from track_genre)`);
  }

  return {
    run,
    /** After core.files dropped files for good (their tracks went by cascade): empty albums, artists and genres go. */
    sweep: () => db.db.transaction((tx) => sweep(tx)),
    /**
     * Albums still without a cover look in their folder again: an image put there later (or one only the newer
     * folder rule finds) comes in without its tracks being read again. One folder read per such album.
     */
    async covers() {
      const rows = await db.db.execute(sql`select distinct on (t.album_id) t.album_id as id, f.path
        from track t join media_file f on f.id = t.file_id join album a on a.id = t.album_id
        where a.cover_path is null and f.missing_since is null and f.trashed_at is null
        order by t.album_id, t.disc_number, t.track_number nulls last, f.path`);
      let found = 0;
      for (const r of rows as unknown as { id: string; path: string }[]) {
        const cover = await folderCover(r.path);
        if (!cover) continue;
        await db.db.update(album).set({ coverPath: cover }).where(eq(album.id, r.id));
        found++;
      }
      return found;
    },
    /**
     * The artists' own pictures (`artistImage`), from the folders of albums they are the one album artist of. An
     * artist whose picture is still there keeps it; the others look again, so an image added, renamed or removed
     * shows at the next scan. One folder read per artist folder without a picture. Answers how many changed.
     */
    async artistImages() {
      const roots = (await db.db.select({ path: libraryPath.path }).from(libraryPath)).map((r) => r.path);
      const rows = [
        ...(await db.db.execute(sql`select aa.artist_id as id, r.image_path as image, lead.path
          from album_artist aa join artist r on r.id = aa.artist_id join album a on a.id = aa.album_id
          join lateral (select f.path from track t join media_file f on f.id = t.file_id
            where t.album_id = a.id and f.missing_since is null and f.trashed_at is null
            order by t.disc_number, t.track_number nulls last, f.path limit 1) lead on true
          where not a.is_compilation and not exists (select 1 from album_artist x
            where x.album_id = a.id and x.artist_id <> aa.artist_id)
          order by aa.artist_id, lead.path`)),
      ] as { id: string; image: string | null; path: string }[];
      const byArtist = new Map<string, typeof rows>();
      for (const r of rows) byArtist.set(r.id, [...(byArtist.get(r.id) ?? []), r]);
      let changed = 0;
      for (const [id, list] of byArtist) {
        const had = list[0]?.image ?? null;
        if (
          had &&
          (await stat(had).then(
            (s) => s.isFile(),
            () => false,
          ))
        )
          continue;
        let found: string | undefined;
        const seen = new Set<string>();
        for (const r of list) {
          found = await artistImage(r.path, roots, seen);
          if (found) break;
        }
        if ((found ?? null) === had) continue;
        await db.db
          .update(artist)
          .set({ imagePath: found ?? null })
          .where(eq(artist.id, id));
        changed++;
      }
      return changed;
    },
    rules,
  };
}

export type Placer = ReturnType<typeof createPlacer>;

const chunks = <T>(rows: T[], size = 500): T[][] =>
  Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));
/** The SQL column of a `track` property. */
const colName = (k: string) => (track as unknown as Record<string, { name: string }>)[k]?.name ?? k;
