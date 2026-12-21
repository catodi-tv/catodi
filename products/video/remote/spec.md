# Play on TV (remote)

`video.remote` (needs `core.db`, `core.events`, `core.audit`, `core.identity`, `video.catalog`). Contract
`packages/contract/video/remote.ts`; tests `remote.test.ts`.

A phone starts a movie or episode on one of its account's TV apps (tv-web on webOS and Tizen, the Android TV build of
the app) and then works as a simple remote: play/pause, seek, stop, and the TV's position. Volume stays on the TV.
No casting protocol: the TV app plays with its own session, profile and device profile, exactly as its own Play.

## Channel

A long poll, because TVs hold no SSE (apps/tv-web spec) and a plain `fetch` works on Chromium 79, through every
proxy, with no new dependency.

- `GET /api/v1/remote/wait?since=n` (TV): the commands after `n`, or held open up to 25 s while there are none. The
  answer's `since` goes into the next call. A `since` ahead of the server (it restarted) starts over at 0. The first
  call leaves `since` out: it answers at once with the TV's current position and no commands, so a restarted listener
  never replays a command an earlier one already played. **Live progress:** a `play-state.updated` (video.state,
  throttled to one per item per 30 s while playing) answers the waits of the person's other TVs at once with
  `stale: true` (kept for the next wait when none is held), never the TV whose session played (`data.origin`). The
  TV then revalidates its open screens.
- `PUT /api/v1/remote/state` (TV): `{ itemId, positionMs, durationMs, paused }` every 2 s while it plays, and once
  with `itemId: null` when it stops.
- `GET /api/v1/remote/tvs` (phone): the account's TVs that are on, with their last state. The phone's remote screen
  reads it every second.
- `POST /api/v1/remote/commands` (phone): `{ deviceId, command }`, command `play` (item, optional copy), `pause`,
  `resume`, `seek` (`byMs`), `stop`.

A device is "a TV that is on" while it holds a wait or waited in the last 40 s: only TV apps call it, so no platform
list is needed and a browser-hosted tv-web counts too. Queues, states and throttles live in memory (one server
process); a restart drops them, TVs wait again at once.

## Security

- Every route needs a session (`requireMe`). A command is accepted only for a TV of the caller's account (person, any
  profile) that is on; another account's TV answers `remote.tv-not-found` like no TV at all.
- Before queueing, the TV's session is read again (`meBySession`): signed out, revoked or another account's is
  `remote.tv-not-found` and leaves the list.
- `play` checks the item with the TV's active profile's viewer (libraries, kids age): `remote.not-allowed` otherwise.
  The TV then starts its own playback session, which checks again.
- 60 commands a minute per sending device (or agent token): `remote.throttled`.
- Each accepted `play` writes the activity `remote.played` (actor the person or agent, subject the TV's device,
  param the item).
- A command not collected within 30 s is dropped, so a TV coming back later never plays a stale one.

## The TV

The player opens the item at the TV profile's resume point without the resume question, with the phone's picked copy
when it sent one, and shows "Started from <phone>". A new remote `play` replaces what plays (no confirm step). Pause,
resume, seek and stop act on the open player; outside the player they do nothing.

## The phone

"Play on TV" (the cast icon) on the title page and in the player opens a sheet with the TVs that are on; picking one
sends `play` with the same item the Play button would play (`playTarget` rules) and opens the remote screen: title,
position / duration, −30 s, −10 s, play/pause, +10 s, +30 s, stop. From the player, the phone's own playback stops.

## MCP

`playback_remote` (scope `watch`): `list`, `play` (item), `pause`, `resume`, `stop` on the token owner's TVs. The TV's
toast then says "Started remotely".
