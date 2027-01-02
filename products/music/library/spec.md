# music.library

Builder: W7.1. Needs `core.db`, `core.identity`, `core.access`, `core.audit`, `music.scan`. The reads over music.scan's
tables, cover art, and library health. Contract: `packages/contract/music/library.ts`.

## Viewer

Every read starts with `scope(viewer)`: tracks whose file is present (not missing, not trashed), in a library the
person may read (core.access), and not explicit on a kids profile. Albums count only
visible tracks; an album or artist with none is invisible. An agent sees what its owner sees, as a grown-up profile.

## Routes (all signed in)

`listAlbums` (sort title, artist, year, addedAt, popularity; artist, genre; one row per release unless `editions`), `getAlbum`,
`listArtists` (album artists, or everyone with `all`; `genre`: a main credit on a track of it), `getArtist` (albums newest first, appears on), `listTracks`,
`lookupTracks` (up to 200 IDs, in the order asked, gone or hidden left out), `listGenres`, `searchMusic` (every word
must start a word of the name, the last may be cut short; accents and case ignored; when nothing matches so, names
near the typed words by trigrams, closest first; `kind` pages through one kind), `getTrackCredits`, `listPeople`,
`listPersonTracks`, `listSoundtracks` (the tags' type first, then MusicBrainz'). Lists are cursor pages (`cursor` is
an offset). Sorting uses the `C` collation over the normalised sort keys. Unknown or hidden: `404 music.not-found`.

**Popularity** (`sort=popularity`, albums, artists, tracks): how many people listen to it, from music.discover's
`music_popularity`, unknown last, then by name. Tracks have a song on several albums once then (the same recording
there): its own album's copy, not a compilation's; the index and the `…/ids` list agree with that.

**A whole list for the play queue** (`query.ts` `queueIds`): `listTrackIds` (`/tracks/ids`, the filters and order of
`/tracks`) and `searchTrackIds` (`/search/tracks/ids`) answer the list's track IDs only, up to the queue's 5000
(contract `TrackIds`). Of a longer list: the 5000 around `at` (the pressed row), or with `shuffle` a random 5000 of
all of it, in the list's order. Every long song list has such a `…/ids` beside it (liked songs in music.taste,
playlists in music.playlists, the history in music.discover). `?artist=` means the artist's own songs (a main credit).

**Jumping in a list**: `getLibraryIndex` (`/library-index?of=&sort=`) gives how many rows a list has
and, when it is sorted by a name, where each letter starts (`#` for digits, signs and other scripts), by the same
filter and order as the list, so an app opens the page at that offset. Pages pick their IDs first and read the cards
of those only, so a page far down costs as much as the first.

Editions (music.enrich's `album_info`): an album whose primary edition is visible is left out of lists and search and
the primary carries `versions`; opening an album or an ID someone holds always works.

Copies: two files of one song on one album (same disc, number and title; a second rip in another quality, or the
same file twice) are one song in `getAlbum` and the album's counts: the best copy stands for it (lossless, then
resolution, then bitrate). `listTracks`, search and playlists still see each file.

## Art

`Album.art.url` and `Track.art.url` are `/s/{token}/art/<al>` signed with core.share's key (the same day-grid expiry);
`?w=160|320|640|1280` gives a thumbnail. The handler reads the cover (an image file, or the picture embedded in a
track through ffmpeg, 10 s and 20 MB caps), resizes it with Bun.Image to JPEG, caches it at
`$CATODI_DATA/cache/art/<al>/<version>-<w>.jpg` (the version hashes the cover's path and mtime; a new version deletes
the old files) and records the seed colour (`album_art`). 404 for a bad token or no readable cover, 410 when expired.
Thumbnails are made on first request (no pre-warm).

Artists: `Artist.art` is the artist's own picture at `/s/{token}/art/<ar>` (same handling, seed colour in
`artist_art`): a file in its artist folder (music.scan, `artist.image_path`) wins over its Wikimedia Commons photo
(music.enrich, `artist_info.photo_path`); only one of them is ever served, so the credit shown is the picture's.
Without either it is the newest visible album's cover. `ArtistDetail.photo` says which (`local`, or `commons` with
author, licence and the file's Commons page, which the artist page shows as "Photo: author, licence" with the link);
null when `art` is a cover, and the artist page then draws a 2x2 of the album covers.

## Health (admin)

A query, no table, no job: `untagged` (a file with no title, artist or album tag, as the scan read it), `missing-art`
(an album without a cover, with its files), `duplicate` ("Duplicates" below), `playlist-entry` (music.playlists' `skipped`: an imported playlist file's entries
that match no track, one issue per file, `detail` the file then its entries; the admin page shows the count when
there are some). IDs hash the kind and the files, so they stay while the issue does. Paths are
relative to their library folder. Duplicates are cleaned by music.cleanup; the others are fixed in the files, then a
scan. The counts come with the free and total bytes of the disk under each library folder (core.files'
`folderSpace`, the same `statfs` line as video's Health; an unreadable folder is left out). Routes `getMusicHealth`,
`listMusicHealthIssues`; tool `music_health`.

## Duplicates

`duplicates.ts`, pure but for its one query: the files that share **one place of one album**, so that all but one can go
without leaving a hole. A place is the disc, the track number and the title (or, under two titles, the same audio);
without a track number, the title and the same audio. The same song on two albums (a single and its album, an album and a
compilation) is no duplicate and not listed or counted: each album needs its own.

- **The same recording:** the same audio fingerprint (FLAC's MD5); else both explicit or both not, at most 2 s apart in
  length, as many channels, and no word in one file's path (live, remix, demo, remaster…) that its title and album do not
  say and the other's path lacks. All but one can go. `stays` is that one, `detail` why.
- **Which one stays**, the first rule that tells them apart: lossless; then bit depth and sample rate, or for lossy the
  bitrate (`sound`); then more of title, artist and album tagged, a MusicBrainz ID, a cover, ReplayGain (`tags`); then the
  one in a folder of this album alone, before a playlist's, and the one with more of its songs beside it (`folder`); then
  the older file (`older`). A person can pick another.
- **Files that differ** at one place are listed with how (`length`, `explicit`, `version`, `library`: two libraries,
  since someone may see only one of them, or `edition`: the same recording in two album folders shown as one album, where
  the folder that gives up this song would keep others; a folder that is in the other one whole can go), `stays` null:
  never chosen by themselves, a person picks one or keeps all.
- A pair somebody kept (`duplicate_resolve`, core.files' `duplicate_decision`) is left out.
- `code` says why no file of a group can go now (`files.read-only`, `files.folder-unavailable`). Groups that can be
  cleaned come first.

Tool `duplicates` lists them.

## MCP

`music_search` (read), `music_browse` (read: an album, an artist or a track's credits), `music_health` and `duplicates` (admin.read).

## Tests

`library.test.ts` (fixture library): pages and sorting, album and artist pages, search edge cases, people and
soundtracks, whole lists by ID and the letters' places, the viewer filter (kids, library set, missing file), editions, health, art, artist pictures (local over
Commons over the cover, the credit) and the limiter. `duplicates.test.ts`: which files are one recording, which one
stays and why, pairs that were kept.
`servers/music/library.test.ts` runs the whole server: the scan as jobs, HTTP reads, signed art, lyrics, health and
the tools over `/mcp`.
