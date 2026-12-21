# Events

`core.events` (needs `core.db`): the outbox and the SSE hub (architecture §9). Code: `index.ts`, table in
`schema.ts`, tests in `events.test.ts`.

## Outbox

- `events.emit(tx, { type, subject, audience, data? })` writes one `event` row in the caller's transaction. A
  rolled-back transaction leaves no row and wakes nobody.
- `type` is `<resource>.<past tense>` (`request.approved`, `job.progressed`, `session.revoked`). `subject` is the ID
  of what changed. `audience` is `everyone`, `managers`, `admins` or one person's ID. `data` stays thin: clients
  refetch.
- `emit` holds a transaction advisory lock until commit, so rows become visible in ID order and a reader that asks
  for `id > cursor` never skips one. It also sends `NOTIFY catodi_events`, which Postgres delivers only on commit:
  that is the after-commit wake-up of the hub, in this process and any other.
- Rows are kept 48 h (fixed); `prune()` runs hourly.

## Hub and stream

- `GET /api/v1/events?topics=requests,jobs,me` (SSE). `handler(req)` asks the hook set by `authorizeWith(fn)` for a
  `Viewer`; until core/identity sets one, every request gets `401 events.sign-in-required`.
- Frames: `id: <event id>`, `event: <type>`, `data: { type, subject, data, at }`. A comment (`: connected`) opens
  the stream, and `: keep-alive` follows every 25 s.
- `topics` names resources, singular or plural (`requests` = `request.*`); `me` adds events whose audience is the
  viewer. No `topics`: everything. Every event also passes `viewer.can(event)` (core/access decides).
- **Resume.** `Last-Event-ID` (header, or `lastEventId` in the query) replays exactly the rows after it, then the
  live ones, each once and in order. When the outbox no longer holds that ID (older than 48 h, or another
  database), the stream sends `event: reset` with the current ID; the client refetches everything.
- **Origin.** An event whose `data.origin` is the viewer's session (a device's own play progress) is not sent to
  that stream: the device that caused it already knows. The person's other sessions get it.
- **Profile.** An event whose `data.profile` names a profile (`data.firstProfile: true` when it is the person's first)
  reaches only the sessions on that profile; a session with no profile selected counts as the first one
  (`forProfile`, used by core/identity's `can`). Catodi Music's queue is per profile, so a kids profile never hears
  of the grown-up's queue.
- **Revocation.** `session.revoked` whose subject is the viewer's session closes the stream at once. Every 60 s each
  viewer's `recheck()` runs; false or a throw closes the stream.
- `onEvent(fn)` gives in-process listeners every committed event in ID order (core/jobs wakes its runner with it).
