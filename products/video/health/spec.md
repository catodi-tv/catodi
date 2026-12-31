# Library health

`video.health` (needs `core.db`, `core.audit`, `core.jobs`, `core.workers`, `core.files`, `core.requests`,
`video.catalog`, `video.playback`). **Builder: W4.8.**
Contract: `packages/contract/video/health.ts` (health part). Trash is core.files' ([core/files/spec.md](../../../core/files/spec.md),
"Trash"); its routes and the `trash` tool are built by W4.8 too.

## Rules

- `getLibraryHealth` counts, per library and in total: `files`, `missing` (files with `missingSince`, within the
  30-day grace), `unmatched` (titles with no TMDB match), `probeFailed` (files whose probe ended in an error),
  `duplicates` (pairs to act on that `listDuplicates` would show: true duplicates and possible mismatches),
  `versions` (movies and episodes with more than one version, counted apart because they are often on purpose: a
  library with a 1080p and a 4K copy of a season is not broken), `trashed`; plus each library's last scan (time,
  state, code) and the request targets (`requests.targetsHealth()`): enabled, whether the last call (sync, send,
  test) worked, its code and `checkedAt`.
- `analysis` per library (W10.7): of the files not missing or trashed, `probed` (probe done, no error), `keyframes`
  (probed files with a stored keyframe index) and `thumbnails` (probed files over 5 minutes with a video stream whose
  trickplay job finished) and `fingerprints` (probed episode files of a season with audio whose fingerprint is stored,
  a failed one included; video.markers' rule), each as done of total, and `thumbnails` for the whole household (Health's
  "Preview thumbnails: 4,200 of 16,000" line; the backfill makes them for every file); and `analysisQueue` (`queued`, `running`): probe, keyframes, trickplay and fingerprint jobs
  now. It answers "is Catodi what keeps the disks busy": the Libraries page shows a bar per unfinished step (or one
  "done" line) and follows it every ten seconds while jobs run; Health shows the queue line.
- `listHealthIssues?kind=missing|unmatched|probe-failed` lists what is behind a count, oldest first. An unmatched
  row's `name` is the parsed name with its year (`Monster (2022)`), never the path (the path has its own column); a
  file without a title falls back to its parsed name too, with `S01E02` for an episode. A file named only by a number
  (`01.mkv`) takes the nearest folder that names something (never `Season 1`, `BDMV`, `Specials`); with none, the
  file name without its extension.
- A disc image (`.iso`) whose probe failed carries the code `probe.bluray-iso` instead of the generic unreadable
  reason, and `disc`: where its repackaging stands ("Disc images" below).
- A file that goes missing shows at once after the scan that missed it; when the folder comes back (remount) the
  next scan clears it (core.files keeps its `mf_` ID).
- Pages use an offset as `cursor` (counts change between pages; a household's lists are short).
- Restore recomputes the item's languages and availability (`catalog.relanguage`) at once. When the item is gone (its
  title was dropped while the file sat in the trash), restore clears the file's item and queues a scan, whose place
  job matches it anew.
- Computed on each call (one grouped query per kind); no table. Duplicates are counted by the same SQL view
  core.files lists them from (W4.8 adds a count to the files handle).

## Routes and tools

| Route | Tool | Scope | Tier |
|---|---|---|---|
| `getLibraryHealth`, `listHealthIssues` | `library_health` | `admin.read` | – |
| `retryUnreadable` | `library_retry_unreadable` | `admin.write` | – |
| `getDiscFilms`, `repackDisc`, `cancelRepackDisc` | `disc_repack` (`look`, `start`, `cancel`) | `admin.write` | `start` 1 (a new file as large as the disc) |
| `listTrash`, `restoreTrash` | `trash` (`list`, `restore`) | `admin.write` (a tool has one scope; restore moves files) | – |
| `purgeTrash` | – (MCP-exempt: agents only ever trash) | – | – |

## Errors and limits

`files.library-not-found` 404; pages of 200 at most. `disc.*`: "Disc images".

## Disc images

A Blu-ray disc image does not play: players and ffmpeg cannot seek in many of them. Catodi makes a normal `.mkv` from
it instead (owner, 31 Dec 2026), offered on the image's row in Admin → Health and by `disc_repack`. Nothing is
re-encoded, the image is only read, and the new file becomes a second version of the same film by the usual scan.

- **Which film** (`disc.ts`): the server reads the image's UDF file system and its playlists itself, a few hundred KB:
  ffmpeg gives no track languages, and its own pick was a 13-minute extra on a real disc. Playlists within 5 s of
  each other are one film (the one with the most tracks, then the lowest number); those under 75 % of the longest are
  extras. One left: it starts. More (two cuts of a film): `disc.choose`, and a person picks, the longest preselected.
- **What goes in:** the picture, every sound track (TrueHD with its AC-3 core, PCM as FLAC) and every picture subtitle,
  with the disc's languages; the first sound track is the default one, no subtitle is. Not in it: chapters, the second
  picture of a 3D or Dolby Vision profile 7 disc (it stays HDR10), menus and extras.
- **Checks before it starts:** the folder is writable (a real write; else `files.read-only`, and the row says which line of
  compose.yaml to change: there is no setting, and setup keeps recommending `:ro`), no `.mkv` of that name
  (`disc.exists`), a same-host worker (`disc.no-worker`), room for the film plus 1 GB on the cache's disk and on the
  image's, twice when they are one (`disc.no-space`), not a DVD (`disc.dvd`), not copy-protected (`disc.protected`: the
  packets in the middle of the film lack their sync bytes), readable at all (`disc.unreadable`).
- **The work** is one server job per image, `disc.repack` (dedupe key: the `mf_` ID; one at a time). It queues the
  worker's `transcode.repack` (background work: neither starts while someone plays), waits for it, then copies the
  finished file from the cache to `<name>.mkv.catodi-part` next to the image (paused while someone plays), syncs it, and
  renames it: a scan never sees half a file, and an existing one is never overwritten. The worker never writes to the
  media. The new file gets the image's owner and rights where the system allows it.
- **Its row is the state** (`offer`, `read-only`, `waiting`, `running` with progress, `failed` with the code, `done` while
  an `.mkv` of that name lies next to the image). A server restart goes on with the worker's job or its finished
  file, which the cache's LRU leaves alone meanwhile (`playback.hold`). A failure or a cancel deletes the worker's
  file and the half copy; a failure is never tried again by itself.
- Afterwards the row says the image may go. The apps have no trash (a person deletes it by hand); an agent can move it
  there with `duplicate_resolve`. Never by itself.
- Activities `disc.repack-started`, `disc.repack-cancelled` (subject the `mf_`).

## Tests (acceptance W4.8)

On a temp media root: a removed file shows as missing in health and returns on remount (same ID, count back to 0);
an unreadable file counts as a probe failure; trash then restore works on a temp copy (same ID and item); restore
onto a taken path is `files.restore-conflict`; the purge job deletes only entries older than 30 days (injected
clock). `disc.test.ts` and `repack.test.ts` run on generated images (`disc-fixture.ts`) with a fake worker. W10.6: an `.iso` says `probe.bluray-iso`, unmatched rows show the parsed name, and `cd1`/`cd2` of one film
are no duplicate pair.

## Free space and one action per count (W14.8)

`getLibraryHealth.folders` has the free and total bytes of the disk under each library folder (`statfs`; a folder that
cannot be read is left out). Admin → Health puts one action under each count: missing → scan the libraries that have
missing files, unmatched → open Identify, unreadable → `retryUnreadable` (clears the "could not be read" mark of every
present file and scans the libraries that had some, so their probes run again).
