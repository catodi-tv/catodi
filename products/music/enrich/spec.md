# music.enrich

Builder: W7.1. Needs `core.db`, `core.jobs`, `core.settings`, `core.audit`, `music.library`. A background queue that
asks MusicBrainz, Wikipedia, Wikidata, Wikimedia Commons and AcoustID about what the scan found; it writes only its own tables (`enrich_item`,
`artist_info`, `artist_discography`, `album_info`, `track_info`), keyed by the stable music IDs, and never mints,
merges or changes an ID.

- **Job** `music.enrich`, hourly and when someone opens an artist's or album's extras: seeds every album, every album
  artist and (with AcoustID) every track without a MusicBrainz ID, then works the due items, albums first, for at most
  2 minutes. Done items come back after a year (albums), 30 days (artists, discographies grow; 7 days for those somebody
  plays most or follows, `weekly`, called by the Discover page) or ten years (tracks);
  "none" after 90 days; a failed item backs off doubling up to 7 days.
- **MusicBrainz**: one call at a time, at least a second apart, server-wide, `User-Agent: CatodiMusic/<v> ( <public
  URL> )`; 503/429 back off (Retry-After honoured); a short wait inside the run, a long one ends it.
- **Albums**: by the release ID in the tags, else a release-group search by title and album artist (a compilation
  without a release ID is never searched). Editions: albums of one release group are grouped; the primary (most
  tracks, then lossless, then resolution and bitrate) stays primary while it is in the library; albums sharing a
  release ID are discs of one release, not editions. The library reads hide non-primary editions in lists.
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
  unless it was looked up recently), admin `getEnrich` and `startEnrich` (retry what failed, run now); tool
  `music_enrich` (admin.write).
- **Left out**: a Cover Art Archive fallback (no reader).

Tests: `enrich.test.ts` against fake services and a fake clock on the fixture library (what it learns, the photo and
its credit from a Commons fixture answer and Commons' host rules, the
one-a-second limit, edition grouping, no library row changes, the switch, an unreachable MusicBrainz, bumping,
AcoustID).
