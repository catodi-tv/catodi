# Files

`core.files` (needs `core.db`, `core.events`, `core.audit`). Libraries (M1, W1.4), then the scanner, file identity,
versions, duplicates and trash (M2, W2.4). It knows files, never titles: the product's matcher (Catodi: video.scan
and video.match) places each file on an item through `setItem`. Catodi Music uses the same module in M6.

## Owns

- `library`: `lb_` ID, name (unique, 1–40 characters), `language` (BCP 47 base code from `packages/lang`, or null
  for mixed or unknown), `createdAt`.
- `library_path`: library, `path` (absolute, normalised, under the media root; unique across all libraries; no path
  inside another library's path).
- `media_file` (a Version): `mf_` ID, library, absolute `path` (unique), `size`, `mtime`, `dev` and `inode` (L1),
  `fp_quick` (L2), `item_id` and `edition` (written only through `setItem`), probe fields (`container`, `durationMs`,
  `bitrateKbps`, `probedAt`, `probeError`), `missingSince`, `addedAt`, `seenAt`.
- `media_stream`: a file's streams from its probe, plus its sidecar subtitles (`externalPath`). Replaced whole on
  every probe or sidecar change. Languages are BCP 47 base codes from `packages/lang` (`baseCode`); `rawLanguage`
  keeps the tag as found.
- `id_key(kind, key, id)`: the append-only key table of [ids.md](../../docs/specs/ids.md) §3 for every catalogue
  prefix (`ti se it mf pe co`). Products mint their catalogue IDs through `mint`, so the table has one writer.
- `duplicate_decision(a, b, by, at)`: pairs someone chose to keep, `a < b`.

`media_stream` lives here rather than in the video schema (architecture §5 listed it there): the scanner probes and
the duplicate classes read audio languages, and core must not read product tables.

## Libraries (M1)

- **Media root** is `/media` (environment `CATODI_MEDIA`, only for a different mount point).
- **Folders offered** (`GET /api/v1/libraries/folders`, and at setup `POST /api/v1/setup/folders`): the folders
  directly under the media root and one level below, each with a guessed language and whether a library holds it.
  The guess reads the folder's own name, then its parent's: a name that is a language code or a language name in
  any of en, de, it, fr, es (`de`, `deu`, `ger`, `german`, `deutsch`, `tedesco`…) gives that language; `movies-it`,
  `Filme (DE)` and similar split on non-letters first. No match, or two languages: null. The table lives in
  `packages/lang` (`languageOfName`); `core/files` imports it. Hidden folders (a leading dot) are not
  offered.
- **Deeper language folders:** below a second-level folder named only after a kind (`nas/movies`), its language
  folders are offered too (`nas/movies/de`), so a nested household layout can be picked.
- **Flat layouts:** a folder whose children are mostly titles (a year in the name or `Season N` folders; a sample
  of 24 children decides) is a library root: it is offered, its title folders are not (`filme-de/<Title>` gives one
  row, not a thousand). A video file right inside is no sign: a library of loose files (`Anime/*.mkv`) looks the
  same, and taking it for a title would hide that root. When the media root itself holds titles, the root is the only
  folder offered.
- **Suggestions** (W5.0a; in both folder answers, `suggestions`): the libraries the picker ticks. A candidate is a
  folder no library holds (nor holds a folder in or around it) whose name is made only of language and kind words
  (`de`, `Filme (DE)`, `english-shows`, `films`, `movies` inside a language folder) and carries no four-digit year, so a
  title such as `It (2017)` never counts; a candidate holding another candidate is dropped (`de` when `de/movies`
  is offered). The kind comes from the nearest folder name with a kind word (`movies movie films film filme
  spielfilme kino cine cinema pelicula peliculas` → movies; `tv series serie serien fernsehserien shows show tvshows
  tvseries telefilm` → tv; case and accents do not matter). Candidates with the same kind
  and language are one library across roots (`movies-nas/de` + `movies-one18T/de` = `Movies · de`; `films` alone = `Movies`, no language); a candidate of
  unknown kind is its own library named by its path below the root. Names are unique (case-insensitive), also
  against the existing libraries (`Movies · de 2`). The apps show the kind and language in the person's words
  ("Filme · Deutsch"). `trash`, `scripts`, parents and hidden folders are never suggested; they stay pickable by
  hand.
- A path must exist, be a directory, and resolve (after symlinks) under the media root:
  `400 files.folder-outside-media`, `400 files.folder-missing`, `409 files.folder-taken`.
- Deleting a library removes it, its paths and its `media_file` rows (cascade), never files. The product drops
  catalogue rows no file points to any more (video.catalog spec, "Orphans").
- Emits `library.changed` (subject the library ID, audience `everyone`) on create, update and delete, and writes
  the activities `library.created`, `library.updated`, `library.deleted`. A relative path resolves against the
  media root. Creating a library queues its first scan.

## Scanner (M2)

A scan is the job `files.scan` (payload `{ libraryId }`, dedupe key the library ID, so a second request returns the
queued or running one). It runs in the server: walking and hashing need no ffmpeg.

**When:** on library create and on a path change; on `POST /api/v1/libraries/{lb}/scans` and the `library_scan`
tool; every hour for every library (schedule `files.scan-all`, which queues one scan per library). No setting: a
no-change rescan only stats files (L0), so it takes seconds on a household library. Arr signals (CRP, M5) will queue
a scan of the affected library too.

**Walk.** Every folder of the library, recursively, in path order, without following symlinked folders (a symlinked
file is followed once and must resolve under the media root). Skipped: names with a leading dot (so
`.catodi-trash` too), `@eaDir`, `#recycle`, `#snapshot`, `$RECYCLE.BIN`, `lost+found`, `System Volume Information`, the library folder's own `trash` folder (any case; media tools trash there),
and folders named `sample` or `samples` (any case). Video files by extension (any case): `mkv mp4 m4v avi mov wmv
ts m2ts mts mpg mpeg vob webm iso`. Catodi Music calls `useExtensions(AUDIO)` at start, so its scans pick up `flac mp3 m4a aac ogg oga opus wav aif aiff wma ape wv mpc dsf` instead (W7.1); the skip rules are the same. A file whose base name is `sample` or ends in `-sample` / `.sample` is skipped.
Sidecar subtitles: `srt ass ssa vtt sup sub idx` (`.sub` only with a matching `.idx`, which then counts as one).
A folder below the library folder that cannot be listed (EACCES and the like) is skipped like an unmounted one: no
row under it is marked missing, and the scan goes on. A file that cannot be read for `fp_quick` is skipped: a new one
is not added, a known one counts as unchanged. Each skipped folder or file is one `warn` log line (path, error code)
and counts in the result's `skipped`, which the admin's scan line and health show.

**Per file**, against the existing row with the same path:

1. Same `size` and `mtime` (**L0**): unchanged. Only `seenAt` moves.
2. Same path, other size or mtime: the content changed in place (an upgrade that kept the name). The row and its ID
   stay; `fp_quick`, `dev`, `inode` are read again, the probe fields are cleared and a probe is queued. `item_id`
   stays (same path, same thing).
3. A new path: hashed (`fp_quick`), kept aside until the walk ends.

**After a complete walk** (never after a partial one), the scan reconciles in one transaction per batch:

- A new path that a row of another library holds (present there or missing: its folder was given to this library) is
  that row: it changes library and keeps its ID and item. Other content there clears the probe fields, as in 2. These
  go first, so an identical file elsewhere never takes their row.
- Else a new path whose `(dev, inode)` equals a row not seen in this walk is that row **moved** (L1: a rename or a move
  within one filesystem, an arr import by hardlink then delete). The row keeps its ID, item and edition; its path
  changes.
- Else a new path whose `fp_quick` and `size` equal a row not seen in this walk (or one already missing) is that row
  moved across filesystems or restored (**L2**). Same as above, and `missingSince` clears.
- Else it is **added**: `mint("mf", ["fp:<fp_quick>"])` (a byte-identical file elsewhere gets the next ID through
  the collision rule, ids §3), `addedAt` now, `item_id` null, and a probe is queued.
- A row not seen and not reconciled gets `missingSince` = now (kept if already set). It stays a Version with
  `missingSince` set for **30 days** (fixed, architecture §4: an unmounted NAS must not empty the library), then the
  hourly scan deletes the row (its item keeps its ID through `id_key`; the product drops empty items). `forget(mf[], by)`
  does it now for rows an admin names: only rows, never a file; one whose file is there again stays, and a folder that is
  unavailable refuses it (`files.folder-unavailable`). Activity `file.forgotten`.
- Two present paths with the same `(dev, inode)` are hardlinks: two rows, never a duplicate.
- L1 also needs the same size (a reused inode of a deleted file is not a move). L2 also finds a row already missing
  in another library (a move between two language libraries); the row then changes library. Identical files each take
  a row of their own.
- A new file whose `fp:<fp_quick>` already names a present file (a true duplicate) takes `fp:<fp_quick>#2`, `#3`…
  as its key, so both get their own ID and keep it.

**Unavailable folders.** When a library folder is missing, not a directory, or empty while rows exist under it, the
scan marks nothing missing under that folder, finishes the other folders, and fails with
`files.folder-unavailable` (params: the path). It is tried again after 30 s and once more a minute later (after a
restart the disks may mount later than the server starts); then it ends `failed` and the admin page warns until a
later scan goes well. An empty folder with no rows is fine.
A folder emptied (or removed) because its files were moved into another folder of the same library is not
unavailable: when every present row under it turned up in the walk (same `(dev, inode, size)` or same `fp_quick` and
size), the scan goes on and those rows move with their files (LIB-2). If only some turned up, it still waits.

**fp_quick** (architecture §7, ids §4.2): lowercase hex SHA-256 over the size as 8 bytes big-endian, then up to
1 MiB read at offset 0, at `max(0, floor((size − 1 MiB) / 2))` and at `max(0, size − 1 MiB)` (fewer bytes when the
file is shorter; the three reads then overlap). A test vector pins it.

**Probes after a scan.** Every present file without a probe result or a probe error gets its probe queued at the end
of each scan (dedupe key the `mf_`, so a queued or running probe is not doubled). A result missed while the server
was down is thus re-probed at the next scan.

**Batches and resumption.** The walk commits every 500 files with `job.progressed` (`{ done, total }`, total the
previous scan's count). A scan that is interrupted (restart, lost lease) runs again from the start: rows it already
updated are L0-unchanged, so a resumed scan costs one `stat` per file it had seen. Reconciliation and missing marks
happen only after a complete walk, so a broken scan never marks a file missing.

**Result** (the job's result, read by `scanSummary`): `{ files, added, changed, moved, missing, removed, unreadable, skipped }`
plus timing. Event `library.scanned` (subject the library, audience `admins`, data the counts) after the last batch
commits; then `onScanned` handlers run (the product places new files). While a scan runs, the summary's `progress`
is the job's last reported `{ done, total }` (files reconciled of all found), for the admin page.

## Folder rescans (W4.2)

Arr signals (core/requests §7) queue a **scoped** `files.scan` job: payload `folders` (absolute, each under a
library folder; others are dropped) and, for a rename, `moves` (`[from, to]` pairs). It runs like a library scan but
walks only those folders and touches only rows under them: L0–L2, the missing marks and sidecars as above. A move
pair first gives the row at `from` the path `to` (when `to` is a file under the library and no row holds it), so
the `mf_` stays. A scoped folder that no longer exists marks its rows missing; only an unavailable library folder
holds the marks back. Handle: `rescanFolder(path)` (the library holding it, or null) and `moved(from, to)` (the
libraries queued). Same kind, so a scoped scan never runs beside another scan; its dedupe key is the library and
the folders, so `scanSummary` keeps showing the last full scan.

## Probe

- New and changed files queue the worker job kind `probe` (`protocols/transcode` `ProbeSpec`, dedupe key the
  `mf_` ID) with `source.path` the absolute path (workers mount the media read-only at the same path; a worker path
  map comes with M3). The server has no ffmpeg (D14).
- The worker completes it with a `ProbeResult`; core/files stores `container`, `durationMs`, `bitrateKbps` and the
  streams, sets `probedAt`, and calls `onScanned` for the library (at most once per 10 s per library, so a scan of
  500 new files does not place them 500 times).
- A probe that fails for good (`probe.unreadable`; `probe.file-not-found` when the worker has no such file, mostly a
  media folder not mounted in its container, read again by itself when a worker registers) sets `probeError`; the file counts as
  unreadable in the summary and stays playable-unknown. An `.iso` keeps whatever ffprobe can say (often nothing).
- A Matroska file that ends before its header says, or whose last 64 KB are all zero (`cutoff.ts`: an unfinished copy
  or download, the second kind with its full size reserved; its seek index sat at
  the end) keeps its probe and also gets `probeError` `probe.incomplete`: Health lists it, no sprites or prepared
  work reads it, and it still plays from the start. A changed file is probed again and loses the mark; "read again"
  (`retryUnreadable`) probes it again too.
- Stream language: `packages/lang` `baseCode(tag)`; `und`, `mul`, `zxx` and anything unknown → null.
  `hearingImpaired` comes from the stream's disposition, and also from a title or file name with `SDH` or `CC`.

## Sidecar subtitles

A subtitle file belongs to the video in the same folder whose base name it starts with (longest match wins), e.g.
`Movie (2001).ita.forced.srt` → `Movie (2001).mkv`; a year right after that name or a `v2` changes nothing. A longer name
is another film's: `Movie Two (2003).srt` never belongs to `Movie.mkv`, and next to other videos neither does
`Movie Two.srt` (a word after a space that is no language or flag) nor `Movie.Two.2003.srt`. That is only asked of a base name without a
year or an episode: `Show S01E01 The Pilot.en.srt` is `Show S01E01.mkv`'s. shortcut: `Movie.Two.srt` and
`Movie - Two.srt` count as `Movie`'s while no `Movie Two` lies there; the names cannot tell. Release folders often keep them in a `Subs` (or `Sub`,
`Subtitles`) folder next to the video: there a file prefixed with a video's base name goes to that video, a file
in `Subs/<video base name>/` (`Subs/Show.S01E01/2_English.srt`) goes to that video, and any other file goes to the
video when it is the only one in the folder; the whole file name is then the rest (`2_English`). The rest of its name is read by `packages/parse-name`
`parseSidecar` (language, `forced`, `sdh`/`cc`/`hi`, `default`, a numeric index like `.eng.0.srt`). It becomes a
`media_stream` row of kind `subtitle` after the embedded streams, with `externalPath` set and `codec` from the
extension (`srt` → subrip, `ass`/`ssa` → ass, `vtt` → webvtt, `sup` → hdmv_pgs_subtitle, `sub`+`idx` →
dvd_subtitle). A sidecar without a matching video is ignored; one that matches a disc image and a video of the same
  name belongs to the video (repackaging, video.health), so the image's trash leaves it. Sidecars change with L0 like videos; a change rewrites
only the file's sidecar rows. A folder the scan could not look into (unavailable or unreadable) changes none.

## Duplicates

A query (not a table) over pairs of present, source files where at least one file is in the asked library; the
other may sit in any library, so a cross-library pair is listed under each library that holds one of its files.
Classes per architecture §7; the rows are checked top to bottom and the first match wins:

| Class | Rule | Action |
|---|---|---|
| (hardlink) | same `(dev, inode)` | never listed |
| `possible-mismatch` | same `fp_quick` on two different items (both placed) | `review` (fix the match) |
| `true-duplicate` | same `fp_quick` and size, different inode | `trash` (offer to trash one) |
| (copy) | same item, different `fp_quick`, and either in two libraries or with disjoint audio language sets | never listed: chips |
| (edition) | same item, different `edition`, or durations differ by more than 3 minutes | never listed |
| `version` | same item and edition, same library, overlapping audio languages, different `fp_quick` | `keep-decision` |

`possible-mismatch` comes first (W2.4): `fp_quick` covers the size, so below `true-duplicate` it could never match;
the same bytes on two items are a wrong match to fix before anything is trashed.

- A file with `item_id` null takes part only in `true-duplicate`. A pair in `duplicate_decision` is left out.
- Audio languages are the file's audio streams' languages; an untagged track counts as the library's language
  (`packages/lang` untagged rule). Prepared versions (M3) never take part.
- Listing is capped at 500 pairs, true duplicates first, then versions, then mismatches; each by path.
- The Star Wars case: the same movie in the `de/` and `en/` libraries is two files on ONE item (the movie's item is
  minted from its title's key, catalog spec), in two libraries → a copy, never listed, whatever their audio sets
  (`{de,en}` and `{en}` included). The same bytes in both → `true-duplicate` (different inode), listed under both
  libraries, or nothing (hardlink). Within one library, `{de,en}` and `{en}` overlap → `version`; `{de}` and `{en}`
  are disjoint → a copy.

## Trash

- `trash(mf)` moves the file (and its sidecars) to `<library folder>/.catodi-trash/<mf>/<path relative to that
  folder>`, creating folders as needed; the ID keeps two files trashed from the same path apart. Version 1.0.0 left
  the ID out: a row without its ID folder is looked up at that old path, and what lies there belongs to the last such
  row trashed from it (it overwrote the others, whose copies are gone). It never deletes a file. The row stays, with
  `trashed_at` set (the scanner skips trashed rows, and the item no longer counts the version), so it can come back.
- What carries the film's name goes along ("Changing files"), and with a title's last film what its folder still holds
  (`clear`), when all of it is a film's own extras: artwork by its usual names (`poster.jpg`, `Film-thumb.jpg`,
  `extrafanart/`), `.nfo` files, subtitles, samples. One other file (a photo, a note, music, a download, a film in a
  format Catodi does not know) and the folder stays as it is. In a music library (`media` is not video) a song's `.lrc`
  goes along, and an album's own extras are its covers by their usual names, `scans/` and the like, and the
  `.cue`, `.log` and `.accurip` of the rip; a PDF or a playlist keeps the folder.
- Activity `file.trashed` (subject the `mf_`, params: none; the path never goes into the activity log). Event
  `library.changed`.
- `restore(mf)` moves everything back to its path and clears `trashed_at`: same `mf_` ID, same item. Something else at
  the path of the film or a subtitle → `409 files.restore-conflict`, nothing moved; a poster or `.nfo` that is there
  again meanwhile stays, and the trashed one goes. The same film put back by hand is no conflict. `restorable(mf)` says
  beforehand what would stand in the way. The row of a file that went missing there holds no path: it goes.
- The daily job `files.purge-trash` deletes files trashed more than **30 days** ago (fixed, like the missing grace) and
  their rows; `purge(mf)` does it now, when a person asked. Activities `file.restored`, `file.purged`. A trashed file
  whose trash copy is not there waits the 30 days, too: one disk of a pool may be off. An unmounted or emptied folder
  (the scan's `files.folder-unavailable`) keeps its trashed rows untouched, and a person's purge there answers that
  error.

## Changing files

Scans, probes and jobs only read. A file changes when an admin or an agent with `admin.write` asks, through
`relocate`, `trash`, `restore`, `purge` and `clear`; what a person sees of it, the preview and the job are the product's
([video.cleanup](../../products/video/cleanup/spec.md), [music.cleanup](../../products/music/cleanup/spec.md)). `disk.ts` holds the disk side, `scanner.ts` the rows.

- **`relocate(mf, {libraryId, path})`** renames or moves one file, also to another library. The row keeps its `mf_`, so
  everything known about the file stays: item, progress, chapters, keyframes, preview pictures. Path, library, inode,
  the sidecars' paths and the source of waiting and running jobs (`jobs.sourceMoved`) change in one transaction; when it
  fails, the files go back.
- **What goes along:** the sidecar subtitles (also from a `Subs` folder, and the `.sub` of an `.idx`), and every file
  next to the film with a known ending (pictures, `.nfo`, subtitles) whose name is the film's own followed by something
  set apart from it (`Film.nfo`, `Film-poster.jpg`). Not one that another film's longer name claims, nor `Film Two
  (2003).nfo`. With a second film of the same name there (`Film.mkv`, `Film.mp4`) all of it stays with that one.
- **The server may stop at any point:** what goes along goes first, the film last and its row right after it. The next try
  takes what lies at its new place already as done (the film by size and fingerprint), so a job that starts again
  finishes, also when a scan in between called the film missing. A symbolic link there is never such a one: it may point at
  the film. Between a copy's new row and the end of its source a
  stop leaves both; Duplicates lists them.
- **Where it may go** (`destination`): an absolute path inside one of the library's folders, on a mounted disk, with a
  name a scan would find there (no hidden or skipped folder, no control characters, 255 bytes a part), and not out of
  the library through a symbolic link. Else `files.no-folder` or `files.bad-name`. The ending stays.
- **Nothing is overwritten:** every target is looked at first, for all files of the move, and again before each one;
  `files.exists`. `look: true` stops there: it says whether the move would work. Only the case of a name may change on a disk that ignores it. (What
  another program puts there in that same instant would be replaced: Bun has no rename that refuses.)
- **Another disk** (the rename answers `EXDEV`, which two mounts of one disk also do): the file is copied to
  `<name>.catodi-part` next to its new name, written out every 256 MB, compared by size and fingerprint, given its time,
  owner and rights, renamed, and only once the row points there is the source removed. A scan skips `.catodi-part`. It
  needs the file's size plus 1 GB free (`files.no-space`). A failure or a stop deletes the part, and the source stays.
- **In use:** the product says which files are (`guard`); those answer `files.in-use`.
- **Links:** a symbolic link moves as a link and still points where it did; its target stays. A file that another
  library file links to is refused (`files.linked`), or the link would break. A hardlink moves like any file; across
  disks it becomes a copy, and the other name keeps the bytes. Trashing one frees no space, which the preview says.
- **New folders** get the owner and rights of the folder they are made in. A title's folder that holds no film any more
  goes with what is left in it (`clear`), to the trash or to the title's new folder; one that still holds a film, or
  cannot be read, stays.
- **Read-only mount:** `409 files.read-only`, nothing changes. The compose file mounts media writable for the server and
  read-only for the worker; whoever wants no changes at all adds `:ro` (no setting). Repackaging a disc image
  (video.health) is the only thing that adds a file to a library, under the same rule.
- Activity `file.moved` (subject the `mf_`, params: the two library IDs); `quiet` leaves activity and event to the
  caller, whose change covers many files.

## Provides (`Files`, see `index.ts`)

M1: `libraries()`, `library(id)`, `folders()`, `create(tx, input, by)`.
M2: `scan(lb, by)`, `scanSummary(lb)`, `onScanned(fn)` (after each scan or probe, and once when the library is removed), `unplaced(lb, limit)` (present files with `item_id` null,
oldest first, probed or not), `setItem(tx, mf, item, edition)`, `versionsOf(items)`, `version(mf)` (each
with `path` relative to its library folder and `folder`, that folder relative to the media root),
`mint(tx, prefix, keys)` (ids §3 `resolveId` over `id_key`, appending `add` in `tx`), `duplicates(lb, class?)`,
`dismissDuplicate(a, b, by)`, `trash(mf, by, o?)`.
Changing files: `guard(fn)`, `located({items?, ids?, library?, trashed?})` (absolute paths), `destination(lb, path)`,
`relocate(mf, to, by, o?)`, `clear(lb, dir, {trashed} | {to})`.
M4 (W4.8): `trashList({libraryId?, items?, cursor, limit})` (trashed rows, the next purge first, `cursor` an offset),
`restore(mf, by, o?)` (returns the item and library), `purge(mf, by, o?)`, `health()` (per library and in total: present files, missing,
failed probes, duplicate pairs to act on (`true-duplicate`, `possible-mismatch`) and items with more than one `version`, both by the same `classed` SQL as `duplicates`, trashed) and `issues({kind, ...})` (the
missing files or failed probes behind a count, oldest first). Trashed rows keep their path; `media_file.path` is
unique only among rows that are not trashed, so a new file may take the path meanwhile (restore then answers
`files.restore-conflict`). The trash routes are mounted by video.cleanup, which knows the titles, and by
music.cleanup, which knows the albums.

## Routes and tools

| Route | Tool | Scope | Tier |
|---|---|---|---|
| `GET /api/v1/libraries` (`listLibraries`), `GET /api/v1/libraries/folders` (`listFolders`) | `libraries` | `admin.read` | – |
| `POST /api/v1/libraries` (`createLibrary`), `PATCH /api/v1/libraries/{lb}` (`updateLibrary`), `DELETE /api/v1/libraries/{lb}` (`deleteLibrary`) | `library_manage` | `admin.write` | delete: 1 |
| `POST /api/v1/libraries/{lb}/scans` (`startScan`), `GET /api/v1/libraries/{lb}/scan` (`getLibraryScan`) | `library_scan` | `admin.write` | – |
| `GET /api/v1/libraries/{lb}/duplicates` (`listDuplicates`) | `duplicates` | `admin.read` | – |
| `POST /api/v1/duplicates/dismiss` (`dismissDuplicate`) | `duplicate_resolve` | `admin.write` | – |

`GET /api/v1/versions/{mf}` for viewers is served by video.catalog (it checks library access through the item).

Activities: `library.created`, `library.updated`, `library.deleted`, `library.scan-requested` (a person or agent
asked; scheduled scans write none), `duplicate.dismissed`, `file.moved`, `file.trashed`, `file.restored`, `file.purged` (actor
`system` for the daily job), `file.forgotten`. Job `files.purge-trash` daily. Events: `library.changed`,
`library.scanned`.

## Errors

| Code | Status | When |
|---|---|---|
| `files.library-not-found` | 404 | No such library |
| `files.folder-outside-media`, `files.folder-missing`, `files.folder-taken`, `files.name-taken` | 400, 400, 409, 409 | M1, above |
| `files.file-not-found` | 404 | No such `mf_` (or not in a library the caller may see) |
| `files.folder-unavailable` | – (job error) | A library folder is gone or empty while files are known under it |
| `files.read-only` | 409 | A change on a read-only media mount |
| `files.exists` | 409 | Something else has the new name; nothing is overwritten |
| `files.bad-name` | 400 | A name a disk or a scan would not take, or another ending |
| `files.no-folder` | 409 | The new path is not inside the library's folders |
| `files.no-space` | 409 | The other disk has not the file's size plus 1 GB free |
| `files.in-use` | 409 | Someone watches the file, or a new file is being made from it |
| `files.linked` | 409 | Another file of the library is a symbolic link to it |
| `files.same-file` | 400 | Dismiss with `a` equal to `b` |
| `files.restore-conflict` | 409 | Restore while another file (on disk or a present row) holds the path |

## Limits

- 500 files per batch; 500 duplicate pairs per listing; 30-day missing grace; one running scan per library;
  hourly schedule. These are code, not settings.
- A household library is up to about 50,000 files; a no-change rescan of the test library (about 70 files on two
  filesystems) takes under 5 s, of the real 16,394 paths under a minute (L0 only).
- Measured (W2.4, 24 Nov 2026, the agent container, NVMe, Postgres 17 local): the test library (70 videos in 11
  libraries) first scan 0.7 s, no-change rescan **0.19 s** (`scanner.library.test.ts` prints it); the 16,394 real
  paths as tiny generated files in one library: first scan 15.5 s, no-change rescan **3.9 s** (both with every
  file still waiting for its probe, so each rescan also re-checks 16,394 probe jobs by dedupe key).

## Tests

- M1: language guess table (five languages and mixes); a symlink leaving the media root is refused; a nested path is
  refused; deleting a library touches no file (a temp media root checked byte for byte).
- M2, on a temp media root with small generated files (copies or hardlinks of a few test-media files are fine, never
  writes under `test-media`): `fp_quick` vector; L0 rescan changes nothing; rename in one folder, move to another
  folder and move across two folders keep the `mf_` ID (L1); copy-then-delete keeps it (L2); a file gone is
  `missingSince` and comes back under its ID; after 30 days (injected clock) the row goes; an unmounted folder marks
  nothing missing and fails with `files.folder-unavailable`; an interrupted scan marks nothing missing; hardlinks are
  never listed; the de/en copy is never listed; byte-identical files are `true-duplicate`; dismiss hides a pair;
  trash moves the file into `.catodi-trash` and a read-only root answers `files.read-only` (`change.test.ts`: every rule
  of "Changing files" on real files, a real second disk where the machine has one); sidecar association and
  parse; the probe result lands in `media_stream`.
