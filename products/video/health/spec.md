# Library health

`video.health` (needs `core.db`, `core.files`, `core.requests`, `core.access`, `video.catalog`). **Builder: W4.8.**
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
- A Blu-ray disc image (`.iso`) whose probe failed carries the code `probe.bluray-iso` ("Blu-ray disc image: not
  supported yet", with what to do) instead of the generic unreadable reason. Playing them is a later decision.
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
| `listTrash`, `restoreTrash` | `trash` (`list`, `restore`) | `admin.write` (a tool has one scope; restore moves files) | – |
| `purgeTrash` | – (MCP-exempt: agents only ever trash) | – | – |

## Errors and limits

`files.library-not-found` 404; pages of 200 at most.

## Tests (acceptance W4.8)

On a temp media root: a removed file shows as missing in health and returns on remount (same ID, count back to 0);
an unreadable file counts as a probe failure; trash then restore works on a temp copy (same ID and item); restore
onto a taken path is `files.restore-conflict`; the purge job deletes only entries older than 30 days (injected
clock). W10.6: an `.iso` says `probe.bluray-iso`, unmatched rows show the parsed name, and `cd1`/`cd2` of one film
are no duplicate pair.

## Free space and one action per count (W14.8)

`getLibraryHealth.folders` has the free and total bytes of the disk under each library folder (`statfs`; a folder that
cannot be read is left out). Admin → Health puts one action under each count: missing → scan the libraries that have
missing files, unmatched → open Identify, unreadable → `retryUnreadable` (clears the "could not be read" mark of every
present file and scans the libraries that had some, so their probes run again).
