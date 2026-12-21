# Downloads

`video.downloads` (needs `core.identity`, `core.access`, `core.jobs`, `core.workers`, `core.events`, `video.catalog`,
`video.state`, `video.playback`). **Builder: W5.5** (with the app screens in `apps/app/` and the `prepare` output in
`protocols/transcode` and `workers/transcode`). Architecture §13. Contract: `packages/contract/video/downloads.ts`.
Written from RFC 9110 (ranges).

A person picks a movie, an episode or a season, a **preset** and languages; the server prepares one MP4 (or hands
out the file itself), the app downloads it with range requests, keeps the title's screens and art, and plays it
offline with audio switching and subtitles. Play state made offline is sent later; the newer write wins.

## Presets (fixed, no setting)

| Preset | Video | Audio, per language | Offered when |
|---|---|---|---|
| `original` | the untouched file, sent as is (no job, no remux) | as in the file | always |
| `lower` | H.264 at the version's own lines: 16 Mbit/s above 1440, 8 above 800, 3 above 576, else 1.2; never above the source's own bitrate less its sound | AAC stereo 192 kbit/s, at most half the source's bitrate per track | it saves a quarter of the bitrate or more, or the picture is not H.264 8-bit SDR progressive and has 720 lines or fewer (an AVI's MPEG-4 Part 2 a phone may not play, with no HD to re-encode it) |
| `hd` | H.264, at most 720 lines, 3 Mbit/s, never above the source's own bitrate less its sound | AAC stereo 160 kbit/s | the version has more than 720 lines |
| `sd` | H.264, at most 480 lines, 1.2 Mbit/s, never above the source's own bitrate less its sound | AAC stereo 128 kbit/s | the version has more than 480 lines |

H.264 and AAC because every offline player has them (web included); HDR is tone-mapped like a live transcode.
The video is **copied** when the version already fits: H.264, 8-bit SDR, at most the preset's lines and its
bitrate (the stream's, else the container's, which is an upper bound). An audio track is copied when it is already
AAC with at most 2 channels; everything else is encoded. The rules live in the contract (`target`, `offered`,
`encodeTarget`, `estimateBytes`: the file's size for original, else the encoded bitrates over the duration, capped at
the file). No preset is bigger than Original (owner, 13 Dec 2026: `lower`, then `hd` and `sd`): the
probe names no bitrate per stream, so the source's whole bitrate is the budget, each audio track takes at most half
its share and the video the rest, each at most its fixed target (Pingu's 1293 kbit/s AVI: 1101 + 192).
`GET /api/v1/downloads/options?items=…` (`getDownloadOptions`) answers the presets offered for the items (for at
least one of them), in this order, with their estimated size summed over the items; the app's quality choice lists
exactly those (APP-68, owner, 1 Dec 2026). It also answers `subtitles`, the languages of the items' text subtitles
(image subtitles never go with a download), which the app's subtitle choice lists.

## Asking

`POST /api/v1/downloads` (`createDownloads`) needs the `download` flag (core/access; else `403
download.not-allowed`) and that the caller can see every item (`catalog.viewer`; else 404 as everywhere). Per item:

1. The copy: `copyId` (one item only), else `state.defaults` (the player screen's choice).
2. The version: the copy's best one (as the player screen orders them).
3. Audio: for each asked language, the copy's first track in that language that is not commentary (packages/lang
   rules); languages the version lacks are skipped; none left → `422 download.no-audio`. `original` ignores the
   list (the file carries its own tracks).
4. Subtitles: for each asked language, the version's text track (forced and hearing-impaired variants follow the
   person's subtitle choice, packages/lang); image subtitles are skipped (no burn-in offline).
5. The **fingerprint**: SHA-256 of version ID, the file's size and modification time, preset, the audio track
   indexes in order, the subtitle indexes sorted. Downloads with the same fingerprint share one `download_file`,
   across people. Asking again for the same item, preset and languages returns the person's existing download.
6. A new `download_file` queues one `transcode.prepare` job with the `PrepareSpec` (protocols/transcode; dedupe key
   the fingerprint). Its estimate must fit in half the transcode cache (`playback.cacheSize`), else the download
   fails at once with `too-large`. Missing WebVTT files for the asked subtitles queue the version's
   `transcode.subtitles` job as playback does (video.playback, "Text subtitles extracted").

Limits: at most 40 items per ask (a season), at most 100 downloads per person that are not `ready` yet (`409
download.too-many`), at most 4 audio and 4 subtitle languages.

## States

`queued` → `preparing` (the job claimed; `progress` from its heartbeats) → `ready` (the MP4 and the asked WebVTT
files exist) or `failed` (`source-missing`: the file is gone; `prepare-failed`: the job failed for good; `too-large`).
`original` is `ready` at once and never fails (a missing file answers 404 on the file route). Every change emits
`download.changed` (subject `dl_`, audience the person); the app also polls every 5 s while one is not ready.
`queuePosition` counts the queued `transcode.prepare` jobs before this one.

A retry is the same `POST`: a failed `download_file` is queued again.

## Files

- `GET /api/v1/downloads/{dl}/file` (`downloadFile`): the caller must own the download, still have the `download`
  flag and still see the item (else 404: a person who lost a library cannot fetch an earlier download). Ranges per
  RFC 9110 (`Range`, `206`, `416`, `If-Range` against a strong `ETag` from the file's size and modification time),
  `Content-Type: video/mp4` (original: the container's). Each request moves `lastAccessAt`. Session token or cookie,
  as every `/api/v1` route; never a token in the URL.
- `GET /api/v1/downloads/{dl}/subtitles/{n}.vtt` (`downloadSubtitle`): the n-th asked subtitle, same checks.
- `DELETE /api/v1/downloads/{dl}`: the app calls it once the file and subtitles are saved and their sizes match, or
  to cancel. The `download_file` goes when no download holds it (a running job is cancelled).

## Cache and clean-up

Prepared files live in their job's folder in the transcode cache (`$CATODI_CACHE/jobs/<jb>/a<n>/prepared.mp4`) and
count towards `playback.cacheSize`. video.playback's LRU never evicts a folder a `download_file` holds
(`playback.hold(jobId)`, a small hook W5.5 adds there). The daily `downloads.prune` job deletes downloads whose
file was not requested for 7 days (`expiresAt`), then `download_file` rows nobody holds, then their job folders.
Media files are only ever read.

## Data

- `download`: `dl_` ID, person (cascade), item, copy, version, preset, audio track indexes, subtitle indexes with
  their language and forced flag, `download_file` (null for `original`), `createdAt`, `lastAccessAt`.
- `download_file`: fingerprint (primary key), version, preset, the `PrepareSpec`, job ID, state, error, size,
  estimate, `createdAt`, `readyAt`.

## The app (W5.5, `apps/app/`)

- **Picking:** on a title or season, "Download" (only with the `download` flag) opens a sheet: the offered presets with
  their estimated sizes,
  audio languages (default: the profile's audio languages plus the original language), subtitles (default: the
  profile's subtitle choice, from the languages `options` answers). A season asks once with its episodes' item IDs;
  an episode's menu has "Download this episode", the same sheet for that episode only.
- **Downloading:** native apps use the platform's background downloader with `Authorization: Bearer ctk_s_…` and
  resume with `Range` plus `If-Range`; a `200` instead of `206` means the file changed: start over. The web build
  stores files in the origin private file system (OPFS) with `fetch` ranges and plays them from a `File` URL; a
  service worker keeps the app shell so the app opens offline. After the file, the app saves the title and player
  screens (`/api/v1/screens/title/{ti}`, `/api/v1/screens/player/{it}`) and their images, checks sizes, then deletes
  the server-side download. A download cancelled while its last pieces come stays gone, files included (`broughtIn`).
- **Offline:** without the server the app opens on Downloads (list, detail pages from the saved screens) and plays
  from the device: audio tracks of the MP4 and the WebVTT files as side-loaded text tracks. Audio switching needs
  the player's track API: native players have it, browsers mostly do not (`audioTracks` is Safari-only), so on the
  web build the sheet takes one audio language per download.
- **Whose:** a download on the device, one asked for and a play queued offline belong to the profile that made them
  (`ours`): another profile neither sees nor plays them, and its plays go out only from its own session. Records of
  1.0.0 name no profile: they show on the person's grown-up profiles, never on a kids one, and their queued plays go
  out under the active grown-up profile. Offline without a session the list shows everyone's on this server, unless a
  kids profile was in last on this device: then only its own.
- **Where it starts:** the page's button and the player start where the download was last played on this device
  (`position` on its record), at 0 once watched to the end. When the server answers within 2 s, the newer of its place
  and the device's wins (`playStart`). A place under a minute replaces no longer one, as on the server.
- **Offline play state:** each pause, stop, seek and every 30 s overwrite the item's queued entry
  `{ positionMs, at, watched }`; `at` is the device clock plus the offset measured from the server's `Date` header
  at download time. Back online the queue is sent oldest first with `PUT /api/v1/me/play-states/{it}` and its `at`
  (video.state keeps the newer write: a position made later on another device wins). A position saved while the queue
  is being sent stays (`playStore`; the merge is `afterFlush`, packages/account, shared with Music). A `404` drops the entry. No
  playback session is opened for offline play.

- **The button** (APP-68): idle → the quality sheet; then preparing (the server's percentage) → downloading (the
  device's percentage, live) → Downloaded, which opens Downloads. A tap while it runs opens Pause / Resume / Retry
  and Cancel. Paused and failed are kept on the device's records (`paused`, `error`), so the state survives leaving
  the page and restarting the app; the runner leaves them until Resume or Retry. A stopped native transfer keeps
  its part: Android resumes with `Range` and `If-Range`, iOS starts over. A download the server no longer has
  (pruned) fails with `download.not-found`. Server-side failures stay on their `transcode.prepare` job (admin jobs
  page, the `jobs` MCP tool); playback reports need a playback session, so a download has none.

## Routes and tools

Only the person's own routes (above, plus `getDownloadOptions`); no admin routes. The queue shows on the admin jobs page like any
`transcode.prepare` job. No MCP tool: an agent cannot hold a file offline; `jobs` covers the admin view.

## Errors

`download.not-allowed` 403, `download.not-found` 404 (also another person's), `download.no-audio` 422, `playback.no-space` 503 (the disk is too full for another conversion),
`download.too-many` 409, `download.not-ready` 409 (file or subtitle of a download that is not `ready`).

## As built (W5.5)

- `downloads.ts` holds the rules (tracks, fingerprint, copy rule, `PrepareSpec`, states, ranges, prune), `index.ts`
  the module. States live on the `download_file` row and follow its job: the module's `job.*` hook (and every read)
  refreshes them and emits `download.changed`. A prepared file is `ready` once its job is `done`, `prepared.mp4` is
  in the attempt's folder and every asked subtitle is extracted (video.playback `subtitleFiles`).
- `playback.hold(fn)`: video.playback asks `fn` at every eviction; downloads answers the jobs of every
  `download_file`. Extracted subtitles are not held: an evicted extraction is queued again and the subtitle route
  answers `409 download.not-ready` meanwhile (the app retries at its next tick).
- `original`: ready at once; its subtitles come from the same extraction (409 until it ran). The app offers it on
  every device (the `decide()` check before showing it is not built yet, APP-22 in docs/handoff.md).
- Commentary tracks are told by their title tag (`comment`, `Kommentar`, `commento`); packages/lang has no rule yet.
- The app's sheet defaults its sound to the picked copy's language plus the original language (one on the web) and
  its subtitles to none; the profile's languages are not on the title screen.
- App: `src/downloads.tsx` (records, sheet, runner, queue), `src/offline.ts` (pure parts), `src/device.ts` /
  `src/device.web.ts` (files), `src/offline-player.tsx` (the page at `/downloads?dl=…`, the full-screen player at
  `/downloads/play?dl=…`, which keeps it reachable offline), `public/sw.js` (the shell: network first, cache when offline; never
  `/api`, `/s/`). The runner only brings downloads asked on this device (another phone of the same person leaves
  them alone). Native downloads use the platform's download task with `Authorization: Bearer`; a stopped one
  goes on with `Range`/`If-Range` on Android and starts over on iOS (APP-68).

## Tests (W5.5)

The fingerprint (index order of subtitles does not matter, audio order does, a replaced file gives a new one); two
people share one file and deleting one keeps it for the other; the copy rule (copied when it fits, encoded when
HDR, 10-bit, too tall or too fast); `PrepareSpec` from a probe; ranges (`206`, `416`, `If-Range` with a stale ETag
gives `200`); access re-checked (flag off, library removed: 404); prune after 7 days and the cache hold; season
asks; the web build plays a downloaded fixture offline with a second audio track and a subtitle (Chromium, the
service worker, OPFS); the queued play state syncs and an older queued write loses to a newer server one.

Where: `products/video/downloads/downloads.test.ts` (server rules on Postgres and the real queue),
`workers/transcode/argv.test.ts` and `jobs.test.ts` (the prepare argv and a real ffmpeg run with two sound tracks),
`products/video/playback/playback.test.ts` (the hold), `apps/app/src/offline.test.ts` (ranges, clock offset, the
queue: oldest first, 404 drops, a failure or 401 keeps), `video.state`'s tests (an older `at` loses), and
`apps/app/e2e/offline.ts` (`bun run e2e:offline` after `export:web`): ask, prepare, OPFS, offline reload onto
Downloads from the service worker, play with the second sound track and the subtitle line, the queued write synced
with its offline time. Passed 25 Nov 2026.
