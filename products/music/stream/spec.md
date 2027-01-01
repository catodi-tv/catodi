# music.stream

Signed audio streams on `core/share` and the in-server audio transcode (D21: the `catodi-music` image carries an
LGPL audio ffmpeg, no worker). Needs `core.identity`. Contract: `packages/contract/music/playback.ts`
(`createMusicStream`).

## The library hook

music.stream reads no library table. `music.library` (W7.1) calls `streams.useTracks({ tracks(ids, who) })` at start:
the `PlayableTrack`s of `ids` that `who` may play (their libraries, the profile's limits), or every existing one for
`who: null` (a capability fetch, already checked when the URL was made). Until it is set, the stream routes answer
`server.internal-error` with "no track source" in the log. A kids profile (`kidsMaxAge` set) never gets an explicit
track (`music.filtered`), whatever the hook decided.

## Streams

- `POST /api/v1/music/streams { trackId, format?, maxBitrateKbps?, maxSampleRate? }` → `{ url, expiresAt, format,
  mimeType, seek, durationMs }`. `decide()` keeps the file as it is unless a limit forbids it (a hi-res original passes
  untouched); else Ogg Opus 128 (always 48 kHz), ADTS AAC 192, MP3 192 or FLAC, at most `maxBitrateKbps`, resampled
  to the highest common rate within `maxSampleRate`. Opus asked for with a limit below 48 kHz becomes AAC.
- The URL is a core/share capability path `/s/<exp>.<mac>/t/<track>/<params>.<ext>`: `params` is `o` (original) or
  `<kbps>[r<rate>]`; the extension is the real one, which renderers read the type from. The whole path is signed, so
  it opens one track in one format. It lives 6 hours (`STREAM_TTL_MS`, through `share.url(path, until)`), names no
  person and no device, and no session token is ever in it.
- `GET|HEAD /s/…/t/…`: originals with HTTP ranges (200, 206, 416; an invalid or multi-range header gets the whole
  file); transcodes piped from ffmpeg with `accept-ranges: none`, seeking with `?t=<seconds>` (outside the signature). A
  piped FLAC's header gets its total sample count (the track's length from `t`, at the output rate): a pipe leaves it
  "unknown", and the real Sonos Move takes such a stream for live radio and drops it on a pause, so Play on the speaker
  skipped the rest of the track (SONOS-2, measured 13 Dec 2026: the same stream with the count resumes in place).
  `cache-control: private, no-store`, `nosniff`.

`guestStream(sharer, input, until)` (music.guest, MU-6): the same answer for a sharer's `tr_` track as their own
POST /streams (same `decide`, their levelling), looked up with their libraries and no profile, signed to end by
`until` (the link's expiry) and at most `GUEST_SLACK_MS` (5 min) after the track would end, so a revoked link's
URLs stop soon. The library hook takes `{ libraries, profile }` for that.

## Limits and refusals

| What | Answer |
|---|---|
| Wrong MAC, another path, malformed | 404, no body |
| Expired | 410, no body |
| Track or file gone | 404 |
| More than 600 requests a minute per address (a refused token costs 20) | 429 with `retry-after` |
| 8 transcodes running (`MAX_TRANSCODES`) | 503 with `retry-after: 2` |
| A client that reads nothing for 120 s (`STALL_MS`) | the transcode is killed and the body errors (not a clean end) |

A disconnect kills ffmpeg (SIGKILL and our end of the pipe closed: on SIGTERM it keeps writing into the full pipe and never frees its slot). A failed transcode logs the track id, format and exit code: never a URL or a path.

Errors: `music.track-not-found` 404, `music.episode-unavailable` 404 (an episode that could not be fetched, or is not one of your podcasts), `music.filtered` 403. No settings, no MCP tools (nothing an admin runs).

## Levelling, gapless and crossfade (W14.7, MU-1, MU-2)

`GET|PATCH /api/v1/me/music-playback` (`music_playback_pref`, one row per person made on the first change): `levelling`
`album` (default) | `track` | `off`, `gapless` (default on), `crossfade` and `keepPlaying` (below). Every `POST /streams` answer carries `gainDb` (`level.ts`):
ReplayGain 2 tags first (album gain in album mode, else the track's), else the measured loudness against -18 LUFS,
never past the peak (tag peaks linear, measured true peak in dBTP), clamped to -24..+12 dB; null when off or unknown.
A renderer plays what it is given, so cast URLs carry the gain in the stream itself (MUSIC-4): `decide` with a gain
turns the original into a transcode in its own codec (FLAC stays lossless, MP3/AAC/Opus keep their bitrate up to
320k; a codec without an encoder here, such as ALAC or WAV, plays unlevelled) and puts `g<centi-dB>` into the signed
path; the transcode runs ffmpeg `volume`, and a raise also `alimiter` at -1 dBFS (no auto level), so it never clips.
Such a cast answer says `gainDb: null` (nothing to apply again) and `seek: "offset"`: the app's cast controller
(`apps/music/src/cast.ts`) seeks and resumes it by loading `?t=<s>` instead of a Seek into a pipe. Tests: the measured
loudness of what the fake renderer fetches in `rooms/cast.test.ts`, `decide` in `stream.test.ts`. The app applies it as a volume factor, so the web
player only turns down (ponytail: a boost needs Web Audio; add it if quiet tracks matter). Gapless: the web player asks
for the next track's stream while the current one plays and loads it into a second `<audio>`, which starts at the
end the first one's clock says (its own `ended` comes ~10 ms late) and the two swap roles (`apps/music/src/gapless.ts`,
MUSIC-30: a tone across the cut measured 30-160 ms of silence before, 0-11 ms after); a cast session tells the renderer
the next track early (`SetNextAVTransportURI`) unless the person turned it off. Opus transcodes keep their gapless trim.
The apps do the same with two expo-audio players (MU-2): the spare loads the next stream paused, its clock runs on
between the 250 ms status ticks so the handover is timed like the web's, and the lock screen moves to the player that
plays (the expo-audio patch keeps one notification id, so the foreground service never drops it). ponytail: a native
queue (ExoPlayer playlist, AVQueuePlayer) would be sample-exact; build it if a phone still leaves a gap.

`crossfade` (MU-1): seconds, `0` (off, the default) to `12`. **Reason:** some people want a mix or a playlist of
singles to run on like radio, and Spotify and Apple Music offer the same (1-12 s sliders, off by default); a gapless
album would be spoilt, so the next track of the same album (the next number, or the next disc's first) never fades,
nor does an episode, and a fade is never longer than half of either track (`gapless.ts` `crossfadeMs`). The handover
starts that long before the end and the two players turn down and up with equal power (`fadeGains`), web and apps
alike. Only originals (exact length) fade; a transcode, and a speaker (UPnP plays one stream), play on gapless. The
settings page offers off, 3, 6, 9 and 12 s. No MCP tool: a person's own choice, nothing an admin runs.

`keepPlaying` (on by default): when an album, playlist or queue ends, the device that plays goes on with similar songs
(`apps/music/spec.md` "Keep playing"). **Reason:** most people want the music to go on, as Spotify and Apple Music do
(autoplay, on by default); some want an album to end in silence. No MCP tool, as for `crossfade`.
Tests: `level.test.ts`, `prefs.test.ts`, `apps/music/src/gapless.test.ts`, `similar.test.ts`, `native-audio.test.ts`.

## Tests

`stream.test.ts`: decide, signed URL shape and lifetime, kids filter, ranges, refusals and expiry on an injected
clock, the limiter per address, opus/aac/mp3/flac out of a real ffmpeg on a generated tone, resampling, `?t=`, HEAD
without ffmpeg, the transcode cap and disconnects, the stall cut, no token in a log line.

## Episodes (W12.3)

`ep_` ids go to the episode source `music.podcasts` sets (`useEpisodes`) and come back as `PlayableTrack`s, so streams,
URLs and ranges are the same. `playable` (one play) asks it to fetch a missing episode; `tracks` (lists) never does.
