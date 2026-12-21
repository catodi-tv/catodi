# music.rooms

The household's renderers (UPnP/DLNA speakers and TVs), what plays where, the take-over question and the cast URLs a
renderer fetches, and the admins' now playing. Needs `core.db`, `core.events`, `core.audit`, `core.identity`,
`core.settings`, `music.stream`, `music.queue`.
Tables: `music_renderer`, `music_renderer_pref`.

The phones find and control the renderers with `packages/upnp` (standard AVTransport, RenderingControl and
ConnectionManager only, no brand protocol). The server remembers them for the household **without addresses**,
signs URLs and tells the family what plays where because the phones report it.

## Renderers

- `PUT /api/v1/music/renderers/{id}`: a phone reports one it found or checked (id = UDN without `uuid:`, lower case).
  Upsert; the household's name and room stay; an unreachable report keeps the last capabilities. At most 200
  (`music.too-many-renderers`); known ones still update.
- `PATCH`: name, room and wake MAC are the household's; favourite and default are the caller's (one default each).
- `DELETE` (admins, activity `music-renderer.forgotten`): everyone's favourites for it go and its cast URLs stop.
- `GET`: favourites first, then by room (none last) and name. Only renderers **reachable now** are listed: reported
  reachable and found by a phone in the last 15 minutes (`SEEN_MS`; phones search whenever Play on or the speaker
  settings open), or one someone casts to now (its controller reports every 30 s). An offline one with a wake MAC stays
  listed for its wake button. The server keeps no address, so it never looks itself. The MCP tool lists all, with
  `reachable` and `reason` (`unknown` for one not found lately).
- **Used and kept, or pruned:** the first cast URL, rename, room, MAC, favourite or default marks a renderer used
  (`used_at`); a used one keeps its name, room and prefs while offline and shows again once a phone finds it. One never
  used and unseen for a day (`PRUNE_MS`, by `created_at` and `last_seen_at`) is deleted by the 30 s sweep (a light
  bridge an old search took for a speaker). The migration counts renderers with a name, room, MAC or pref as used.

## Wake-on-LAN (W14.7)

`POST /api/v1/music/renderers/{id}/wake` (any signed-in person) sends the magic packet for the renderer's `wakeMac`
(packages/upnp `magicPacket`) as a UDP broadcast to the server's network, port 9; 204. `music.no-wake-mac` 409 without a
MAC, `music.renderer-not-found` 404. Whether it woke shows with the next check ("Check again" in the app's Speakers
settings, `apps/music/src/speakers.ts`: a device on the speaker's network runs `diagnose` and reports). A server in a
container without host networking cannot reach the LAN's broadcast address: then the phone's own packet is the way.
Test: `wake.test.ts` (a UDP listener plays the network).

## Rooms

`POST /api/v1/music/rooms/report { casts[] }` from the controlling session on start, stop, a track change and every
30 s; `GET /api/v1/music/rooms` for everyone; event `music-rooms.changed` (audience everyone) on a real change only.
An entry names the renderer, room, who started it (whoever controls it now), the controlling session, track, title
and artist. Unknown renderers are not shown; a track the reporter may not play is not announced; a kids profile sees
that a room plays, not an explicit track. A controller that stops reporting a renderer ends its entry; an entry
without a report for 2 minutes is gone. All in memory.

## Sessions (now playing, admins)

`GET /api/v1/music/sessions?person=` (admins) and the MCP tool `music_sessions`: who plays what, on which phone or
browser, and where the sound comes out. Nothing new is tracked (`sessions.ts`): it joins music.queue's active devices
that are here (`active()`: each profile's active device present within 75 s, its current item's track, the position
settled to now as the queue settles it) with the rooms' casts (`casts()`: the entries above plus the position the
controller last reported, kept in memory but not shown in rooms and not a change). One session per device: a device
that casts shows the renderer (id, name, room) as its output and the cast's track, state and position, which counts on
from its report while it plays; a cast from a device that is not the person's active one is a session of its own. The
position never runs past the track's end; track titles are looked up without a profile filter (admins see what plays).
A device whose session is gone keeps its id with name and platform null. Each session names its `profile` (queues
are per profile). `person` takes a person's or a profile's ID or name (any case). Sorted by person name, then
profile name, then device. **No stop:** unlike video's `playback_stop` there is nothing to stop here (the
rooms hold no stop, and the person's own devices control their playback and casts).

## Take-over (board PhoneTakeover)

Owners are profiles, like the queue: `startedBy`, `from` and `to` name the person, the `profileId` and the profile's
name. A kids profile of the same person is asked like anyone else, and only the asked profile's sessions hear and
answer (the events carry `data.profile`, core/kernel/events "Profile"). The app compares with its snapshot's
`profileId`.

`POST /api/v1/music/take-overs { rendererId, choice: replace | addToQueue, trackIds }`: 204 when nobody else plays
there (just take it); else **the owner is asked first**: 202 with the question, event `music-take-over.asked` to the
owner. Asking again while it is open returns the same question (same id and deadline), updated to the new choice.
`POST …/take-overs/{id}/answer { accepted | refused }`: only the profile asked answers; the asker may only refuse
(withdraw). No answer in 30 s counts as accepted (`expired`: the owner may be away). Every answer is
`music-take-over.answered` to both. Only an accepted or expired **replace** hands the renderer over: the old owner's
reports for it are ignored until the new owner's go quiet. `GET /api/v1/music/take-overs` lists the caller's open
questions and those answered in the last minute.

## Cast URLs

`POST /api/v1/music/cast-streams { rendererId, trackId, format?, maxSampleRate? }` → the stream answer plus
`absoluteUrl` (on `server.publicUrl`; `music.no-public-url` without one), `artUrl` (the track's cover, signed) and
`sampleRate` (what the renderer gets, for the player's quality badge while casting). An app that reached the server on
a private address hands the renderer the same path on that address instead (`onLan`, apps/music).
The path `/s/<token>/c/<renderer>/<person>/<track>/<params>.<ext>` is signed whole and lives 6 hours. On every fetch
the renderer must still be the row the URL was made for (made no later than the URL) and the person must exist:
forgetting the renderer (even if a phone finds it again) or deleting the person ends its URLs at once (404). The
renderer is not checked against whoever fetches (renderers fetch without credentials, through NAT and proxies):
a cast URL is a bearer capability for one file for its lifetime, and plays only what the person may stream anyway.

## MCP

`music_renderers` (`admin.write`, covers `forgetMusicRenderer`): list renderers and rooms, or forget one (Tier 1).
`music_sessions` (`admin.read`, covers `listMusicSessions`): now playing, optionally for one person (ID or name).

Errors: `music.renderer-not-found` 404, `music.too-many-renderers` 409, `music.no-public-url` 503,
`music.take-over-not-found` 404, `music.take-over-forbidden` 403.

## Tests

`wake.test.ts` (the packet over UDP), `rooms.test.ts` (Postgres, injected clock): renderers, limit, reachable now, kept or pruned, presence and kids, take-over (asked first, refused,
accepted, timed out), cast URLs (shape, transcode, refusals, expiry, revocation), the cast position kept for sessions.
`sessions.test.ts` (fakes, injected clock): a device playing itself, a cast merged into its device's session with the
position counted on, a cast of its own, the person filter, the position capped at the track's end, a revoked device. `cast.test.ts`: the acceptance, a
fake renderer (`tools/fake-renderer`) plays a three-track queue gapless over real HTTP, driven by `packages/upnp`.
