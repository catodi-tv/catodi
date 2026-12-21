# music.guest

The shared queue (MU-6, the owner's answers SQ-1..14, 5 Dec 2026): a person shares **what they play** with a link; guests
open it in a browser, without an account, and listen along in sync. Needs `core.share`, `core.access`,
`music.library`, `music.lyrics`, `music.queue`, `music.stream`. No table of its own: the link is core.share's
`share_link` row, what plays is the sharing profile's `music_queue` row (`share_link.profile_id`; null: the
person's first profile, as for an agent or a session with none selected). A kids profile of the same person has its own
queue, never the shared one (owner, 5 Dec 2026). Contract: `packages/contract/music/guest.ts`.

## The link

- Made and revoked with core.share's routes and tools (`createShareLink {}`, `share_links`, `shares_admin`;
  core/share/spec.md "Guest links"): the URL's long random token is the only capability. On Catodi Music every link
  shares the sharer's queue, so the input takes no IDs; the row keeps `name: "Queue"` and no copy, item or title.
  Same limits as video: 1 to 30 days (default 7), never on a kids profile, 20 active links per person. `singleUse`
  has no effect here (a queue link is never marked used).
- This module is core.share's hook (`useTarget`): `describe` names the queue, `playable` says no once the sharer is
  **away**: the link is older than 4 hours (`AWAY_MS`) and the queue has not played for 4 hours (no queue, or paused
  and unchanged since). Every guest call is then `share.not-found`, and the job `music.guest-sweep` (every 15 min)
  revokes such links (actor `system`), so they leave the sharer's and the admins' lists too.
- **Stop sharing** in the app is the revoke; the next guest call is refused, so the guest's page stops within one poll.

## The guest's calls (public paths, the token is the capability)

Every call checks the link (core.share `check`: mac, row, expiry, sharer enabled, not away), then counts the
listener, then reads the sharing profile's queue (`music.queue` `shared`: the item playing, up to 3 after it, `playing`, the
position settled to now). Each names `listener`, a random ID the page makes per tab.

| Route | Does |
|---|---|
| `GET /api/v1/music/guest/{token}` | `sharedBy` (first name), `expiresAt`, `now`, `playing`, `positionMs` (never past the track's end), `track` and `next` (3): id, queue item, title, main artists, album, length, cover |
| `POST …/streams` (StreamInput) | the same answer POST /streams gives the sharer (same `decide`, the sharer's levelling) for the track playing or up next, signed to end no later than the link and 5 min after the track (`GUEST_SLACK_MS`); any other track `share.not-found` |
| `GET …/lyrics` | the playing track's lyrics; `lyrics.not-found` |
| `GET …/live` | server-sent events (outside the OpenAPI contract, like `/api/v1/events`): `change` when the sharing profile's playback or queue changes (core.events, in process; the same person's other profiles do not count), `end` once the link stops working (a revoke at once, expiry or away within `LIVE_CHECK_MS`, 20 s), then it closes. Keeps its listener counted; one stream per listener (a second replaces the first) |

- **What a guest may hear** is what the sharer may play, as a grown-up (their libraries, no kids filter: SQ-14).
  Podcast episodes in the queue are skipped for guests (they are the sharer's own subscriptions).
- **Guests only listen** (SQ-2, SQ-4): no adding, voting, skipping or seeking; their own pause is local.
- **No listens, no scrobbles** (SQ-9): the guest's calls write nothing.
- **Quality** (SQ-10): the sharer's web player's stream, the original; the page asks for the existing transcode
  (`format: opus`, or `aac` where Opus does not play) only when the browser cannot play the original's type.
- **Limits:** at most 10 listeners at once per link (`MAX_LISTENERS`; a listener counts 30 s after its last call;
  the 11th gets `409 music.share-full`); 300 guest calls a minute per link (`PER_MINUTE`, per process:
  `429 share.slow-down`; counted only for a token whose MAC holds, so random tokens cannot reset it); every stream URL also counts against music.stream's per-address limit.

Errors: `music.share-full` 409, plus core.share's `share.not-found`, `share.expired`, `share.slow-down`. No settings.
MCP: the links are core.share's `share_links` and `shares_admin`; nothing here an admin runs.

## The guest page

`/g/{token}` in the Music web app (`apps/music/app/g/[token].tsx`; servers/music serves it): no sign-in, no app
chrome. It opens `…/live` and asks the guest call again on each `change`, so a skip, pause or seek is heard within
about a second; it also polls every 5 s as the fallback (every 15 s while the server is out of reach or says slow down, with a
notice); a refusal (Stop sharing, expiry, away, full) ends the page with its message and stops the audio. After
**Listen along** (a tap, for the browser's autoplay rule; the tap itself starts the `<audio>` once for iOS) its own
`<audio>` plays the stream at the sharer's moment and follows track changes, pauses and seeks: further than 2 s
apart, an original seeks and a transcode loads again from the moment (`?t=`) (`apps/music/src/guest.ts`). Shows the
cover, title, artist and album, "<name> shares what they play", "Paused by <name>", up next, the lyrics on demand
and until when the link works.

## Tests

`guest.test.ts` (fakes, injected clock): the view, the listener cap, which tracks stream, the rate limit, away.
`servers/music/share.test.ts` (the composed server on the fixture library): making a link (was a 500 before MU-6),
the view while the sharer plays, streams, the 10-listener cap, no listens, revoke. `apps/music/src/guest.test.ts`:
the guest player's steps.
