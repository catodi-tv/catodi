# Play state and tracks

`video.state` (needs `core.identity`, `core.access`, `core.profiles`, `core.files`, `video.catalog`). **Builder: W3.5.** Architecture §5
(`play_state`, `track_memory`), §6 (subtitle rules), D5. Contract: `packages/contract/video/playback.ts`
(play states, next up, the player screen). Owns `play_state`, `play_event`, `track_memory`, `version_pick` (`schema.ts`); code in
`state.ts` (pure rules `resumeOf`, `nextRow`, `pickDefaults`, `forcedOf`, then the handle) and `index.ts`.

## One watch state per item (D5)

`play_state(profile_id, item_id, position_ms, duration_ms, last_file_id, last_edition, audio_lang, subtitle,
watched, play_count, finished_at, hidden, updated_at)` (`subtitle`: the `SubtitleChoice` as jsonb, null for off; no foreign
key to `item`, so a title that leaves and comes back keeps its state, D15): **one row per profile and item**, across copies,
languages, versions, editions and re-encodes. A film started in Italian on the phone resumes in German on the web.

- **Resume in another version:** same edition and runtimes within 3 minutes → the same position (capped to the new
  duration). Different edition, or runtimes more than 3 minutes apart → map by fraction (`position / duration`) and
  set `startOver: true`, which says the position is estimated; the players start there.
- **Started:** a position under 60 s is not saved as a resume (the row keeps 0), and it never replaces a saved one: a
  report from 0 after "Resume at 1:24" (a player whose seek had not landed yet) keeps 1:24. Mark unwatched clears it.
- **Watched:** reaching the start of the version's first `credits` marker (video.markers; only one in the second
  half counts, an earlier one is misplaced), else 90 % of the duration, sets `watched`, `finished_at`,
  `play_count + 1` and position 0, once: later heartbeats of the same ending (a watched row at position 0) count
  nothing. A heartbeat or a session's end there counts only when the row's position before it stood within 5 min of
  that point (`REACHED_MS`, PLAY-7): a scrub to the end is a peek, also when the player is closed right after it, and
  only moves the resume point; the offline queue there counts.
  Mark watched / unwatched by item, season or title (routes below) does the same
  without playing (no `play_event`; items already in that state are not counted); unwatched clears `watched`,
  `finished_at` and the position. A title or season mark covers its non-virtual movie and episode items.
- **Writes:** from the session heartbeats (`progress`, through the handle) and from `PUT` (the offline queue, with
  `at`; an older `at` than `updated_at` changes nothing). Each write emits `play-state.updated` (audience the person,
  subject `it_`; never household-wide). **Live progress** (owner, 5 Dec 2026): a heartbeat emits at most once per
  30 s per profile and item (`EMIT_EVERY_MS`, in memory; the row is saved every time), the end of a session, a
  finish (watched), a mark and a `PUT` at once. Session writes carry `data.origin`, the playing device's session, so
  its own streams and its own TV wait skip it (core/kernel/events spec "Origin", video.remote). Other devices of
  the person refresh Continue watching, the title page and the resume point (apps/app `live.ts`, tv-web's wait). `play_event` keeps one row per finished play (profile, item, version, at) for history; kept 2
  years, no setting (each finish deletes rows older than that).

## Track memory and defaults

`track_memory(profile_id, title_id, audio_lang, subtitle)` (row present: the person chose; `subtitle` null: off): what the person last
chose in a show (or film), written by `remember` when they switch tracks. Defaults for the player screen and a
session, in order:

1. Copy: the title's track memory audio language if the item has that copy; else the packages/lang copy rule
   (profile `audioLanguages`, then chips, then original). A copy the client names wins (`copyId`).
2. Sound: track memory's audio language if a present file of the copy has a track in it, else the copy's language.
   The language beats the resolution: the best present file with that track is the one the start plays (a 720p
   with English over a 4K without; `versionId` in the answer), so subtitles and the resume are judged by what plays;
   English picked on episode 1 of a German copy: episode 2 starts in English. It is a language, never a track index, so a
   replaced file keeps it; no setting. Picking the copy's own language again stores that language, which is the
   copy's default: the memory no longer overrides anything there. A switch that changes only the subtitle (or the
   offset or quality) is no pick of sound: on a file without the remembered language it leaves the memory as it is.
   A guest has no memory.

   **Copy picks** (product advisor, 27 Nov 2026): a copy the person picks (`copyPick: "chosen"` on the session, from
   the TV's copy menu or a language row the person tapped on the phone or web) is a pick of sound: it plays in its
   own language, the memory has no say in it, and its sound becomes the memory. The copy offered on the error screen
   after a failure (`copyPick: "once"`) plays in its own language too, for that playback only: the memory stays.
   A `copyId` without `copyPick` (a retry of a default start) plays that copy, keeps the remembered sound inside it
   when it has it, and writes nothing. **Extras and trailers** read the title's memory
   (a trailer starts in the remembered language when it has it) but never write it: a pick there is for that
   playback only.
3. Subtitle: track memory's choice if the sound (2.) is memory's audio and the copy has that subtitle (or memory
   says off); else the profile's `subtitleMode` and `subtitleLanguages`
   (packages/lang subtitle rule: `foreign` turns on the first subtitle language when the audio is not one of the
   profile's languages). **Forced subtitles always play:** when the copy has a forced track in the audio's language
   (or untagged), it is chosen whenever nothing else is, also with subtitles off and with the profile's mode `off`
   (this beats packages/lang's `off`, which answers none).

## Version pick

`version_pick(profile_id, title_id, version_id)` (owner, 13 Dec 2026): the file the person picked for a film on its
title page (the Version row); no row is Automatic (the server's own choice, "Sessions" 2. in video.playback). Its own
table, not a `track_memory` column: a row there already means "the person chose a sound and a subtitle". Written by
`PUT /api/v1/me/titles/{ti}/version` (`pickVersion`; null deletes it), read by video.screens (`pickedVersion`) as the
title screen's `defaults.versionId`; the clients send it as `versionId`. A guest has none.

## Merged titles

When a title merges into another (match spec "Identify and fix"), `state/move.ts` moves every profile's rows to the
surviving title and its items. Where a profile has a watch state on both items, the newer one gives the position,
file, tracks and `hidden`; it is watched if either was, with the higher play count and the later finish. History moves
as it is, and an open playback session goes on saving to the surviving item. The surviving title's own track memory and version pick win. A list entry keeps its place; a list that
already holds the surviving title (or its subject) loses the old entry. An extra's state is left behind.

## Routes

| Route | Does |
|---|---|
| `GET /api/v1/me/play-states/{it}` (`getPlayState`) | The row, or a zero state |
| `PUT /api/v1/me/play-states/{it}` (`putPlayState`) | Save a position (offline queue) |
| `POST /api/v1/me/play-states/{it}/watched` (`markItemWatched`) | `{ watched }` |
| `POST /api/v1/me/titles/{ti}/watched` (`markTitleWatched`) | `{ watched, season?, upTo? }`: every item of the title or season, or of the season up to episode `upTo` ("Staffel bis hier"; `upTo` without `season` is `400 server.invalid-input`) |
| `PUT /api/v1/me/titles/{ti}/version` (`pickTitleVersion`) | `{ versionId }`: a file of one of the film's copies (else `catalog.not-found`), or null for Automatic. 204 |
| `DELETE /api/v1/me/next-up/{it}` (`hideNextUp`) | "Aus Weiterschauen entfernen": sets `hidden`, so the item (a resume entry or a next episode) leaves next up; position and watched stay, and the item's next progress write clears `hidden`. A never-played item gets a zero row (`updated_at` epoch, so the offline queue still lands). 204 |
| `GET /api/v1/me/next-up` (`listNextUp`) | Started and not watched (newest first), then for each series watched in the last 60 days the next episode after the newest watched one (of a season marked in one go: the last of it), if it has a file |
| `GET /api/v1/screens/player/{it}` (`getPlayerScreen`) | Mounted from `video.screens` (its ETag), built by `state.player`: copies with every subtitle choice, defaults, resume and markers for the file the start plays (`?copyId=&copyPick=`, the same as the session start sends: a picked copy's own best file in its own language, else the remembered sound's), next episode (by season and number; specials, joined parts and virtual episodes left out). |

Every route uses the active profile (`profiles.active`: a session without one gets the person's first, as
video.playback). An item or title outside the viewer's libraries or kids limit is `catalog.not-found`. Next up is
limited by `limit` over both parts; without a title it leaves out items with no file on disk (catalog spec.md
"Missing", in SQL; the resume point stays), and a next episode is the next one on disk; a series with a started episode shows only that one. Not yet: "Continue
watching" and "Next up" rows on the home screen (the home row kinds in the contract are title cards; clients call
`listNextUp` for now).

MCP tool `watch_state` (scope `watch`, for an agent acting as the token's owner with their first profile): `get`,
`set-position` (on the version last played, else the first copy's best version; under 60 s keeps a saved position),
`hide` (as `hideNextUp`), `watched` / `unwatched` by item (unwatched clears the position),
or by title with an optional season and `upTo`. No admin routes.

MCP tool `title_get` (scope `read`, same owner and profile): one title's overview, year, kind, genres and audio
languages; a movie's one item, or a series' seasons (episodes with a file and TMDB's total), its next up and its
episodes in season order, paged (`cursor` is an offset, `limit` 1–100, default 30) and optionally one `season`. Each
item carries its `it_` ID, watched flag, resume point and copies (`cp_`) with their versions (`mf_`: container,
duration, bitrate, one line for video and one per audio track). No art, paths or stream lists: the chain
search_library → title_get → watch_state / markers / playback_diagnose needs none of them.

## Episode counts

`episodeCounts(db, profileId, titleIds)` (`counts.ts`, W9.1; design README "Films and series apart") answers per
series and per season: `total` (episodes with a file, joined parts left out), `watched` (watched in full by the
profile) and `new` (unwatched, added after the profile last played any episode of the series: the "Neue Folgen"
rule). The card's band leaves the specials (season 0) out; the title screen shows each season's own `watched`. One
grouped query for any number of titles. No profile (a guest): watched and new are 0. Counts ignore library
restrictions (ponytail: filter by version library if a household with split libraries needs it).

`seriesWithNewEpisodes(db, profileId)` finds the series of "Neue Folgen" (Discover's row `episodes`): their newest
episode file arrived after the profile last played any of their episodes. An episode TMDB knew before its file counts
from the file (the catalogue moves its `addedAt` when the file comes).

## Markers

`markers(versionId)` asks `video.markers` (W6.11: intro and credits from audio fingerprints, `markers/spec.md`).
The player screen answers the markers of the chosen copy's version; a session those of its version.

## Handle (`provides: { state }`)

`defaults(profileId, itemId, copies, copyId?, chosen?)` (the copies video.playback already read, best first), `progress`,
`remember`, `markers` as listed in `products/video/playback/spec.md`; plus `get`, `put`, `markItem`, `markTitle`,
`hide`, `nextUp(viewer, profileId, limit, titleId?)` (with `titleId` only that title's entry, for the title screen), `player(viewer, profileId, itemId, copyId?)` for the routes, and
`remembered(profileId, titleId)` (the track memory's audio language, for the title screen's `defaults`), `pickVersion` and
`pickedVersion(profileId, titleId)` (the Version pick).

## Errors

`catalog.not-found` (404), `state.version-mismatch` (422: `versionId` is not a version of the item).

## Acceptance

Started in Italian on one client, resumes in German on another; forced subtitles always play.

`state.test.ts` (real Postgres, the catalogue on the fake TMDB): the resume and progress rules; Der Pate started on
the Italian file resumes at the same point on the German copy, by fraction with start over once the German file is a
longer cut; the forced Italian track plays with modes off, forced and foreign and with remembered subtitles off;
track memory picks the copy; one play counted at 90 %; PUT with an older `at` and a wrong version; mark by item,
season and title; next up (resume, next episode, the 60-day cut).
