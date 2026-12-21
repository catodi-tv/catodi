# music.sync

The offline outbox: `POST /api/v1/music/sync/outbox { items[] }` (at most 200), in the order they happened on the
phone. Needs `core.db`, `core.identity`, `music.queue`. Table: `music_sync_receipt`. Queue changes made offline are not here: the app replays them as ordinary queue ops, whose
resend memory applies.

- **Plays** go to music.queue's listen writer: once per play id (`duplicate` on a resend), never in the future,
  `rejected` (`music.track-not-found`) for a track the profile may not play.
- **Taste changes** (favourite, dislike, rating) are music.taste's (W7.3), which hands its rule in with
  `sync.useTaste((me, item) => (tx) => { status, code })` at start (profile and library are read before the
  transaction, which uses its own connection only: ten at once would otherwise wait for each other); the rule there: the change made last wins by the time
  it was made, a tie keeps the server's. Each is applied with its receipt in one transaction, so a resend answers
  `duplicate` and a crash applies nothing. `at` is clamped to the server clock.
- Until music.taste has started, a batch with a taste item answers `503 music.sync-unavailable` and applies nothing:
  the phone keeps the whole batch for later. music.taste needs music.sync and registers at its start, so in the
  composed server this only shows in a partial composition.
- The Music app's outbox (`apps/music/src/outbox-core.ts`, rules in `packages/account/outbox.ts`) sends a queued
  heart or dislike as one taste item with the time it was made and an `opId` minted when it was queued.
  Entries are kept per server, person and profile (`scopeOf`; none selected counts as `first`): a session sends only
  its own profile's, so a kids profile's offline hearts and listens never land on the grown-up's profile, nor the
  other way round. The server applies them as the sending session's profile.
- One result per item, in order: `applied`, `duplicate`, `stale` or `rejected`. The phone drops every item that got
  one.

No settings, no MCP tools. Tests: `sync.test.ts`.
