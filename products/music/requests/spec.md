# music.requests

Music requests through `core.requests` (W7.3). The request routes, status machine, approvals and tools are core's
(`request_find`, `request_create`, `requests`, `request_decide`, `request_targets*`); this module gives core the
**album catalogue**. Tidarr runs in the request service (the catodi-requests repo), which names release groups and
finds Tidal links with its own MusicBrainz client; Catodi Music holds no
connector.

- Subjects are `mbid:release-group:<uuid>`, kind `album` (core treats it like a movie: no seasons, no language; one
  copy is the whole album). `mbid:recording:<uuid>` (kind `track`) and `mbid:artist:<uuid>` (kind
  `artist`, all albums or new releases only; core spec §4a).
- Tracks and artists: `search` with `kind` `track` or `artist` asks MusicBrainz' recording or artist search (score
  ≥ 60; no kind: albums only, one MusicBrainz call); `describe` the recording or artist with its URL relations (kept
  a day); `have` the library track by recording ID, else the same title and artist, and the library artist by
  MusicBrainz ID, else by name.
- `tidal:album:<n>` (kind `album`): from the request service's own search, which core asks when MusicBrainz does not
  answer (core spec §4). It has no MusicBrainz ID, so `describe` and `have` go by the name and artist it was found by.
- `search`: MusicBrainz release-group search (score ≥ 60), name "Title · Artist", year, the Cover Art Archive front
  (loaded by the client, never by the server), `titleId` when the library has it.
- `describe`: the release group (kept a day). `have`: the library album by release-group ID, else by the same artist
  and title (accents, case and "feat." folded; Tidal downloads rarely carry MusicBrainz tags).
- After a download: Tidarr has no webhooks, so core's sync job scans the target's libraries once Tidarr reports the
  request complete; this module rechecks requests after every scan (`files.onScanned`). The request turns available
  when `have` finds the album. A request again (broken, better quality) turns available only when a file of the
  album or track arrived or was written after it was made (`have` with `since`: the file's `added_at` or `mtime`).
- One MusicBrainz call a second for the whole server (its rule): music.requests and music.enrich share one line and
  one backoff (`serverMusicBrainzGate`), so a busy answer (503/429, Retry-After) holds both. User-Agent
  `CatodiMusic/<version> ( <public URL> )`. A search waits at most 3 s (the line included), but its call goes on for up to 15 s and
  its answer is kept, so asking again finds what a slow MusicBrainz said; any newer call takes its place in the line.
  Answers are kept an hour
  per query (case and spaces folded, the hits only, 500 at most), and a failed or late MusicBrainz gets the day-old answer (as a normal
  answer), else `catalogue: "unreachable"`; a failure is never cached, so the next ask tries MusicBrainz again. The
  Music app shows library hits at once and this "Not in the library" section on its own: "searching" while it waits,
  the target's own hits under "MusicBrainz isn't answering", "no matches in the catalogue" for an empty answer,
  "MusicBrainz is overloaded right now. Trying again by itself." when neither knew anything (it asks again after 3, 6,
  12 … at most 60 s while the page is open), and a quiet "couldn't reach the catalogue" when our own server failed.
  "Try again" asks at once (only this lookup, one at a time).
- `GET /api/v1/music/artists/{mbid}/albums` (W11.6): the artist's studio albums (MusicBrainz browse, official albums
  only) with `titleId` where the library has one, and `missing`: the number behind "Alle fehlenden Alben (n)". The
  client then requests `mbid:artist:<mbid>` with `releases: "all"` or `"new"` ("Nur neue Alben"). A failed request is
  retried by its requester once a day (`POST /api/v1/requests/{rq}/retry`, `canRetry`, core.requests); a manager's
  decline reason arrives in the request's `reason`.
- `GET /api/v1/music/recordings/{mbid}/release-groups`: the albums a recording is on, best first (official only,
  albums before EPs and singles), to request a chart's missing track.

Tests: `requests.test.ts` (catalogue, fake MusicBrainz) and `servers/music/requests.test.ts` (the CRP round trip with
the Tidarr connector and the fake Tidarr on Postgres).
