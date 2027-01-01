# Jobs

`core.jobs` (needs `core.db`, `core.events`): one Postgres queue for work the server runs itself and work transcode
workers claim (architecture §12). Code: `index.ts`, table in `schema.ts`, tests in `jobs.test.ts`.

## Kinds

A module declares its kinds in `defineModule({ jobs: { "<area>.<name>": JobDef } })`; the registry merges them and
`core.jobs` reads them from `ctx.jobs`. A kind nobody declared cannot be queued.

| Field | Default | Meaning |
|---|---|---|
| `run(payload, ctx)` | none | Runs the attempt in the server. Without it, workers claim the kind (W0.10). |
| `concurrency` | 1 | Running attempts of the kind at once, across every process and worker. `Infinity`: no cap. |
| `leaseMs` | 60 000 | How long a claim lives without a heartbeat (live transcodes: 10 000). |
| `maxAttempts` | 3 | Attempts before the job fails for good. |
| `everyMs` | none | A schedule: the kind is queued on its own every period. |
| `priority` | 1 | Claim order across kinds: a lower number first, whatever the age. Worker kinds (W8b.2): `live` 0 (someone watches), `probe`, `subtitles`, `selftest` 1, `keyframes`, `trickplay`, `fingerprint`, `prepare` 2, `keyframes-scan` 5, so a scan's quick probes never wait behind the slow jobs and a stream never waits behind a scan. A job may carry its own `priority` (`enqueue(…, { priority })`, the `job.priority` column), which wins over its kind's: video's bulk analysis is ordered by what people see (products/video/playback/order.ts). |

These are code, not settings: no household changes them.

## Lifecycle

`queued → running → done | failed | cancelled`, with `running → queued` on a retryable failure.

- **Enqueue** `enqueue(kind, payload, { dedupeKey?, runAt?, tx? })`. With `tx` the job commits or rolls back with
  the caller's change. With a `dedupeKey`, a queued or running job of the same kind and key is returned
  (`created: false`); a partial unique index makes this hold under races. After that job ends, the key is free.
- **Claim** `claim({ kinds, by })` picks the due job (`run_at <= now`, lowest `priority` first, then oldest) with `FOR UPDATE SKIP LOCKED`,
  so two claimers never get the same job. Kinds with a cap take a per-kind advisory lock first (sorted, and before the events lock, so no deadlock)
  and count running attempts with a live lease before claiming. Every claim starts a new attempt: `attempt + 1`.
  `pinned` kinds are claimed only by the claimer whose ID is the job's dedupe key (a worker's own self-test).
- **Attempts and fencing.** The attempt number is the fencing token. `heartbeat`, `complete` and `fail` name the job
  and the attempt; when the job has moved on (another attempt, or it ended) they get `409 job.attempt-stale`; an
  unknown job is `404 job.not-found`.
- **Leases.** A heartbeat extends the lease by `leaseMs` and may record `{ done, total }` progress. A running job
  whose lease has passed is claimable again (new attempt); one that has used its last attempt fails with
  `job.lease-expired` instead. A claimer that names a job in `holding` (it still runs it) never gets it back and
  never fails it that way: a stall longer than the lease keeps the attempt, and its next heartbeat renews it. A
  claimer that sends `holding` sends all it runs: any other running job claimed by it is one it lost (it gave up on
  the claim's answer, or restarted) and comes back to it at once as a new attempt, not after the lease; one lost on
  its last attempt fails as `job.lost` instead (a job that kills its worker never comes back for ever), also when its
  lease has passed by then (a restart slower than the lease): the claimer knows it lost it.
- **Release** `release(id, attempt)`: an attempt that never reached its claimer (the long poll was aborted while it
  claimed) goes back to `queued` without costing an attempt (`max_attempts` + 1; the number still grows, it fences).
  Three times per job (counted in the server process): after that a release costs the attempt, and one on the last
  attempt fails the job as `job.lost`, so a worker that keeps giving a job back never spins it for ever.
- **Failure.** `fail(id, attempt, { code, retryable })`. Retryable with attempts left: queued again after
  `backoffMs(attempt)` (30 s, doubling, at most 1 h), or at once for `worker.stopping` (its worker restarts: a stream
  someone watches must not wait). Otherwise failed; `error` holds the code (`<area>.<kebab>`,
  anything else is stored as `job.failed`).
- **Cancel** ends a queued or running job. The running attempt learns it from its next heartbeat (`cancel: true`).
- **requeue** queues a done or cancelled job again, due now, optionally with a new payload: its next claim is a new attempt
  with the kind's full retry budget from there (`max_attempts` = attempt + the kind's budget; video.playback: a live job whose ffmpeg reached the end, then the player seeks back, W14.10; one cancelled after 15 min of pause, then resumed).
- **runNow** makes a queued job due now and first of its kind (`run_at` just before the oldest queued one): Play on
  a file not probed yet hurries its probe past a scan's (W8b.2). Ended jobs are deleted after 30 days.

## In-process runner

`start()` is called by the server after every module has started (never by `core.jobs` itself, so a due job always finds its owner running); it ticks every 5 s (schedules, pruning, then `runDue`) and also runs `runDue` right after a `job.queued` or
`job.finished` event commits. `runDue` claims the kinds that have a `run` as `by: "server"` until nothing is due and
runs each attempt with a heartbeat every `leaseMs / 3`. A handler's return value is stored as `result`. A throw fails
the attempt as retryable unless the error has `retryable: false`; its `code`, when it is a string, becomes the error.
A cancelled or lost attempt is aborted (`ctx.signal`). `stop()` (the server's clean stop, core/kernel spec) aborts
running attempts; they fail as retryable `job.interrupted`, whatever they threw, and run again after the backoff. One
that does not end in time keeps its lease and is claimed again when it runs out, as after a crash.

`sourceMoved(tx, from, to)`: core.files renamed or moved a media file; the waiting and running jobs that read it
(`payload.source.path`) read it at its new path, a running one from its next attempt on.

## Schedules

For a kind with `everyMs`, each tick enqueues it with the dedupe key `schedule` and `runAt` = the last scheduled
`runAt` + `everyMs` (or now). The dedupe key keeps exactly one scheduled job open.

## Events

All in the same transaction as the change, audience `admins`, subject the job ID: `job.queued` (`{ kind }`, plus
`attempt` and `error` on a retry), `job.started` (`{ kind, attempt }`), `job.progressed` (`{ done, total }`),
`job.finished` (`{ state, error? }`).

## Admin routes and tools

Behind the admin gate (`core.audit`), so `core.jobs` needs `core.audit`:

- `GET /api/v1/jobs?state` (`listJobs`): without `state` the overview, everything running and of each kind the next
  queued job (`waiting`: how many of its kind queue) and the one that ended last, so five hundred waiting probes never
  hide the nightly backup; with it the newest 100 of that state. A failed job
  is left out (here, in the `jobs` tool and its counts) once a later job with the same kind and dedupe key is done: it
  is no problem any more.
- `POST /api/v1/jobs/{jb}/run-now` (`runJobNow`) and `POST /api/v1/jobs/{jb}/cancel` (`cancelJob`): answer the job
  after the call. A call that changes nothing (run now on a job that is not queued, cancel on an ended one) returns
  the job unchanged; an unknown job is `404 job.not-found`. A change writes `job.run-now` or `job.cancelled` (subject
  the job, actor the admin's `us_` or the agent's `ag_`) in the same transaction. A server kind made due waits for
  the next 5 s tick; workers see it at their next claim.
- MCP: `jobs` (`admin.read`, covers `listJobs`; without arguments counts per kind and state, when each kind runs next
  and the newest failures) and `job_manage` (`admin.write`, `run_now` or `cancel`, covers the
  other two). No tier: both are undoable by running the job again.

The worker calls are in `workers/` (`workers/spec.md`). Tests: `jobs.test.ts` for the queue,
`servers/catodi/admin-jobs.test.ts` for the routes, the tool and the activity entries.
