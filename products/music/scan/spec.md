# music.scan

Builder: W7.1. Needs `core.db`, `core.files`, `core.jobs`. Everything the files say: tags, credits, MusicBrainz IDs
from the tags, ReplayGain and measured loudness. It is the one writer of the library tables (`schema.ts`: `artist`,
`album`, `album_artist`, `track`, `track_artist`, `genre`, `track_genre`, `track_credit`, `music_key`); music.library
and the other music modules read them.

## Walk and file identity

core.files walks the library (at start this module calls `files.useExtensions(AUDIO)`: `flac mp3 m4a aac ogg oga opus
wav aif aiff wma ape wv mpc dsf`), keeps the file identity (L0–L2: a rename, a move, a copy-then-delete keep the
`mf_`), the 30-day missing grace, unmounted-folder protection and the hourly scan. Music
libraries are core.files libraries, with no walk, watcher or scan schedule of their own.

## Probe

core.files queues `transcode.probe` for every new or changed file; Music has no workers (D21), so this module declares
the kind with a `run` that reads the file's header with music-metadata and answers a `ProbeResult` (container,
duration, bitrate, one audio stream). A file that is no readable audio fails for good with `probe.unreadable`, and
core.files counts it as unreadable.

## Artist names (`names.ts`, `tag-mapping.json`)

Artist tags split at `;`, ` / ` and a comma followed by a space ("Chris Brown, Davido"; "10,000 Maniacs" stays one).
A role label in front of a name ("Performed by:", "Chorus:", "Conductor:", "Featuring:", a short English list as
Tidal writes them) is dropped; next to an unlabelled main artist, the labelled one becomes a credit of its role
(performer, conductor, …) or a featured artist. A sole main artist whose sort tag shares no word with its name, both in
Latin script ("Nintendo" sorted "Kondo, Koji"), carries another person's MusicBrainz id: it goes by its name alone,
sorted by its name, and the album artist does not take that id either. A change to these rules bumps `SCAN_VERSION`
(`mapping.ts`), so the next place reads every file again.

## Placing (`music.place`)

After every scan (and after probes, at most every 10 s, `onScanned`) the job `music.place` (dedupe: the library) reads
the tags of every present file whose track is missing or was read from another path, size, mtime or tag-rules stamp,
then in one transaction:

1. **Tracks.** A track whose present file is not read again is claimed. Pass 1: the same file and proof it is the same
   recording (the same audio fingerprint, a key the track is known by, or core.files moved it). Pass 2: a file takes
   over a track that lost its file, by key (MusicBrainz keys first; a text key only when MusicBrainz does not
   contradict it), then by audio fingerprint, one to one only. Pass 3: a known file with other tags is the same track,
   retagged. Pass 4: a new ID. So two files that swap names keep their IDs, and a FLAC retagged and moved at once is
   found by its STREAMINFO MD5.
2. **Albums** by key; an album under a new key inherits the ID of the album its tracks were in when that album would
   otherwise be empty (a corrected album title keeps its ID). Every touched album is rebuilt from its tracks: title,
   year, compilation (tagged, a various-artists album artist, or no album artist and tracks that disagree), album
   artists, the release type (most telling of its tracks'), the cover (`cover|folder|front|album|albumart.jpg|png|webp`
   in the folder or above a `CD1` folder, else the folder's only image whatever its name, else a track with an
   embedded picture). After each place run, albums still without a cover look in their lead track's folder again, so
   an image added later comes in without a re-read.
3. **Artists and genres** by key; an artist tag may correct an artist's spelling, a credit never does. After each
   place run, `artistImages` finds an artist's own picture (`artist.image_path`): `artist.*`, else `folder.*`
   (jpg, jpeg, png, webp) in the artist folder, the parent of the album folder (of the folder above a `CD1` folder),
   from albums whose one album artist it is; never in a library folder itself. A picture still there is kept; the
   others look again, so an image added, renamed or removed shows at the next scan.
4. The track rows, `track_artist`, `track_genre` (the files' own), `track_credit`, `media_file.item_id` (through
   `files.setItem`), the new keys, then what nothing points to any more is dropped (its keys stay).

After each place run the module calls its `onPlaced` handlers (music.playlists queues its playlist-file import). A run
that added or changed tracks calls its `onChanged` handlers first (music.taste drops the track facts it keeps) and
emits `music-library.changed` (subject: the library, audience: everyone), so open apps refetch Home and the Library
instead of waiting for a reload.

A missing file's track stays (hidden by every read) until core.files drops the file row after the grace; the track
goes with it by cascade and the next place run sweeps the empty album, artist and genre. When the file comes back its
keys give the old IDs again.

## Genres

A song's genres are the ones in its file. Songs whose file has none (many stores write none) get MusicBrainz' genres
(music.enrich): the album's, else the main artist's, else the album artist's. `fillGenres` (`genres.ts`) writes them
as `track_genre` rows marked `filled`, after every place run that changed tracks and after every enrichment run, over
the whole library at once (0.7 s for 50 000 songs, half of them without a genre), and drops them when the file gets a
genre of its own. They are real rows and not a fallback in the queries because tiles, counts, genre pages, lists,
radio, mixes and smart playlists all read `track_genre` by its indexes: nothing else has to know. Files are never
changed.

A genre the library has under another spelling ("Hip-Hop", "hip hop", "HipHop"; "R&B", "RnB"; "Drum & Bass", "drum and
bass") is that one, with its ID and name. At most three a song, those the files use already first: MusicBrainz often has
many with a vote or two each, and a song belongs on the tile its like are on.

## IDs

An ID the database holds always wins: `music_key` keeps every artist, album and track ID by key, and a genre keeps the
ID of its row, so a library first scanned under another namespace (before 21 Dec 2026) keeps its IDs.

A frozen scheme, so a rescanned library gets the same IDs and a
household's phones, history and playlists keep pointing at the same things: `<prefix>_` + the first 80 bits of
SHA-256 over `catodi:1:<kind>:<key>` (plus `\n<salt>` when taken: the path below the library folder and a counter)
in lower-case RFC 4648 base32. Prefixes `ar_` artist, `al_` album, `tr_` track, `ge_` genre. Keys strongest first:
track `mbt:<id>`, `mbr:<recording>:<release>`, `t:<album artist>|<album>|<disc>|<track>|<title>`; album `mb:<release>`,
`t:<album artists>|<album>` (or `t:various|…`, or `d:<folder>|…` when nothing says whose album it is); artist
`mb:<id>`, `n:<name>`; genre the normal form of its name. `norm()` (NFKD, no marks, lower case, punctuation runs to one
space) is frozen. These IDs are not packages/ids catalogue IDs (`parseId` does not know their prefixes); clients treat
them as opaque strings. Golden values: `mintId("artist", "n:ada vale")` = `ar_ry6nwykqfdjunuii`,
`mintId("track", "t:x|y|1|1|z", "a/b.flac#1")` = `tr_ogi4xnq63gb4t266`.

## Loudness (`music.loudness`)

Queued after every place run. Tracks with neither track nor album ReplayGain and no measurement of their current audio
(a read for the tag rules alone keeps it: same file, size, mtime and audio fingerprint) are measured with ffmpeg's
`ebur128=peak=true` (D21's audio ffmpeg, `ffmpeg` on PATH), at most 2 minutes a run, then the rest is queued; a failed
file is stamped too, so it is tried again only after it changes. An album's LUFS is the duration-weighted energy mean
of its measured tracks, once all are measured; a place run redoes it for every album it touches. No setting (measuring
once per file costs little and every player needs it).

## Left out

The admin-edited tag-mapping file (built-in rules only; W7.4 decides with principle 2), the folder watcher (core's
hourly scan), the scan routes (core.files' `library_scan`), an in-memory scan status.

## Tests

`scan.test.ts` on the generated fixture library (`fixtures.ts`, ffmpeg on PATH): tags, credits, MusicBrainz IDs,
ReplayGain, multi-disc, compilation, soundtrack, untagged; golden IDs; a no-change rescan reads nothing in well under
a second; renames, retags, a corrected album title, retag and move at once, a file gone and back, gone for good and
back, copies, an unmounted folder, swapped names, keys only added; loudness; the probe. `names.test.ts` for the
splitter; `read.test.ts` for the folder cover and the artist picture (artist folder, disc folder, library folder).
