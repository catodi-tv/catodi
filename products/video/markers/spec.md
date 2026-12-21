# Markers

`video.markers` (needs `core.db`, `core.events`, `core.jobs`, `video.catalog`). **Builder: W6.11.** Contract:
`Marker` in `packages/contract/video/playback.ts` (on the player screen and the playback session). Worker side:
`FingerprintSpec` and `FingerprintResult` in `protocols/transcode`, the `fingerprint` job in `workers/transcode`,
the hash and the comparison in `packages/fingerprint`.

## What it does

Intro and credits of every episode, found without chapters or a web service: episodes of one season share their
intro music and their credits, so the stretch two episodes' audio has in common is the part to skip.

1. **Queue.** `markers.scan` (every 15 minutes, and on `title.added` / `title.updated`) queues
   `transcode.fingerprint` for every placed, probed, present episode file (item kind `episode` with a season) that
   has an audio stream and no fingerprint row, deduplicated per file, at most 500 per run. Films, extras and
   unplaced files are never fingerprinted.
2. **Fingerprint (worker).** ffmpeg decodes the first 300 s and the last 180 s of the first audio track to mono
   s16le at 5,512 Hz, each at most half the episode (a short episode's head never reaches its credits) and no
   tail when ffprobe knows no duration; `packages/fingerprint` hashes each 2,048-sample frame every 256 samples (46 ms) into 32 bits:
   the band-energy hash from Haitsma and Kalker, "A Highly Robust Audio Fingerprinting System" (ISMIR 2002), with
   33 log-spaced bands from 300 to 2,000 Hz. Silent frames hash to 0, which never matches. The static ffmpeg has no
   chromaprint muxer, so the hash is our own (about 1.5 s of CPU per episode).
3. **Store.** On `job.finished` the result goes into `audio_fingerprint(file_id, head, tail, tail_start_ms,
   duration_ms)`; a failed job stores empty prints, so the file is not queued again.
4. **Match.** The file is compared with up to 3 other episodes of the same season **in the same library** (one
   language per library; a dub's intro differs), nearest by episode number. `shared()` votes for alignment offsets
   with equal 16-bit hash halves, then checks the best offsets frame by frame: a frame matches when fewer than 35 %
   of the bits differ, averaged over about 1 s. The longest run of at least 15 s in the head is the **intro**
   (unless longer than 4 minutes: the same episode twice), the longest in the tail the **credits**. Times are frame
   middles, so a marker sits within half a second of the real edge. The season's files that had no markers yet are
   matched again too (they may have waited for a partner).
5. **Chapters (W10.5).** The probe reads the file's chapters (`ffprobe -show_chapters`); core/files stores them in
   `media_chapter(file_id, idx, start_ms, end_ms, title)`, replaced on each probe. A chapter whose whole name is
   opening/intro/op/vorspann/sigla/générique/introducción (optionally numbered) is the **intro**, one named
   ending/end credits/credits/outro/ed/abspann/titoli di coda/générique de fin/créditos the **credits** (an intro
   chapter over 4 minutes is a cold open and is ignored). They are not stored as markers: `forVersion` adds them at
   read time with `source: chapter`, and for a kind a chapter names the chapter wins over the fingerprint (the
   editor put it there). Films get them too. `chapters(versionId)` serves the session's `chapters` (the bar's ticks).
6. **Serve.** `marker(file_id, kind, start_ms, end_ms)` (fingerprint rows); `forVersion` feeds
   `video.state` (the player screen's `markers`, for the chosen copy's version) and `video.playback` (the session's
   `markers`).

An episode alone in its season, a film, or an episode without the season's intro gets no intro marker.

## MCP

`markers` (scope `admin.read`): an item ID → each version (file) with its fingerprint state (`done`, `failed`,
`none` = not made yet) and its markers. No routes, no settings.

## Limits

- `scan` also deletes fingerprints and markers of files that are gone or trashed.
- `ponytail:` a new season compares each file again as partners arrive (tens of ms per pair); batch per season if a
  big import makes that slow. Hashing runs on the worker's main thread (see `workers/transcode/jobs.ts`).
- No recap or preview markers. Chapter names are matched whole, in the five UI languages' common spellings; a name
  like "Teaser" or "Cold open" is not guessed.

## Tests

- Chapters: `chapterMarkers` (names, whole-name only, the 4 minute cap), `forVersion` with stored chapters (chapter
  intro wins, the fingerprint credits stay, a film gets its credits chapter); `workers/transcode/probe.test.ts` (parse,
  and a real ffmpeg MKV with metadata chapters through the real ffprobe); `core/files/scanner.test.ts` (stored in order).

- `packages/fingerprint`: a shared intro after cold opens off the frame grid is found within 0.5 s in both prints;
  unrelated audio, silence and a shared stretch under 15 s give nothing; a softer, noisier copy still matches.
- `workers/transcode/fingerprint.test.ts`: two generated MKV episodes (H.264 + AAC through the real ffmpeg) with
  a shared intro and credits: the job's prints share both stretches within 2 s.
- `markers.test.ts` (Postgres): scan queues only episode files with audio, once; the first episode alone gets none,
  the second gives both their intro and credits within 2 s; an episode without the intro gets credits only; an
  episode alone in its season, a failed job and a film get none; a duplicate head is not an intro; a trashed file's
  rows go.
