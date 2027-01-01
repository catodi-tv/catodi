# Playback reports

`video.reports` (needs `core.identity`, `core.access`, `core.workers`, `core.audit`). **Builder: W3.6.** Principle
3, architecture §12 "Playback reports". Contract: `packages/contract/video/playback-reports.ts` (stable schema
`PlaybackReport`). Owns the `report` table. Content problem reports (wrong language, bad subtitles; M4) join this
module later as a second kind; M3 has playback reports only.

## Life of a report

1. `open(session)` (from `video.playback`) writes a **draft**: client (app version and exact build as this start
   sent them in its device profile, `appVersion` and `appBuild`: the native build number or the web bundle's commit;
   else the sign-in's version and no build; platform, device name, model, model year, OS, network, bandwidth), the device profile as decided on (quirks applied), the file (IDs,
   container, size, bitrate, duration, every stream), the decision (mode, reasons, target) and the worker (from its
   registration and last self-test).
2. `events(ps, …)` adds timings (first segment, segment waits, stalls, seeks, restarts, preemptions, throttles),
   player errors (our `code`, the text, and the native `domain` and `nativeCode` under it, e.g.
   `AVFoundationErrorDomain` `-11828`, `PlaybackException` `2004`, `MediaError` `4`, `hls.js` `fragLoadError`;
   null from older apps) and the last 50 player events (play, pause, seek, stalls, track and quality changes, errors,
   the end, and `route`: the picture went to AirPlay, `external`, or came back, `local`). A **trigger** keeps the draft (`state: kept`): the job failed, the
   player sent an error, a stall over 5 s (not the load of a new stream right after a track or quality switch: that is the
   stream's start, timed in `stalls` only), a fallback (direct play → transcode, hardware → CPU), a session that ended
   without any picture after a request waited in vain (trigger `stall`, `firstSegmentMs` null), or a tap. Keeping
   it makes `video.playback` ask the worker for a capture.
3. `close(ps, clean)`: a draft with no trigger is dropped 10 minutes after a clean end (so a late tap still finds
   it); a kept one gets the captures of every job attempt of the session (`workers.captures`).
4. **One tap:** `POST /api/v1/playback-sessions/{ps}/report { note? }` (`reportPlaybackProblem`, the session's own
   person only) keeps it with trigger `tap`, sets `state: sent`, `sentAt`, the note, and answers the admins' display
   names (`Sent to Max`). Event `playback-report.sent` (audience admins). After the draft is gone: `404
   report.gone`, and the client says so.

## Redaction

Everything goes through the log masker (`maskTokens`, core/kernel `log.ts`) before it is stored: every string of the
report, at every write. It masks by shape: `ctk_<kind>_…` tokens (session, device, agent, refresh, personal,
worker), `/s/` tokens (paths keep their shape: `/s/…/hls/jb_…/seg_00042.m4s`), `Bearer …`, secret-named headers and
`key=value` pairs (cookies, API keys, `token=`, `password=`), JWTs (the TMDB read token) and sealed token-box values
(`v1.…`); people by ID and display name only. A test (`reports.test.ts`) plants each kind of secret in a session
(device name, user agent, model, argv, stderr, player event details, player error, note) and checks the stored row,
`get` and `list` hold none; a mutation of the masker makes it fail.

## Admin routes and MCP

| Route | Tool |
|---|---|
| `GET /api/v1/playback-reports?state=&cursor=&limit=` (`listPlaybackReports`): `state=open` is everything not resolved (kept and sent), absent every report | `playback_reports` (`list`; `state` is `open` when left out, `all` for every report) |
| `GET /api/v1/playback-reports/{rp}` (`getPlaybackReport`) | `playback_reports` (`get`) |
| `POST /api/v1/playback-reports/{rp}/resolve` (`resolvePlaybackReport`) | `playback_reports` (`resolve`, `admin.write`) |
| `POST /api/v1/playback-diagnoses` (`diagnosePlayback`) | `playback_diagnose`: how an item would play on a device (a sent profile, else the newest one a real client of that platform and model year reported, else its reference profile; `profileSource` says which), every version with its reasons in plain words |
| `GET /api/v1/playback/selftests` (`listSelftests`) | `playback_selftests`: each worker's last golden-set run against `EXPECTED`; the AV1 encode counts as unsupported on a chip whose worker registered without AV1 |

The admin Playback page (W3.7) reads these plus now playing (`video.playback`). It opens on what is not solved and
never says kept or sent: a report's triggers tell whether a person reported it. The same person, file (`versionId`) and
error is one row with a count (apps/app `groupReports`), solved together.

## Retention (no setting)

Kept reports 30 days; sent reports until resolved plus 30 days; at most 2000 rows (oldest resolved first, then
oldest kept). Drafts go 10 minutes after their session ended, or a day after they started when it never ended (a
server restart). The job `reports.prune` runs every 10 minutes, so a dropped draft really is gone soon after.

## Replay

`bun tools/replay-report <rp> [--url …] [--token-file …]` reads a report through the API (token from the file or
`$CATODI_TOKEN`, admin.read) and writes, from its device profile, file, decision, worker and last capture:

- `packages/playback-decision/replays/<rp>.test.ts`: `decide()` reproduces the reported decision (passes), and
  makes `EXPECTED` (null until the fixer writes it, so it fails). Limits are rebuilt from the decision: the codec
  it encoded, the HDR kind it tone-mapped.
- `workers/transcode/replays/<rp>.test.ts` (only with a worker and a capture): the `TranscodeSpec` rebuilt from the
  target, the source's video stream and the argv's `-i`, `-ss` and output folder; `buildArgv` must no longer make
  the argv that failed (fails until fixed), plus a snapshot of the new argv. The stderr tail sits on top as a
  comment.

`tools/replay-report/replay.test.ts` writes both for a report, runs them with `bun test` where they live and checks
that exactly the expected ones fail.

## Wiring

- `video.playback` needs `video.reports` and calls `open`, `events` (with `jobId` when a track switch started a new
  job) and `close`; it registers `onKept`, which a tap calls so the live job is asked for a capture.
- Job failures come from the event bus: `job.queued` with an error (an attempt failed and is retried) or
  `job.finished` with `failed` keeps the report of the session whose jobs include it, trigger `job-failed`, with
  the fail code as `errorCode`.
- A job its worker lost (`playback.interrupted`, video.playback): the player goes on in a new session; once that one
  plays, `recovered(ps, by)` sets the report's `recoveredBy` to it (also in the list). `get` adds `recoveredReport`:
  that session's own report when it was kept too, else null (it played on fine); Admin → Playback links it.
- At `close` (and at a tap after the end) a kept report copies the captures (`workers.captures`) and the worker
  (registration plus last self-test) into itself, since ended jobs and their captures are pruned; while the session
  runs, `get` reads them live. `video.playback` closes a session that ended with a capture on its way only once
  the capture is in (or 5 s passed).
- A refused start (`playback.unsupported`, `no-worker`, `analysing`, `unreadable`) opens with `workers`, what the
  workers seen in the last two minutes could do; every other report has `workers: null`.
- The diagnosis reads the copies the asking admin (or the token's owner) sees, the limits from the workers seen in
  the last two minutes (`limitsOf`, shared with video.playback), and, when no profile is sent, the newest profile a
  client of that platform (and model year) sent at a session start (PLAY-12: measured by the app; cast sessions,
  which carry the server's own Chromecast floor, are left out; only device data: that person's `bandwidthKbps`,
  `network` and `maxHeight` are dropped), else the platform's reference profile from
  `@catodi/playback-decision/reference` (vendor pages). `profileSource` (`sent`, `client`, `reference`) and
  `profileAt` (that session's start) say which was used. MCP adds each reason's English words.
- Event `playback-report.sent`, activity `playback-report.resolved`.

## Not yet

- `preemptions` is always 0: live jobs are not preempted by anything yet.
- A hardware → CPU fallback is not a trigger yet: no worker retries on CPU in M3.
- A stall the player never ends (no `stall-end`) does not count; the player's error or a tap keeps those.
- The decision in a report is the one at the session's start; a track switch that decides again adds its job only.

## Errors

`report.not-found` (404), `report.gone` (404: the draft was dropped), `playback.session-not-found` (404, also for
someone else's session).

## Acceptance

A forced failure yields a report with argv and stderr tail and no secret; replay-report turns it into a failing
test.
