# music.requests

Music requests through `core.requests` (W7.3). The request routes, status machine, approvals and tools are core's
(`request_find`, `request_create`, `requests`, `request_decide`, `request_targets*`); this module gives core the
**music catalogue**. Tidarr runs in the request service (the catodi-requests repo), which names release groups and
finds Tidal links with its own MusicBrainz client; Catodi Music holds no
connector.

- Subjects are `mbid:release-group:<uuid>`, kind `album` (core treats it like a movie: no seasons, no language; one
  copy is the whole album). `mbid:recording:<uuid>` (kind `track`) and `mbid:artist:<uuid>` (kind
  `artist`, all albums or new releases only; core spec §4a).
- Tracks and artists: `search` with `kind` `track` or `artist` asks MusicBrainz' recording or artist search (score
  ≥ 60; no kind: albums only, one MusicBrainz call); `describe` the recording or artist with its URL relations (kept
  a day); `have` the library track by recording ID, else the same title and artist, and the library artist by
  MusicBrainz ID, else by name.
- `tidal:album:<n>`, `tidal:track:<n>`, `tidal:artist:<n>`: from the request service's own search, which core asks
  **first** (core spec §4); this catalogue answers when no service can search the kind, it fails or finds nothing. They
  have no MusicBrainz ID, so `describe` and `have` go by the name, artist and cover they were found by. For a request
  (`since`) `have` also takes a file that came after it under the name without its last "(…)".
- `same`: a Tidal ID and a MusicBrainz ID are one thing when the names match (folded as in `have`) and one credit names
  the other's artist, so nothing is requested twice. Two IDs of one catalogue are always two things: a single and its
  album, two artists of one name.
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
  Music app shows library hits at once and this "Not in the library" section on its own: empty rows while it waits,
  "no matches in the catalogue" for an empty answer, "No catalogue answers right now. Trying again by itself." when
  neither the request service nor MusicBrainz could be asked (it asks again after 3, 6, 12 … at most 60 s while the
  page is open), and a quiet "couldn't reach the catalogue" when our own server failed. "Try again" asks at once (only
  this lookup, one at a time).
- `GET /api/v1/music/artists/{artist}/albums` (W11.6): the artist's studio albums (MusicBrainz browse, official albums
  only) with `titleId` where the library has one, and `missing`: the number behind "Alle fehlenden Alben (n)".
  `{artist}` is a MusicBrainz ID or a library artist, whose MusicBrainz ID comes from the files' tags, else from the
  artist search by exactly this name; an artist it does not know has no albums. An artist's subject is requested with
  `releases: "all"` or `"new"` ("Neue Alben immer holen", core spec §4a). A failed request is
  retried by its requester once a day (`POST /api/v1/requests/{rq}/retry`, `canRetry`, core.requests); a manager's
  decline reason arrives in the request's `reason`.
- `GET /api/v1/music/recordings/{mbid}/release-groups`: the albums a recording is on, best first (official only,
  albums before EPs and singles), to request a chart's missing track.

Tests: `requests.test.ts` (catalogue, fake MusicBrainz) and `servers/music/requests.test.ts` (the CRP round trip with
the Tidarr connector and the fake Tidarr on Postgres).
