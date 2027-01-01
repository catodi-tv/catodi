# music.queue

One profile's queue, where its playback is, which of the person's devices are here for it, remote control and listens. Needs `core.db`,
`core.events`, `core.identity`, `core.profiles`, `music.stream`. Tables: `music_queue` (one row per profile), `music_play` (one row per
listen; `music.discover`, W7.3, reads it for history, charts and mixes).

No websocket per device: every change is an HTTP call and every device of the person hears of it
on core's event stream (`GET /api/v1/events?topics=me`, architecture §9), which re-checks the session and closes
on revocation. Events are thin; the app refetches `GET /api/v1/music/queue`. With `?have=<version>` the answer's
`queue` is null unless the server's is newer (a place reported every 10 s fetched 5000 items each time).

## Rules

- **Per profile** (owner, 5 Dec 2026). The queue, where playback is, presence and remote control belong to the
  session's profile; a session with no profile selected uses the person's first (grown-up) one, as core/profiles
  says. Two profiles of one person (Anna and her kids profile) have separate queues and now playing: a kids profile
  never sees, takes over or plays the grown-up's queue. A device is here for one profile at a time (the one it last
  called with). Every event carries `data.profile` (and `firstProfile`), so only that profile's sessions get it
  (core/kernel/events "Profile"); `audience` stays the person. The snapshot names its `profileId`.
- **The server is the authority.** Ops (`replace`, `insert`, `remove`, `move`, `order`, `setCurrent`, `setModes`) are
  applied in the order they arrive with `applyQueueOp` (`ops.ts`, the same rule the app runs), numbered (`version`)
  and announced as `music-queue.changed { version, deviceId }`. A refused op leaves the queue (`applied: false`); the
  app refetches. The row is locked for the op, so two devices editing at once converge.
- **Items.** Each names its track, origin (`user`: queued by hand, `context`: the album or list, `autoplay`: similar songs
  the playing device added once the rest was nearly over, `apps/music/spec.md` "Keep playing"; after the current item
  they stay in this order), place in the context's unshuffled order (`index`) and, set by the app,
  `heard` (counted as a listen in this play session; the app's shuffle leaves it out). The server keeps both as
  sent; shuffling is the app's rule (`apps/music/src/queue.ts`), sent up as `replace`. `setCurrent` takes the keys
  `heard` since, so the next song is one small op. At most 5000 items.
- **Exactly once.** The newest op ids are kept per device (500 each, 2 000 in all): a resend after a lost answer gets
  its first version back and changes nothing.
- **Protocol.** Every op names `protocol: 1`; another answers `music.queue-protocol`.
- **Presence.** `PUT …/queue/presence` every 30 s while the player is open; a device is here for 75 s after its last
  call (any queue call counts). Names come from the person's sessions in core/identity, so a revoked session is gone; each
  device carries when its session signed in (`signedInAt`), so two of one name can be told apart.
  A new device is announced as `music-devices.changed`.
- **Playback.** Only the active device reports where it is (`PUT …/queue/playback`; another gets
  `music.not-active-device`), on play, pause, seek, a track change, when the sound starts (a new track reports while it still loads) and every 10 s. `POST …/queue/take-over` makes this
  session (or one of the person's present devices) active; a device that is not here cannot be made active and the
  answer is where playback still is. The position is settled for the time gone, at most 15 s past the last report.
  Changes are `music-playback.changed`.
- **Now playing.** `active()` lists every profile whose active device is here (person and profile), with the current track and the settled
  position; music.rooms joins it with the casts for the admins' sessions (`rooms/spec.md` "Sessions").
- **Shared queue.** `shared(personId, profileId, ahead)` (music.guest, MU-6; null profile: the first): the item playing, up to `ahead` after it,
  `playing`, the position settled to now and when the row last changed; no presence, no device.
- **Remote control.** `POST …/queue/commands` (`play`, `pause`, `next`, `previous`, `seek`, `output`) is an event `music-command.sent`
  with the command, subject the active device, audience the person, for the profile.
- **Listens.** `PUT /api/v1/music/plays/{id}`: one listen per client id (a resend changes nothing), never in the
  future (clamped to the server clock), dropped when the profile may not play the track. Each keeps the session's
  profile (`profile_id`; null, on a session without one, counts for the person's first profile) and gets `seq`, an
  identity that grows in arrival order, so a listen that arrives late (offline, from the outbox) is still past the
  scrobbler's cursor and is scrobbled with its own start time.
- **Sweep, every 30 s.** Quiet devices leave presence; an active device that left while playing is paused where it
  was (and stays active); one whose session was revoked is active no more. Both are checked again under the row lock, so
  a device that takes over meanwhile keeps playing.
- A profile's queue goes with the profile, a person's queues and listens with the person (cascade). Migration
  `0017_queue-per-profile` gave each existing queue to its person's first profile. Memory holds only presence: a restart loses nothing else.

Errors: `music.queue-protocol` 400, `music.not-active-device` 409. No settings, no MCP tools.

## Tests

`ops.test.ts` (the op rule), `queue.test.ts` (Postgres, injected clock): convergence, resend, refusal, protocol,
isolation between people, presence, take-over and settling, now playing, commands, listens, the sweep, restart, cascade.
