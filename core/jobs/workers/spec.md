# Workers

`core.workers` (needs `core.db`, `core.events`, `core.jobs`): the server side of the transcode worker protocol
(`protocols/transcode/spec.md`) under `/api/v1/workers/*`, on the `core/jobs` queue. Code: `index.ts`, tables in
`schema.ts`, tests in `workers.test.ts` (and the end-to-end test in `servers/catodi/worker.test.ts`).

## Job kinds

The module declares `transcode.live`, `.prepare`, `.trickplay`, `.probe`, `.keyframes`, `.fingerprint` and `.selftest` without a
`run`, so the server never runs them and workers claim them. Concurrency is not capped per kind (each worker claims
only while it has free units); the lease is 10 s for `live`, 60 s for the others. A queued payload must parse as a
`JobSpec`; one that does not fails at claim time as `transcode.bad-spec`.

## Tokens

Workers hold `ctk_w_` tokens (docs/specs/ids.md §6); only the SHA-256 is stored (`worker_token`).

- **Device-code enrolment** (stub of the M3 flow): a worker with no token asks for an enrolment and logs the
  8-digit code (`1234 5678`). An admin approves it on the app's Workers page or with the MCP tool `worker_enrol`.
  The worker's next poll gets its token once; the enrolment row is then gone. Codes live 10 minutes; at most 20
  wait at once (more: `429 worker.too-many-enrolments`), so the open endpoint cannot fill the table.
- **Same-host join token**: at start the server makes `$CATODI_DATA/worker-join-token` (mode 0600) once and records
  its hash. Every start also writes a copy to `$CATODI_CACHE/worker-join-token`, moved into place (the worker can write
  that folder, so the server never reads the copy nor follows a link there); the cache LRU touches only `jobs/` and
  `analysis/`. A worker container that mounts the cache volume uses it without enrolment, and needs no data volume: the
  server's keys and backups are there. The copy in the data folder stays the original, and compose files from 1.0.0
  (both volumes mounted) work whichever container is updated first. A cache folder that cannot be written is a warning. Only a worker
  holding that token may register as `sameHost`; it then writes outputs into the shared cache volume instead of
  uploading them.

## Registration and claims

`POST /api/v1/workers` checks the protocol number (exact match), then records the worker by token and name: the
same name re-registers under the same `wk_` ID, so one token can hold one worker per render node. Without a name
match, a row on the same token with the same render node (`capabilities.device`, or none for both) is taken over
and renamed, but only when that row went quiet (not seen for two long polls, and no poll open for it): a recreated
container gets a new hostname and so a new name, and would otherwise add a row each deploy (one same-host token,
which cannot be revoked). A live worker on the same token and node is another worker and gets its own row. A container
recreated within seconds comes before its old row went quiet, so it gets a new one: at its claims every same-host row
that has been quiet for two long polls and was last seen before this worker first registered is dropped, with its
pinned self-test. Rows of workers an admin enrolled are never dropped. After every registration the function set with
`onRegistered(fn)` runs (`video.playback`: files that failed as `probe.file-not-found` are read again). A claim long-polls
up to 25 s: it tries `jobs.claim` with `by: <wk>`, then waits for a `job.queued` event or one second, until the
deadline or the client goes away. `freeUnits: 0` answers 204 at once. A poll the client gave up on (the worker
aborts it when a freed slot changes what it asks for, and asks again at once) claims nothing more. A job it claimed
in that instant waits up to a second for the worker's next poll and goes to it as **the same attempt** when that poll
asks for its kind with a free unit (`worker claim handed to the next poll`); otherwise it is given back
(`jobs.release`, free; logged as `worker claim released` with the reason: `the next poll asks for other kinds` or
`no next poll`). Staging (566fc57 live and prepare; 27 Nov trickplay, keyframes-scan and fingerprint) logged every
such job as attempt 2: a release keeps the budget but grows the number. A worker has one poll open: a new one ends the
one before it and waits until that one handed over or gave back what it claimed, so the new poll's `holding` never
finds that job lost (handed back as a new attempt, or failed as `job.lost` on its last one). `jobs.claim` logs every
running job it claims again (`job claimed again`, reason `lease-expired` or `lost by its claimer`) and every job it
fails that way.

`transcode.repack` (a disc image, video.health) goes to same-host workers only, whatever a worker's kinds say, and has
the priority `BACKGROUND`: no worker claims it while someone plays.

Every attempt call checks that the token owns the worker (`404 worker.not-found` otherwise) and that the worker
holds that attempt (`409 job.attempt-stale` otherwise, also for an upload). A killed worker simply stops
heartbeating: after the lease the job is claimed again as a new attempt, and anything the old attempt still sends
gets 409.

## Sources

A worker on the server's host reads the files where the server does. Any other worker gets a `url` with every source of
the job it claims (`/s/<mac>/job/<jb>/<a>/<n>.<ext>`, byte ranges), so it needs no access to the media folders. The
signature is an HMAC with the worker's stored token hash over the job, the attempt and the file's number: it opens that
one file, only while that worker holds the attempt, and ends when the worker is revoked (`404` otherwise). A `.sub` is
answered next to its `.idx`.

## Outputs and captures

Uploads are written to `$CATODI_CACHE/jobs/<jb>/a<n>/<name>` (one folder per attempt, so a stale attempt never
mixes into the live one). Captures sent with `fail` or `complete` are stored in `job_capture` (one row per job and
attempt, deleted with the job) after `redactCapture`: every `ctk_*` token is masked with the log's masker and
every `/s/<token>` path becomes `/s/…`. A `probe` result must parse as `ProbeResult`; it is stored as the job's
`result`.

## Admin routes and MCP tools

Behind the admin gate; approvals and revocations write `worker.approved` and `worker.revoked` (subject the `wk_`)
in the same transaction, with the admin's `us_` or the agent's `ag_` as actor.

- `GET /api/v1/workers` (`listWorkers`; tool `workers`, `admin.read`): registered workers with their capabilities
  and last-seen time (`stale` after 5 quiet minutes, because a restart leaves the old row behind; the list drops a
  worker after a day), `parallel` (the self-tuned attempts per kind from its newest claim, kept in memory, so absent
  until its first claim after a server restart; the page shows it as "Analysis at once"), and the waiting enrolments
  with their codes and names.
- `POST /api/v1/workers/enrolments/approve` `{ userCode }` (`approveWorkerEnrolment`; tool `worker_enrol`,
  `admin.write`): approves a waiting code; `404 worker.enrolment-not-found` when none is waiting. The page shows
  the code next to the worker's name so the admin compares it with the worker's log.
- `DELETE /api/v1/workers/{wk}` (`revokeWorker`; tool `worker_revoke`, `admin.write`): deletes the worker's token
  and so every worker on it (cascade); their next call is `401`. The same-host worker is refused with
  `409 worker.same-host`: its token lives with the server and comes back at the next start.
- App: `apps/app/app/admin/workers.tsx` (Admin → Workers).

## M3 (built in W3.3)

Protocol version 1 is final (`protocols/transcode/spec.md`). The server side lives here, built with the worker in
W3.3; W3.4 plugs playback in through `steer`.

- **Results.** `complete` parses each kind's result: `ProbeResult`, `TrickplayResult`, `SubtitlesResult`,
  `SelftestResult` (`400 server.invalid-input` otherwise), stored as the job's result as for probes today.
- **Heartbeat body.** A `capture` in a heartbeat is stored like one from `complete` (same row per job and attempt,
  replaced by a later one). `lastSegment` is handed to the steer function.
- **`steer`.** The handle gains `steer(fn)`: one function, set once at start by `video.playback`, called on every
  heartbeat of a `transcode.live` attempt (a cancelled one too) with `{ jobId, attempt, lastSegment, progress,
  captured }` (`captured`: this beat carried a capture, stored first) and returning
  `{ throttle?, restartAt?, capture?, cancel? }`, merged into the answer (`cancel` from the queue wins). Without a
  steer function the answer is the lease and cancel only. Built in W3.4 (synchronous: playback keeps its steering
  state in memory), together with storing a heartbeat's capture. A cancel answer with `capture: true` (or one asked
  for earlier and not sent yet) makes the worker send one more heartbeat with the capture before it stops (PLAY-5).
- **Uploads land whole.** An upload is written to `.<name>.part` and renamed, so the HLS origin may serve any output
  that exists (a same-host worker gets the same from ffmpeg's `temp_file` HLS flag).
- **Self-test.** At registration, and when the worker's version, `ffmpeg` or `driver` changed since its last one, the
  server queues one `transcode.selftest` job for that worker with every case; the Dolby Vision cases get a library
  file as `source` from the function the product set with `selftestSources(fn)` (`video.playback`, W4.0) and skip
  without one (no such file in the library yet; the nightly run tries again), only for a worker that lists the `selftest` kind. The job's dedupe key is
  the worker's ID and the kind is claimed `pinned` (core/jobs), so only that worker takes it. Again every 24 h for
  every worker seen in the last day (job kind `workers.selftest-nightly`, run in the server). The result is kept per
  worker (`worker_selftest`: worker, at, `SelftestResult`); the newest replaces the older, and `selftests()` lists
  them with the worker's name. `tonemap` in the stored capabilities is re-derived from the newest passed cases
  (`hdr10-4k` → `hdr10`, `hlg` → `hlg`, `dv-5` → `dv`), at registration and at every result, never trusted as
  sent.
- **Capacity.** A worker claims only while `freeUnits` covers the job (1 unit per job in M3); with a `sessionCap`
  the server hands it no more live or prepare jobs than the cap (running attempts with a live lease). Units come
  from the worker's probe (`workers/transcode/spec.md`); no admin override.
- **Fit (PLAY-15).** A worker claims a job that encodes video (live, prepare) only in a codec of its `encode`
  (unprobed: `h264`), and a CPU worker no live job taller than `CPU_MAX_HEIGHT` (1080): with a GPU and a CPU worker,
  a 4K live job waits for the GPU one. A live job that tone-maps goes only to a worker with that HDR kind in its proven
  `tonemap` (a CPU worker does no Dolby Vision 5); a worker without a proven list yet is not held back, and a prepare
  is not filtered (nothing checked that some worker does it). Copied video and other kinds fit every worker. A worker's own lost job (a
  restart) comes back to it whatever its new capabilities: after a fast probe (h264 only) it still runs its HEVC job.
- **Captures for reports.** `captures(jobIds)` already returns redacted captures; `video.reports` reads them.

## Not yet

- Denying a waiting enrolment (it expires after 10 minutes).
- The nightly self-test runs every 24 h from the server's first start, not at 04:00 (core/jobs has periods, not
  times of day).
