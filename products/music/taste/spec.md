# music.taste

Favourites, ratings and dislikes per **profile**, and the one autoplay rule (W7.3). Its handle also holds the **sources port** every personal module reads the library and the plays through.

## Sources port (`sources.ts`)

W7.3 was built beside W7.1 (music.library) and W7.2 (music.queue, which stores the plays), so the personal modules
read them through one port instead of their tables: `MusicSources` with `tracks(ids?, who?)` (track facts: album, main and
featured artists with names, genres, year, added, duration, explicit, MusicBrainz IDs), `names(kind, ids)`,
`cards(kind, ids, viewer)` (music.library's own client cards, in order, hidden ones left out), `plays(q)` and
`playsAfter(seq, limit)` (`seq` grows with every stored play, a late one too), `sortKeys(kind, ids, profileId)` (what favourites sort by), and `find(query, who?)`: the
tracks a catalogue or chart match can land on (an album's, an artist's, by recording, release-group or artist MBID, or
by the words of a title, album or main artist name), read through indexes (`track_mbid`, `artist_mbid`,
`album_info_group`, the `*_search_trgm` trigram indexes on the padded `search`), a superset the caller filters with
its exact rule. Request paths (request search and status, missing tracks, charts, an artist's top tracks and play)
use `find`; only radio, the mixes and smart playlists read every track (28 Nov: whole-library reads per request
OOM-killed staging's Postgres). For the Discover page: `affinity(profileId, at)` (what each artist is worth to a profile,
`LIKE_POINTS`), `releases(artistIds)` (the dated albums, EPs and singles MusicBrainz lists, with the library's albums of
each), `songs(artistIds)`, `newAlbums(artistIds, since)` and `named(names)` (artists without an ID, by name). The server keeps **one copy of the track facts** for those, read in pages of 2000 right
after the start, in the background (0.8 s for 30 000 tracks, which the first mixes and radio used to wait for; about 46 MB at 100 000 tracks), and dropped when a scan added or changed tracks (music.scan's `onChanged`).
It holds only what a track is: which tracks are present and which libraries the person may see are asked on every
read, and plays, likes and the kids filter are never kept. **Wiring (W8.9):** music.taste registers
the real port at start (`library.ts` `librarySources`): track facts from the scan tables (present files only), names,
music.library's own cards by ID, and music.queue's `music_play`. Cards, and track facts asked with a viewer, keep to
the libraries the person may see (core.access, read through music.library), so mixes, radio, charts, smart playlists
and favourites never show a title from a library the person cannot play. Listens are per profile (`music_play.profile_id`,
null = the person's first profile) and `seq` is `music_play.seq`, the arrival order.
`EMPTY_SOURCES` stays for tests.

## Rules

- `music_taste(profile_id, kind track|album|artist, ref_id, favourite, favourited_at, disliked, rating 0-5, updated_at,
  rating_at, pref_at)`. A row with no opinion left stays (its times keep an older offline change out) and reads as
  none. `ref_id` is no foreign key (stable library IDs).
- Favourite and disliked exclude each other: the one just set wins (`taste.conflict` when both are sent). Setting
  something the profile cannot see (unknown, or explicit on a kids profile) is `taste.not-found`.
- `rating_at` and `pref_at` say when each part last changed, so music.sync can merge an offline change field by field.
  music.taste registers `sync.useTaste` at start (`offline(viewer, kind, id, change, at)`, which checks
  first and answers what to run in the receipt's transaction): on the session's active
  profile, each part is taken only when made after it last changed here (a tie keeps the server's); nothing taken is
  `stale`, a conflict or an unseen ref is `rejected` with its code.
- **Autoplay rule** (`autoplay(viewer, ids)`): keeps the order and leaves out unknown IDs, explicit tracks on a kids
  profile, a disliked track, a track of a disliked album, a track whose **main** artist is disliked (featured does not
  count). Shuffle, radio, mixes and smart playlists ask it; "play this" never does.
- Favourites are listed as library cards, as a cursor page over what the profile may see, by `sort`: `liked` (newest
  liked first, the default), `played` (most plays of this profile; an album's or artist's are its tracks', an artist's
  by main credit), `popular` (most listeners at
  ListenBrainz, unknown last), `released` (the album's year, newest first, unknown last) or `title` (sort title A–Z; artists by
  sort name). Ties go newest liked first, then by ID. The cursor is the last row's sort, key, liked time and ID
  (base64url JSON), so a like or unlike between pages moves nothing; a cursor of another sort starts over. The keys
  come from the sources port's `sortKeys(kind, ids, profileId)`.

## Following artists (W11.6)

`music_follow(profile, artist, followed_at)`: no row, not following. `PUT|DELETE /api/v1/me/follows/{id}` (idempotent;
`follow.not-found` for an artist the profile cannot see), `GET /api/v1/me/follows` (artist cards, newest follow first),
The MCP tool `music_taste` has the actions follow, unfollow and follows. Their new releases are on music.discover's
Discover page.

## Routes and tool

`PUT /api/v1/me/taste/{kind}/{id}`, `POST /api/v1/me/taste/lookup`, `GET /api/v1/me/favourites/{kind}`,
`GET /api/v1/me/favourites/track/ids` (all liked songs by ID, for the play queue),
`POST /api/v1/me/autoplay`. MCP `music_taste` (scope `watch`, the token owner's first profile; `favourites` takes the same `sort`). No settings.

Tests: `taste.test.ts` (Postgres, fake sources), `library.test.ts` (the real port on the scanned fixture library; the
day's mixes come from it), `bounded.test.ts` (20 000 generated tracks: `find` answers as the whole library did, and
its plans scan no track-sized table).
