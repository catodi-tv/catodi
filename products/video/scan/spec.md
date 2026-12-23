# Scan glue

`video.scan` (needs `core.events`, `core.files`, `core.jobs`, `video.catalog`, `video.match`). Builder: W2.5. No routes, no tables.

- At start it registers `files.onScanned(lb)`, which queues the job `video.place` (payload `{ libraryId }`, dedupe
  key the library), so a burst of probe results places once.
- `video.place` takes `files.unplaced(lb, 200)` in a loop and runs `match.place` for each, then
  `catalog.relanguage` for the touched items, until nothing is left. One file failing (TMDB down) fails the job as
  retryable after the others are placed; the file stays unplaced and is retried with the next run.
- At start with `CATODI_TMDB_TOKEN` it queues `video.place` for every library. Every run, after placing, runs
  `match.rematch` (match spec "Re-match": name-only titles, each at most once a day).
- Every run then relanguages every item of the library's titles, also of titles a file brought along from another
  library (its folder was given to this one) (`place.ts`; ponytail: one versions query per run, so
  probes, missing files and removals all land; narrow it to changed files if a library ever gets huge).
- Then `catalog.refreshLate` queues one refresh per series whose new episodes have no name or still yet (catalog spec
  "Refresh").
- Removing a library calls the same handlers, so `video.place` runs once more for it (under its own dedupe key, so a run
  that started before the removal does not swallow it): its titles drop the library (and
  leave Home when no other library has them) and `library.changed` goes out again, now that the screens differ.
- Otherwise it emits nothing itself: `catalog.place` emits `title.added`; files emits `library.scanned`.

## Errors

None of its own; a failed run keeps its last error code on the job (`catalog.tmdb-unavailable`).

## Tests

A scan of a temp library with two movies and a season ends with every file placed and `title_language` filled; a
second scan places nothing; a probe that adds an audio language updates the chips.
