# music.discover

History, radio, mixes, Wrapped, charts, "created for you", the ListenBrainz and Last.fm accounts and scrobbling
(W7.3). Everything is per profile and reads the library and plays through the sources
port (music.taste).

## History and Wrapped

- `GET /api/v1/me/history`: the profile's plays, newest first, as cards; what it may not see is left out. `?limit=50`
  is the queue's "Zuletzt gespielt"; the web app's Listening history page (MUSIC-37) pages through it. Cards are looked
  up only for the page's stretch of plays (`cardPage`); the cursor is an index into the plays. `/me/history/ids`:
  the newest plays' tracks by ID, for the play queue.
- `GET /api/v1/me/artists/{id}/play?count=`: what an artist's Abspielen plays (build answer 19): Beliebt (the artist's
  tracks most played here by the household, `GET /api/v1/charts/artists/{id}?source=local`) first, then the artist's
  radio without repeating them; `popular` says how many leading tracks are Beliebt. No local plays: the artist's
  tracks in a random order. Dislikes and kids filtering apply.
- `GET /api/v1/me/artists/{id}/screen`: the artist page in one answer (one screen, one answer): music.library's artist
  with its discography and appearances, Beliebt (the 5 most completed tracks of the household, main or featured
  credit, as the profile may see them) and `following`. Beliebt reads only that artist's plays (`track_artist_artist`,
  then `music_play_track`), never the whole history; the statements per answer are fixed (`artist.test.ts`).
- `GET /api/v1/me/genres/{ge}/screen`: the genre page in one answer (MUSIC-36): music.library's genre with its counts,
  Beliebt (the 10 most completed tracks of the genre here, read through `track_genre_genre` and `music_play_track`)
  and up to 24 artists with a main credit in it, most albums first. Its albums come from `listAlbums?genre=`.
- **Wrapped**: only plays that count as a listen (ListenBrainz' rule: track ≥ 30 s, played ≥ half or 4 minutes)
  count, for every number. Totals, top 50 tracks (the top 5, the full list and the "Als Playlist speichern" playlist:
  the client creates it with `POST /me/playlists` from these IDs), top 10 artists (main and featured, once per play;
  the first is the number-one artist) and albums, `newArtists` (artists with no counted listen before January, up to
  10), top 5 genres, listening time per month, `peakMonth`, the top day (ties: the earlier). Ties go to listening time, then the ID. The running year
  opens in December (`wrapped.not-ready` before). Server time zone.

## Radio and mixes

- The picker (`pick.ts`): a plan names the seed (track, album, artist, genre, decade, deep
  cuts) and how well everything else fits (genre cosine of the artist and the track, the era); a batch takes the seed's
  share, then what is like it, with at most two per artist and album while the batch allows it, and spaces artists in
  the play order. Weights: listens and skips, favourites, ratings, just heard, the household's plays.
- What is near an artist (`near`) also comes from the similar artists below: for an artist, track or album radio
  (not a compilation's) and for the daily mixes' artists, which are grouped by it too.
- Genres weigh by how rare they are in the library (idf: "Pop" on half the tracks says little, "K-Pop" a lot). An
  untagged seed is not matched by era alone (it only orders what is left); artists the household plays right before
  or after the seed's in one session (30 min) count as near. The radio takes the library's facts from
  music.taste's shared copy (the autoplay rule takes them too), plays and likes from the database on every call.
- A radio never repeats a song (one artist, title and length: a copy on a compilation or a second file is the same one) inside its last 100, or half of what may play in a small library (`music_radio_state`, per profile and seed, under a row lock). An unknown or
  hidden seed is `radio.seed-not-found`. Answers `{ seed, name, trackIds, tracks }`; the client makes the title.
- **Mixes** (`music_mix`): made on the first read of a day, replaced as a whole, none before 10 listens: up to three
  daily mixes (most played artists grouped by sound), the two top genres, rediscover, new; one track in one mix, at
  least 10 tracks each. One count of the profile's listens (`sources.listens`) comes first: below 10 nothing reads
  the library. A day with nothing to make keeps one empty row with that count (`titleParts.n`); a later read that
  day builds only once the count passed 10 and grew since, so a profile reaching 10 listens gets its mixes at once
  instead of the next day. Every read
  runs the autoplay rule again, once for all mixes (one facts read, whatever their number). `titleParts` for the client's title.

## Charts and created for you

- ListenBrainz' sitewide recordings (week, month, year, all) matched to the library (recording MBID, else title and
  artist with "feat." folded), one song once across recordings; an artist's top tracks: the library's by popularity
  (below), each song once, else the household's own most played. Answers kept in `music_discover_cache`
  (6 h); shown while ListenBrainz is down (`stale`), a failed refresh waits 10 minutes.
- "Created for you": the ListenBrainz playlists made for a connected profile, newest of each kind, matched and
  missing. Cached per profile; disconnecting drops them.

## Discover

`discover.ts`, `GET /api/v1/me/discover`: the app's Discover page in one answer, from what the jobs keep; no outside
service is asked while somebody waits. `state`: `ready`, `listen` (nothing played, liked or followed yet), `off`
(`enrich.enabled` is off, so nothing new is learnt).

- **Whose:** the 100 artists worth most to the profile (`sources.affinity`: a point per counted listen, half after a
  year; a liked song 2, album 5, artist or a follow 10; a disliked one 0), each at least 2.5 points.
- **`releases`:** their albums, EPs and singles of the last 90 days, newest first, at most 20; then up to 20 announced
  ones, soonest first. At most three of an artist, albums before singles; a single goes when its album is there or the
  library has the song. `album` when the library has it, else `subject` to request. What is in a library the person may
  not see is left out, not offered. An album that came in lately with a tag year of the window counts too when
  MusicBrainz does not list it. music.enrich asks about these artists every week (`weekly`), not every month.
- **`artists`:** who the same people listen to (the similar artists below), scored by how many of the profile's artists
  point there, how strongly and how much they are worth; never one it played, liked, follows or dislikes. Up to 20 the
  library has and 20 it lacks, in one order, each with the two artists that count most (`because`).
- **`missing`:** the newest studio album the library lacks of each artist, most played first, then a second one; at
  most 20.
- A kids profile gets only what the library has and it may play. The app shows `missing` and the lacking artists only
  to people who may request; a lacking new release shows without a button.

## Similar artists

- `similar.ts`: who the same people listen to, from ListenBrainz' sessions (its labs data set `similar-artists`, no
  account), per MusicBrainz artist ID (the tag's, else enrichment's), at most 100, kept 30 days in
  `music_discover_cache` (`similar:<mbid>`) and matched to the library's artists on every read, by ID or, for one
  without an ID, by name. An artist without an ID has none of its own.
- `GET /api/v1/me/artists/{id}/similar`: the artist page's last shelf, closest first: the library's artists the profile
  may see (`artists`) and those it lacks (`missing`, 20 each; none for a kids profile), which open the search.
- Radio and mixes: a similar artist is 0.5 to 0.9 near, the ten closest ones' own neighbours up to 0.45, so an artist
  whose files carry no genre still gets a fitting radio. A radio waits 2 s for an artist nobody asked about yet.
- The job `music.similar` (every 30 minutes, at most 5) asks about the library's artists in turn, most tracks first,
  and stops for that run when ListenBrainz does not answer. `enrich.enabled` off: nothing is asked, what is kept stays.

## Popularity

- `popularity.ts`, `music_popularity(id, mbid, listeners, checked_at)`: how many people ListenBrainz has seen listen to
  each album, artist and song of the library (no account). Listeners, not listens: a few fans or bots play one song
  millions of times. music.library (`sort=popularity`), favourites (`sort=popular`) and an artist's top tracks read it.
- Albums go by their release group, artists by their MusicBrainz ID (the tag's, else enrichment's), up to 1000 a call;
  asked again after a week. One matched to something else, or no more, loses its count.
- A song is searched once by "artist title" (ListenBrainz' labs `recording-search`; one call for all its copies, the
  songs of the most popular artists first) and keeps the recording with the most listeners among those with its title
  (editions aside, a live take is another song) by one of its artists, and the one its tag names. A song not found is
  searched again after 90 days.
- The job `music.popularity` (every 30 minutes, at most 20; a song a second) stops for that run when ListenBrainz does
  not answer. `enrich.enabled` off: nothing is asked, what is kept stays.
- No ratings: MusicBrainz has votes on famous albums and next to none on songs.

## Accounts and scrobbling

- `music_connection(profile, service listenbrainz|lastfm, sealed token (core.tokenbox, bound to profile:service),
  username, scrobble, connected_at, last_sent_at, last_error)`. Tokens are write-only. A kids profile connects nothing.
- ListenBrainz: the user token is checked with `validate-token` first. Last.fm: web sign-in, `start` gives the Last.fm
  page whose way back is `<publicUrl>/settings?lastfm=<state>`, `finish` takes the state (the profile's own, once, 30
  minutes) and the token; needs `LASTFM_API_KEY` and `LASTFM_API_SECRET` (env, the only way to turn it on).
- The job `music.scrobble` (every minute) pulls plays past the cursor (`seq`) that count as a listen into
  `music_scrobble_outbox` for every connected account with sending on (plays from before connecting stay private), and
  sends them with the play's own time: ListenBrainz one call a second (batches of 100), Last.fm four a second (50).
  A refused batch is split until only the refused listens are dropped; unreachable backs off up to 6 h; a refused token
  stops sending (`invalid-token`) until the person connects again. The same account again keeps its waiting listens,
  another one does not.
- ListenBrainz love/hate sync is not built yet (MUSIC-20).

## Routes, tools

Under `/api/v1/me/…` (history, radio, mixes, similar artists, discover, wrapped, for-you, accounts) and `/api/v1/charts…`; the admin route
`GET /api/v1/admin/scrobbling` (`music_scrobbling`, `admin.read`). MCP `music_discover` (`watch`). Env:
`LASTFM_API_KEY`, `LASTFM_API_SECRET`. Tests: `radio.test.ts`, `similar.test.ts`, `popularity.test.ts`, `discover.test.ts`, `accounts.test.ts` (fake ListenBrainz and Last.fm).
