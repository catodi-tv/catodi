# music.enrich

Builder: W7.1. Needs `core.db`, `core.jobs`, `core.settings`, `core.audit`, `music.library`, `music.scan`. A
background queue that asks MusicBrainz, Wikipedia, Wikidata, Wikimedia Commons and AcoustID about what the scan found;
it writes only its own tables (`enrich_item`, `artist_info`, `artist_discography`, `album_info`, `track_info`), keyed
by the stable music IDs, and never mints, merges or changes an ID. The genres it learns reach the songs through
music.scan (`fillGenres` after each run; scan spec "Genres"), still the one writer of the library's tables.

- **Job** `music.enrich`, hourly and when someone opens an artist's or album's extras: seeds every album, every album
  artist, the main artists of songs that have no genre yet and (with AcoustID) every track without a MusicBrainz ID,
  then works the due items, albums first, for at most 2 minutes. Done items come back after a year (albums), 30 days
  (artists, discographies grow; 7 days for those somebody plays most or follows, `weekly`, called by the Discover page)
  or ten years (tracks); "none" after 90 days; a failed item backs off doubling up to 7 days.
- **MusicBrainz**: one call at a time, at least a second apart, server-wide, `User-Agent: CatodiMusic/<v> ( <public
  URL> )`; 503/429 back off (Retry-After honoured; the first four in a row wait only that long, then the pauses grow);
  a short wait inside the run, a long one ends it, and the next run starts when the wait is over (one such run waits at
  a time). MusicBrainz turns searches away far sooner than lookups, so what needs no search is looked up (an artist's
  known releases, IDs).
- **Albums**: by the release ID in the tags, else by title (`match.ts`, `pickAlbum`): first among the artist's known
  release groups (`artist_discography`, no call), then one release search, whose answers carry track counts. "(feat.
  …)" and what names an edition ("Deluxe", "Remastered", "Atmos Mix", "- Single") are left out of the comparison,
  "(Live)", "(Remix)" and "(X's Version)" are not. An album and the single of its title track share a name at
  MusicBrainz: the number of songs, the track numbers and the song's own title tell which one it is. A compilation is
  searched under "Various Artists" and, when all its songs are one artist's (a store files a single song so), under
  that artist; a soundtrack also under any credit. What is not credited to the album's own artist must have exactly as
  many tracks (and the year, when others share the title); a few songs of a compilation count only with the same title
  and year, and when they are by several artists or the title says soundtrack. Two as likely, or a title-track single
  of which only the album is known: no match, and an older match goes. Editions: albums of one release group are
  grouped; the primary (most tracks, then lossless, then resolution and bitrate) stays primary while it is in the
  library; albums sharing a release ID are discs of one release, not editions. The library reads hide non-primary
  editions in lists.
- **Genres**: MusicBrainz' genres of the release group and of the artist come with the calls above (`inc=genres`), each
  with its votes; kept (`album_info.genres`, `artist_info.genres`) most votes first, without those that have less than
  half the votes of the first.
- **Artists**: the tag's or the release credit's MusicBrainz ID, else a name search; links, life span, area, every
  release group but bootlegs and promos (5 pages of 100), and the English Wikipedia lead through the Wikipedia or Wikidata link.
- **Artist photo**: the Wikidata item's image (P18), asked once with the biography; Commons' `imageinfo` gives a
  960-pixel thumbnail on thumb.wikimedia.org (a standard size Commons keeps ready; an original that is smaller comes
  from upload.wikimedia.org) and the credit from `extmetadata`
  (`Artist` as plain text, `LicenseShortName`, the description page on commons.wikimedia.org; no other host is
  followed). The thumbnail (5 MB cap) is saved as `$CATODI_DATA/artist-photos/<ar>.jpg`, the credit in `artist_info`.
  Every call goes through the Wikipedia line (one a second, the User-Agent, the switch). An item with no image any
  more drops the photo; one that could not be fetched keeps the old one and comes back sooner. No setting of its own:
  `enrich.enabled` covers it. music.library shows it when the artist folder has no picture of its own. A remembered
  ID with no tag ID behind it whose MusicBrainz names share no word with the artist's (scan `otherPerson`) is dropped
  with its info and discography; the next refresh searches the name.
- **AcoustID**: only with the secret `enrich.acoustidKey` set, only for tracks with no MusicBrainz ID: `fpcalc`
  (chromaprint, in the image) and a lookup; the key goes in the POST body, never a URL.
- **Settings**: `enrich.enabled` (default on; off means no call leaves the server) and `enrich.acoustidKey` (secret,
  the household's own free key). No separate switch: the key being set is the switch.
- **Routes**: `getArtistExtras`, `getAlbumExtras` (the viewer must see it; they move it to the front of the queue
  unless it was looked up recently), admin `getEnrich` and `startEnrich` (retry what failed, run now; the status also
  counts what was not found and the songs still without a genre); tool `music_enrich` (admin.write).
- **Left out**: a Cover Art Archive fallback (no reader); ISRC and barcode tags (every file would be read again for
  them, and what the title search misses MusicBrainz mostly does not have at all).

Tests: `enrich.test.ts` against fake services and a fake clock on the fixture library (what it learns, the photo and
its credit from a Commons fixture answer and Commons' host rules, the one-a-second limit, edition grouping, which
release group an album is, genres from MusicBrainz onto songs without one, no library row changes, the switch, an
unreachable MusicBrainz, bumping, AcoustID).
