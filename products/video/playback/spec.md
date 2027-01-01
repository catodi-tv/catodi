# Playback

`video.playback` (needs `core.identity`, `core.share`, `core.workers`, `core.jobs`, `core.files`, `video.catalog`,
`video.state`, `video.reports`). **Builder: W3.4.** Architecture §8 (playback routes), §12 (workers, HLS). Contract:
`packages/contract/video/playback.ts`. Owns the `playback_session` table and the transcode cache.

## Sessions

`POST /api/v1/playback-sessions` (`createPlaybackSession`):

1. Resolve the caller (`identity.requireMe`, `catalog.viewer`); an item outside the viewer's libraries or kids limit
   is `404 catalog.not-found`.
2. Copy: `copyId`, else the player screen's default (`state.defaults`). Versions: the copy's, best first;
   `versionId` (the person's pick on the title page, video.state "Version pick") narrows to that one. When it is gone
   from the copy or `decide` refuses it on this device, the copy's present versions play as without it and the answer
   carries `versionDropped: true`, which the players say. Sound: the person's remembered language for the title (`state.defaults`'
   `audioLang`, video.state "Track memory") when a version has a track in it, else the copy's language. The language
   beats the resolution: the versions with the remembered track go first (a 720p with English before a 4K without),
   the others after, so decide() falls back to them. Among versions equal on the sound, the ones with the subtitle
   the session starts with (the asked one, else the remembered one) go first: a remembered English subtitle that only
   one of two files has picks that file (Rock of Ages); a picked `versionId` still wins. A version decide() takes that lacks the remembered language
   plays the copy's language, not its first track. `copyPick` (with `copyId`): the memory has no say and the copy
   plays in its own language; for `chosen` (the person picked the copy) `state.remember` stores that sound once the
   session is open, for `once` (the error screen's other copy) nothing is stored (video.state "Copy picks"; an extra
   or trailer never stores one). A
   remembered track that is not the file's default streams (a remux) and the start queues its prepared file like any
   other start.
3. **Not probed yet (W8b.2):** a version without streams whose file has no probe yet (a fresh library) gets its
   `transcode.probe` queued (or found, dedupe key: the file) and moved first in the queue (`jobs.runNow`), and the
   start waits up to 20 s (`PROBE_WAIT_MS`) for core.files to store the result, while no other version is ready.
   None ready after that: `503 playback.analysing` ("still being analysed, try again in a minute") while a probe is
   pending, else `422 playback.unreadable` with `params.code`, the probe's failure. `decide` never sees a version
   without its probe. Every refused start (these two, `unsupported`, `no-worker`, `no-space`) still leaves a kept report
   (principle 3): opened for a fresh `ps_` with the device, the file, the decision (`unsupported` with the refusal's
   reasons; for `no-worker` and `no-space` the mode and reasons it would have played with) and `workers` (fresh count, encoders,
   tone-mappers, CPU cap), the error as a player error, then closed. It is listed like any kept report (admin API,
   MCP `playback_reports`).
   **Cut off:** a Matroska file that ends before its header says, or with nothing but zeros (core/files `cutOff`), lost
   its seek index, so a start
   further in reads everything before it first (staging, 30 Dec: a 27 GB film with 20 GB there, resumed at 1:27 h:
   five 503s and no picture). `whole` leaves such versions out while the copy has a whole one; alone, a start past
   60 s (`CUT_OFF_FROM_MS`) is `422 playback.unreadable` with `probe.incomplete`, and one from the front plays up to
   the break. The look at the header holds a start up 2 s at most.
4. `decide(versions, deviceProfile, limits)` with `limits` from the registered workers and their last self-tests:
   `dv5` when a worker passed the `dv-5` case (NVIDIA, Intel, a Mac with MoltenVK; without one a DV 5 file is refused
   as `dv5-no-worker`, "another version of the title will play"), `maxHeight: 1080` when every worker is a CPU one (libx265 at 4K is
   far from real time, W3.10; with a GPU worker too, only a GPU worker claims the taller job, and only GPU workers' codecs count, so a CPU's libx265
   never makes a 4K HEVC target a fast-probed GPU cannot take), and per version `keyframes: false` while the file has no keyframe index (below), so
   its video is encoded instead of copied. `unsupported` answers `422 playback.unsupported` with `params.reasons`
   (the clients say "This device cannot play this." and the reasons; only a `no-worker` reason talks of workers).
5. Open a session row (`ps_`, person, profile, device, item, copy, version, decision, start, last heartbeat) and
   `reports.open(session)`. A guest session (video.guest, core/share spec) has no profile, the share link as its
   device and the link's expiry as `until`: no play state, URLs signed to expire at `until`, no direct-play grace.
6. **Direct play:** `url` is a capability URL to the file itself (`/s/{token}/v/<ps>`: bound to the session, so it
   works while the session is open and 6 h after it ended, never after an admin stop; range requests per RFC 9110).
   **Direct stream or transcode:** queue a `transcode.live` job with the `TranscodeSpec` (`decide`'s target plus
   source, `sourceVideo` from the stored probe, `segmentS: 6`, a copied video's `cuts`, `startSegment` from
   `startMs`; the session's `startMs` is moved back to that segment's start), `url` is `/s/{token}/hls/<jb>/master.m3u8`. The folder is the job's, so a track
   switch that needs a new stream hands out a new URL and players never mix two jobs' segments.
7. Answer the tracks of the version (audio with `selected`, subtitles with WebVTT URLs once extracted; the subtitle
   choice resolves to a text track before a picture twin of the same language and kind, so a PGS beside an SRT never
   forces a burn-in, C1-5), markers
   (`state.markers(versionId)`, from video.markers), trickplay (when the version has sprites), `heartbeatS: 10`,
   and `otherVersions`: the copy's other files that have subtitles, with theirs (PLAY-11, owner 13 Dec; kept in
   memory per session). A player offers the ones its file lacks and starts a new session with `versionId` and
   `subtitle` at the position; that start keeps the subtitle for the title (`state.remember`, sound untouched), and
   the player sends the same `versionId` with every later start of that playback.

Session tokens never appear in URLs. A `/s/` token signs a folder (`hls/<jb>`, `v/<ps>`, `sub/<mf>`,
`trick/<mf>`), so the relative URLs inside a playlist work with the one token. HLS and direct-play URLs also check
the session: an ended session's HLS URLs answer 410.

`PATCH …/{ps}` (heartbeat, every 10 s): stores position and pause, calls `state.progress(…)` (not while the player stays paused where it was: a TV left paused must not overwrite what a phone played since, nor bring back an item removed from Continue watching), hands the player
events to `reports.events(…)` (an `error` or a stall over 5 s keeps the report), and answers `stop: "admin"` after
an admin stop, else `trickplay` (the sprites once made, null before; it only looks, a failed job is not queued again). While the session's picked subtitle is a text one without a file, `subtitles` (index and URL of every extracted text track once the job is done, null before; it only looks too), so a subtitle picked during the extraction shows as soon as it is ready (TV-N2). A session without a heartbeat for 60 s is closed as ended; one whose last heartbeat said paused gets
`PAUSED_IDLE_MS` (30 min), but only once a heartbeat said playing (players say paused until their first frame, so a play
abandoned while preparing would hold its worker for 30 min). After `PARK_MS` (15 min) of pause the sweep cancels
the live job, so a TV paused overnight frees its worker slot (owner, 11 Dec 2026); the session and its written segments
stay. On play, written segments are served as before, and the first one not written runs the job again from there
(`requeue`, like a seek back into a finished job): 1-2 s more than a resume today, no failure and no report. `DELETE …/{ps}` ends it: the live job is
cancelled, `state.progress` gets the player's `?positionMs` (else the last heartbeat's; nothing when it closes paused where it was), `reports.close(ps, clean)`.
The web player also ends it on `pagehide` (a closed tab, a typed address) with a keepalive request (PLAY-1).

**Audio offset (W8.3):** `audioOffsetMs` (±2000, kept per title on the device; the player sends it with every start
and the Sound menu's change as a track switch) goes into the live job's spec and is stored with the session's
target; the answer's `audioOffsetMs` is what the stream carries. A file that would play directly is streamed while
an offset is set (`decide` again with no container, so it is remuxed); without a worker it plays directly at 0.

**Quality (W12.0):** the person's cap is `deviceProfile.maxHeight` (a start) or `maxHeight` in the tracks switch (null: back
to Auto). `decide` adds the reason `quality-cap` for a picture taller than the cap, so it is never copied and is encoded
at the cap's step; a cap at the file's own height (Original) changes nothing. The session keeps the cap in its stored
profile, so later switches decide with it; with no worker the cap is ignored (it would only refuse the film). The answer's
`quality` carries what the menu shows: the picture now, the cap, whether Original plays as it is, and the steps with
their H.264 rates (`qualitySteps`, from `qualityChoices` in `@catodi/lang/streams`, the pickers' function): the
1080/720/480 classes below the source, and, when the file is converted anyway (not Original), the source's own class
too if the device's profile decodes it (`decodeCeiling`: its largest H.264/HEVC/AV1 frame, so an A10 iPad at 1080
gets no 4K step). That step is a cap at the source's class: no `quality-cap` reason, the picture is encoded at its
own size. It is offered only up to what the workers encode in real time (`limits.maxHeight`: CPU workers only,
1080), read with the session's other facts. The player keeps the choice per device and sends it with every start.

A burned-in sidecar (an image `.sup`/`.idx`, or text for a player without WebVTT) is sent as `burnIn.source`, read
from its own file (PLAY-14); a track switch burns in the very track picked by index, also when
another one has the same language.

A burn-in that failed before its first segment was served (its job failed, or the player refused the stream's
format: a decode or format error) makes the next start of the item on that device within two minutes (the player's
recovery, Retry) play without any picture subtitle and answer `subtitleDropped: true`, which the players say (TV-N5).
A failing burn-in can never make a title unplayable. A network error, an end or a gone session is no such failure,
and the title's remembered subtitle always stays: only that one start skips it (PLAY-10b).

`POST …/{ps}/tracks` (`switchPlaybackTracks`): a text subtitle switch only changes `selected` (no new stream); two switches at once both hold (the later one starts over from what the first left, one live job remains), and one that meets the session's end answers `playback.stopped` and starts nothing; another
`audioOffsetMs` is a new stream. An
audio switch or an image subtitle runs `decide` again: a new job from the current position, a new `url`; a change
of mode (direct play → transcode) keeps the report as `fallback`. Calls `state.remember(…)` for track memory.

## HLS origin

- **Playlist up front:** generated from the session row on request (a pure function, `hls.ts`), so it exists before
  the worker wrote anything. `master.m3u8` (one variant: `BANDWIDTH`, `RESOLUTION`, `CODECS` from the target,
  per RFC 8216) and `media.m3u8`: `#EXT-X-PLAYLIST-TYPE:VOD`, `#EXT-X-TARGETDURATION` (the longest segment,
  rounded), `#EXT-X-MAP:URI="init.mp4"`, every segment of the version's duration, `#EXT-X-ENDLIST`, version 7 for
  fMP4 (3 for TS), and for a session that starts past 0 `#EXT-X-START:TIME-OFFSET=<start>,PRECISE=YES`: the C1's
  native HLS otherwise loads segment 0 first and the app seeks only then, so the job ran from 0:00 (W14.10). The segments follow a **timeline**: a transcode every 6 s (the worker forces keyframes there);
  a copied video at the source's keyframes, one GOP per segment (D19), so segments vary in length.
- **Keyframe index (D19):** when a file's probe finishes (`job.finished` of `transcode.probe`) and it has a video
  stream, a `transcode.keyframes` job (dedupe key: the file) lists its keyframe times; the result is kept in
  `playback_keyframes` (file, times in ms). The worker reads them from the container index; a file without a usable
  one answers `needsScan` and gets a `transcode.keyframes-scan` job (the whole file, one per worker at a time,
  hurried when the file is hot). A session for a file without one queues it too (files probed before
  W4.0). Without an index, or with keyframes closer than 0.5 s on average (all-intra video), the video is encoded.
  `CODECS` (RFC 6381) is left out when a codec has no known string; a transcoded HEVC says the level its encoder
  picks from picture size and bitrate (`hevcLevel`: 4.1 up to 1080p, 5.0 for 4K at up to 25 Mbps), never more: an
  A10 iPad drops a variant announced as 5.1 that is coded as 5.0 (Mayday); `BANDWIDTH` is the target's bitrates plus 10 %,
  or the source's average plus 50 % when copied. A seek is just a segment request. Audio and video are muxed in each segment (webOS needs it).
- **Segment serving** `/s/{token}/hls/<jb>/seg_00042.m4s`: present in the attempt's folder → serve it. An output
  appears only when complete: a same-host worker writes with ffmpeg's `temp_file` flag, an upload is written aside
  and renamed (core.workers); an empty file counts as not written (ffmpeg creates `init.mp4` empty and fills it with
  the first segment, W3.7). Not yet: when it starts at most 12 s past the newest one written (`lastSegment` from
  the worker, or the newest segment served), wait up to 10 s for it;
  further away (a far seek) set `restartAt: 42` on the job (through `workers.steer`) and wait up to 15 s. A timeout
  answers 503 with `Retry-After: 1`; players retry. A session that ends without any picture after such a 503 keeps its
  report (`neverStarted`), with ffmpeg's capture. Every wait goes into the report timings. Distances are in time,
  not segments, because GOPs run from under a second to over ten.
- **Failures answer at once.** A live job that fails for good (`job.finished`, `failed`: ffmpeg exited, the leases
  ran out) ends its session with `stoppedBy: "error"`, keeps the report and is not cancelled; a waiting segment
  request stops waiting, and every later one answers `410 playback.failed` (problem+json), as does the next
  heartbeat. When the job's fail code says nothing about the file (`NOT_THE_FILE`: `job.lost`, `job.lease-expired`,
  `job.interrupted`, `worker.stopping`, `worker.error`: its worker restarted, vanished or broke on the last attempt),
  the answer is `410 playback.interrupted` instead and the players open a new session at the position by themselves
  (their retry budget). The lost job's report stays; a new session of the same device and item within 2 minutes is
  its recovery, and once that one plays (a heartbeat neither paused nor buffering after its first segment) the report
  gets `recoveredBy` (video.reports). The same holds for a player's own recovery (a stall, a stream error): its new
  session's start names the broken one (`recovers`, the person's own session of the item; PLAY-10; both apps send it). A chain of tries after one break (each try broke before it played) marks every broken session's report with the try that finally plays, not only the last one (PLAY-10b). A job that ran to its end without the asked segment past where its last run began (a truncated file)
  answers 404 at once. One before that run's start, or with a far seek's restart the worker never took (its ffmpeg
  reached the end first), queues the job again (`jobs.requeue`) with `startSegment` there: a new attempt in a new
  folder, no restart after its first heartbeat (W14.10: a resume near the end, then a seek back, answered 404).
- **Throttle** (`steer`): `throttle: true` when the newest segment starts more than 60 s past the player, `false`
  when it falls under 30 s; every answer repeats the current state, so a lost answer never leaves ffmpeg paused. "The player" is the further of the heartbeat position and the newest segment it asked
  for: browsers buffer ahead, also while paused, and a request past a throttled worker must wake it (W8.3: after
  pause → play a request waited 10 s on a stopped worker and answered 503).
- **Capture:** `steer` answers `capture: true` once when the report has been kept (a tap, a stall, a player error).
  A session that ends with a capture asked for and not yet in (PLAY-5: a player error, then the end a moment
  later) still gets it: the cancel answer carries `capture: true` until a heartbeat brought one (steer is asked on
  a cancelled attempt too, with `captured`), the worker sends it before it stops, and the report is closed once it
  is in or after `CAPTURE_WAIT_MS` (5 s).
- **Cache:** segments live in the attempt folder (`outputDir`), shared with a same-host worker; uploads from other
  workers land there too. An LRU over `$CATODI_CACHE/jobs/` keeps the total under the **transcode cache size**
  setting (`playback.cacheSize`, default 5 % of the cache disk; `reason`: "Disks differ; prepared versions and
  segments must not fill one."). Folders of open sessions are never evicted, nor folders another module holds
  (`hold(fn)`: video.downloads' prepared files, W5.5). Folders of running jobs, and the extracted subtitles and
  sprites of the files being played, stay too. A new conversion needs 5 % of the cache's disk free, at most 5 GiB
  (`missingBytes`). Below that it first deletes unused job folders, oldest first, until enough is freed, even when the
  cache is under its limit (`freeUp`; starts at the same time share one run). Only when that is not enough it is
  refused: `503 playback.no-space`, with a kept report. A disk that does not report its space counts as having room.
  Below the floor prepared versions are not queued, and a download that needs one is refused with the same code.
  Direct play goes on, and so do running conversions, a track switch of one included: they write on below the limit.
- **Text subtitles extracted:** the first session of a version queues one `transcode.subtitles` job for its embedded
  text tracks and its text sidecars (`.srt`, `.vtt`, `.ass` next to the file, language from the file name by
  core/files; PLAY-14: the stream's `sidecar`, its path from the video's folder, `Subs/` included); a done job asked for other
  tracks than now (a sidecar added, removed or renamed) is queued again (`playback_extract` remembers the job per file and kind); the outputs are served as
  `/s/{token}/sub/<mf>/sub_<n>.vtt` (`n` counts among the subtitle streams). A track not extracted yet has
  `url: null`; a later session answer has it. A job the LRU evicted, or one that failed, is queued again.
- **Trickplay:** the same for versions longer than 5 minutes (`transcode.trickplay`); sprites as
  `/s/{token}/trick/<mf>/sprite_{n}.jpg` (`n` padded or not). The payload carries the file's stored keyframe
  times (`keyframesMs`) when there are any: Matroska Cues with gaps over 12 s need them (workers/transcode/spec.md
  "Trickplay from the keyframes alone"). A sprite job that failed with `trickplay.needs-keyframes` is not queued
  again by a session while a keyframes job of the file is queued or running; once both have ended (in either
  order), it is queued again at its priority, with the times, or with `fullRead` when no keyframes job is left to
  bring them (failed for good, or never queued). The analysis cache ignores `keyframesMs` and `fullRead` when it
  compares payloads.

## Prepared versions (W6.10)

A TV that would play a file directly but for its sound (DTS-HD 7.1 on the C1, TrueHD on webOS 6) gets it as a
direct stream the first time and directly from then on, from a **prepared version** in the transcode cache.

- **What** (`prepared.ts`, pure): `preparedOf(version)` is the audio-only kind: the first video stream copied,
  every sound track the TVs lack (anything but AAC, AC-3, E-AC-3, MP3) to E-AC-3 (at most 5.1, 640 kbit/s; stereo
  224 kbit/s), the rest copied, as MP4, with the session's chosen track written first and the only default one (a TV plays the
  file's own track, so each chosen track is its own prepared file; the rest follow in the source's order; decide()
  sees the tracks in the source's order with the chosen one flagged default). The direct-play URL names the
  prepared job (`?f=<jb>`), so a switch to another track's file is a new URL (protocols'
  `PrepareSpec`, the same job and worker code as W5.5's downloads). Nothing when every track is TV-safe already,
  or there is no video or no sound. Subtitles stay WebVTT from the source's extraction; no burn-in.
- **Stored** as `derived_file` (origin `prepared`, `derived_from` the source, ID = SHA-256 of the source's ID, size
  and the spec, so a replaced file or a new rule is a new row) with its `transcode.prepare` job (dedupe key: the ID);
  `prepared.mp4` lives in the job's folder.
- **Chosen by `decide()`**: each source's prepared version goes in right behind it, so `decide()` takes it only when
  it plays more directly (same size and range). Taken only for `direct-play` once written: the session keeps the
  source as its `versionId` (play state, tracks, subtitles) and serves `prepared.mp4` on its `/s/…/v/<ps>` URL
  (`preparedJob` on the row); the report's decision names the prepared ID. Not written yet: this session plays the
  source as before and the job is queued as background work (`BACKGROUND`: it reads the whole file, so it waits while
  anyone plays; beside a stream it took up to four fifths of the disk's speed); only a session start queues one, never a track switch (trying every
  track of a big remux would fill the cache with full copies; the next start takes the copy's language). A browser without E-AC-3 never wins with it, so it queues nothing.
- **Cache**: a source over half the transcode cache gets none (it would push everything else out). The LRU holds a
  prepared folder only while a session plays it; otherwise it ages out with the segments, and the next session that
  needs it queues it again. A prepare that failed for good is not retried until the file changes.
- **Empty HEVC setup**: a prepared file written before workers rewrote mkvmerge's draft HEVC has an empty `hvcC`, which
  players fail on. A session start sees it in the file's head (`emptyHvcC`), streams the source and queues the file
  again, once per server run.

## Analysis cache (W10.1, D24)

A reset database or a reinstall must not send the workers over every file again (hours of NAS seeks).

- **What** (`analysis.ts`): the result of every worker job that depends only on the file: `transcode.probe`,
  `.keyframes`, `.trickplay`, `.fingerprint`. One folder per file path on the cache disk, which server and worker
  share (`/cache`, deploy/compose.yaml): `<cache>/analysis/<sha256(path)[0:32]>/`
  with `analysis.json` (path, size, mtime in ms, and per kind the payload and the result) and `transcode.trickplay/`
  (the sprite files). Sprites are hard links of the job folder's files, so they cost no space.
- **Key**: path + size + mtime. A file whose size or mtime differs is a miss and its folder starts over. A path the
  server cannot `stat` (worker-only mount) is never cached. A different payload (other sprite spec) is a miss too.
- **Write**: `jobFinished` stores a finished analysis job a worker ran (attempt above 0).
- **Moved** (`playback.moved(from, to)`, from video.cleanup): a file an admin renamed or moved takes its entry along.
- **Size**: the folder counts toward `playback.cacheSize` (`disk.ts` `evict`). Over the limit, entries whose file is
  gone (its nearest existing folder is not empty: an unmounted, empty mount point keeps them) go before job folders;
  entries of present files stay.
- **Read**: `core.jobs.answerFrom(kind, fn)`: `enqueue` asks `fn` first; a cached result stores the job as `done` at
  once (attempt 0, `job.finished` emitted) and no worker sees it. The sprites are linked into the job's own folder,
  so the usual `trickplay` handling finds them. A throw only logs; the job is queued as usual.
- **Play** (`hurryAround`): the played file's queued analysis jobs and those of the next episode (same audio
  language) move to the front behind live streams (`jobs.hurry` by dedupe key; `runAt` before `createdAt` marks a
  hurried job). The next episode's missing probe, keyframes and sprites are queued. A file played in the last hour
  is hot: when its probe finishes, its sprites are queued and hurried at once. A probed file that is new on disk
  (Recently added) or in Continue watching gets its sprites queued right away, at its tier.
- **Claim order of the bulk analysis** (`order.ts`): keyframes, keyframes-scan and
  fingerprint jobs carry a `priority` by the file: Continue watching (half watched, or the next episode after one
  watched) 2, Recently added (mtime, 30 days) 3, the first two episodes of a season 4, the rest 5. Fingerprints skip
  the first tier (video.markers starts before video.state). Play still hurries a file past all of them.
- **Sprite backfill** (`backfill`, run by `playback.warm` every minute and after every sprite job): every file that
  gets sprites (probed without error, over 5 minutes, a video stream, present) gets them, no setting. As many
  backfill sprite jobs are queued or running at once as the workers seen in the last 2 minutes run sprite jobs at
  once (their self-tuned `parallel.trickplay` from their newest claim, workers/transcode/spec.md "Self-tuning"; 2 for
  one that has not claimed since the server started) plus `BACKFILL_MARGIN` (2), at least `BACKFILL_DEPTH` (2) and
  at most `BACKFILL_MAX` (64, so the job table never floods) (`backfillDepth`); each call tops up from `backfillOrder`:
  files without a sprite job, Continue watching first, then Recently added, then the rest, newest on disk first in a
  tier. Their priority is `BACKGROUND` (20, core/jobs) plus the tier, so they come after every other job, and while
  any playback session is open no worker claims them (core.workers `busy` → `claim({ below: BACKGROUND })`; Play's
  hurry ranks a job at most 1, so the played file's sprites still run). A session whose heartbeats have said paused
  for `PAUSED_IDLE_MS` (30 min) no longer counts: a TV left paused keeps its session open all night. The job table is the queue: a restart goes on
  where it was. A failed sprite job keeps its `playback_extract` row, so the backfill does not try that file again
  (Play does) for a day (`BACKFILL_RETRY_MS`): a NAS away for an hour fails a long row of files, which come back.
  A job the analysis cache answers at once does not count against the depth. Sprites use the one-pass keyframes-only run (`-skip_frame nokey`, worker argv).

## Resume frames (W10b.2)

When a profile's session ends (a stop, or the sweep closing an idle or long-paused one; not an admin stop, a failure, a
guest, a start under 10 s or a stop past 95%), `end` queues one `transcode.frame` job at the position rounded to 10 s
(dedupe key `<item>@<bucket>`): `-ss` before `-i`, one 480 px JPEG, a light kind that runs beside the units. The finished
frame is copied to `<cache>/frames/<item>/<bucket>.jpg` and every other file of that item goes (the newest stop
replaces the old frame; the transcode LRU never touches the folder). `frameUrl(item, positionMs)` is the signed
`/s/{token}/frame/{item}/{bucket}.jpg` when a kept frame lies within 30 s of the resume point, else null. Nothing
shows it since 13 Dec (owner: the 480 px frame looked blurry on Home's Continue cards, which now use the still, the
backdrop or the poster); the frame job and route wait to be removed.

Keyed by item, not version: the picture is the same in every copy. Spoilers are no concern: the viewer saw the frame.
The nearest trickplay tile is not used: a sprite sheet needs cropping, which needs an image library; one frame costs
the worker a second of seeking. HDR sources are not tone-mapped (a flat frame).

## Casting (W6.12, D9)

`POST /api/v1/playback-sessions/cast` (`createCastSession`) takes the session input without a device profile and
opens a session for a Chromecast's **Default Media Receiver** (no receiver app of our own): the server decides for
`CAST_PROFILE` (`cast.ts`, from Google's "Supported Media": the oldest supported device, Chromecast 3rd gen: H.264
High ≤ 4.2 at 1080p, AAC, MP3, Opus, FLAC, MP4 and WebM, HLS with fMP4, WebVTT; AC-3 and E-AC-3 are passthrough
only, so they become AAC). The device is the sender's, named "Chromecast".

- **Single-session:** like every session, its URLs sign only its own folder (`v/<ps>`, `hls/<jb>`, `sub/<mf>`), and
  like a guest's they close with the session: no direct-play grace, HLS answers 410.
- **Short-lived:** `until` is the item's remaining length plus 2 h (`CAST_SLACK_MS`, pauses and a slow start), not
  the usual 24–48 h day grid; the tokens expire then even while the session is open.
- The sender (the web app) heartbeats with the receiver's position and ends the session; without heartbeats the
  sweep closes it after 60 s, which stops the cast. A heartbeat answered `playback.interrupted`, `playback.stopped`
  or `playback.session-not-found` (and a receiver gone idle before the end, asked once) loads a new cast session at
  the position on the same receiver, from the players' retry budget (apps/app `castGone`); a paused receiver waits
  for its next play; `playback.failed` or the budget spent shows the failure line.
- `/s/*` answers CORS (`Access-Control-Allow-Origin: *`, exposing `Content-Range`): the receiver page loads HLS and
  WebVTT cross-origin. The token in the path is the capability; no cookie is read.

AirPlay needs no server part: Safari and iOS hand the native element's URL to the Apple TV.

## Now playing (admin)

`GET /api/v1/playback-sessions` (`listPlaybackSessions`, MCP `playback_sessions`, `admin.read`) and
`POST …/{ps}/stop` (`stopPlaybackSession`, MCP `playback_stop`, `admin.write`, Tier 1; activity `playback.stopped`).
Events: `playback.started`, `playback.ended` (audience admins, subject `ps_`), so the admin page refreshes. Names in
now playing are copied into the session at its start; the item is named by its title's original name (and `S01E02`).

## Handles used

```ts
// video.state (W3.5)
defaults(profileId, itemId, copies, copyId?, chosen?): Promise<{ copyId; subtitle: SubtitleChoice | null; audioLang?; versionId? }>;
progress(profileId, itemId, p: { positionMs; durationMs; versionId; edition; audioLang; subtitle }): Promise<void>;
remember(profileId, itemId, p: { audioLang; subtitle }): Promise<void>;   // track memory per show
markers(itemId): Promise<Marker[]>;
// video.reports (W3.6)
open(s: SessionFacts): Promise<void>;           // client, device profile, file, decision, worker
events(ps, e: { events; error?; waits?; restart?; throttle?; fallback?; jobId? }): Promise<{ kept: boolean }>;
close(ps, clean: boolean): Promise<void>;
onKept(fn: (ps) => void): void;                  // a tap: ask the live job for a capture
// core.workers
steer(fn): void;                                 // see core/jobs/workers/spec.md, M3
```

## Steering (`steer`, core.workers)

In memory per live job: the attempt, where the current ffmpeg run started, the newest segment written, the player's
segment (heartbeat position, or the far-seek target), a pending `restartAt`, throttle state and a pending capture.
`steer` answers `restartAt` once, `throttle` only on a change, `capture` once, `cancel` after the session ended. The
heartbeat route holds an answer with none of these up to 800 ms (`steerHeld`, PLAY-13): a far seek, the session's
end or a fetch while throttled answers it at once, so a far seek reaches the worker in well under a second (the
live-gap e2e: 1.5 s → 0.4 s from the request to the served segment). A
new attempt (the old worker died) restarts at the player's segment when that is past the spec's start. After a
server restart the state is rebuilt from the session row on the next segment request.

## Self-test sources

`selftestSources()` (set on core.workers): for the golden cases `dv-5` and `dv-8.1`, the first present library file
with that Dolby Vision profile, so a worker can prove the DV tone map (without one the cases skip and DV 5 stays
unplayable). Workers registered before the scan get them with the nightly self-test.

## Errors

`catalog.not-found` (404), `playback.unsupported` (422, `params.reasons`), `playback.no-worker` (503: a transcode is
needed and no worker is registered), `playback.no-space` (503: a transcode is needed and the cache's disk is almost full), `playback.session-not-found` (404, also for another person's session),
`playback.stopped` (410 on a heartbeat after the session ended), `playback.failed` (410: the session's live job
failed on the file; heartbeat and HLS), `playback.interrupted` (410: the live job's worker restarted or went away;
the player goes on in a new session).

## Acceptance

Seek anywhere in a 2 h test file starts within the budget; a far seek restarts the job; the LRU evicts; a
direct-play range request works.

- `playback.test.ts` (real Postgres and job queue, fakes for the rest): sessions, serve/wait/far seek/503, throttle,
  capture, a new attempt, end and admin stop, sweep, direct play by range, no worker, track switches, LRU, WebVTT.
- `hls.test.ts`: playlists, CODECS, the LRU on disk.
- `prepared.test.ts` (real `decide()`, reference C1 and Chrome profiles): the prepared spec, a DTS 7.1 film streams
  once and then plays directly from `prepared.mp4` by range on the C1, Chrome keeps the source, the cache hold and
  eviction, too large, failed. `workers/transcode/jobs.test.ts` writes a real one from a generated DTS 5.1 file.
- `real.test.ts` (opt-in, `CATODI_REAL_HLS=1`, the film in `CATODI_REAL_HLS_FILE`): a 2 h 15 min 1080p H.264 film, a same-host
  CPU worker stand-in (libx264 veryfast, 8 threads, heartbeat every 3.3 s). Budget 8 s from request to segment.
  Measured 24 Nov 2026: start 0.3 s, next 0.4 s; far seeks to 700, back to 150, to 1340 and to 1000 took 3.7, 2.7,
  3.3 and 3.2 s (most of it waiting for the next heartbeat to carry `restartAt`); every far seek restarted the job
  once, and the restarted segment's timestamps sit where the playlist puts it (`-output_ts_offset`; since W3.10 also
  under the first run's `init.mp4`, which a player keeps: `movflags=+frag_discont`).

## Playback settings (W14.2)

`GET/PUT /api/v1/me/playback-settings` and the MCP tool `playback_settings`: one row per person (`playback_setting`, no
row = defaults), saved on the account so every app reads the same. Fields: `intro`, `recap`, `credits` (`off`,
`button`, `auto`, `auto-not-first` = automatic except in episode 1), `autoplayNextSeconds` (0 off, 5, 10, 20; default
10) and `stillWatchingAfter` (0 never, 2, 3, 5; default 3). PUT takes any subset. The server only stores them: the
players act on them (`skipAction(mode, episodeNumber)` is the shared decision for a marker). The web app's page is
Settings → Playback; the TV app (W14.3) reads the same route. The board's subtitle-style rows and the
hard-of-hearing switch are left out on purpose.
