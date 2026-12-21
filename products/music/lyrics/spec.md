# music.lyrics

Builder: W7.1. Needs `core.db`, `core.settings`, `music.library`. Route `getLyrics` (`GET /api/v1/tracks/{tr}/lyrics`,
signed in, the track must be visible to the viewer).

- Order: a sidecar `<file>.lrc` next to the audio (up to 1 MiB), then the tags (synced ID3 SYLT in milliseconds
  before LRC text before plain text), then LRCLIB when `lyrics.lrclib` is on (default on; reason: a household that wants
  no lookup to leave the server).
- `lyrics_cache` keeps what was found with the signature (size and mtime) of the file it came from: an edited `.lrc`
  or a retagged file is read again. LRCLIB "not found" is asked again only after 7 days; LRCLIB is called at most once
  every 1.4 s server-wide, a 429 or an unreachable LRCLIB pauses every call for a while and caches nothing; two people
  opening the same track make one call.
- LRC: repeated stamps, `[offset:]`, `[la:]`, word stamps removed. Errors: `404 lyrics.not-found`.
- No translation (three settings and a secret plus a per-person opt-in); W7.4 decides with
  principle 2 whether a household needs it.

Provides `get(track)` (music.guest reads the shared track's lyrics with it).

Tests: `lyrics.test.ts` (LRC parsing; sidecar, tag and fake LRCLIB on the fixture library).
