# Playback decision

`@catodi/playback-decision` (architecture §12): a pure `decide(versions, deviceProfile, limits)` that says how one
copy plays on one device. No I/O, no clock, no framework; only zod. Shapes in `index.ts` (W3.1), `decide` in
`decide.ts`, the quirks table in `quirks.ts` (`applyQuirks(profile)` gives the profile as decided on and the ids
that applied, for playback reports), reference device profiles in `reference.ts` (`@catodi/playback-decision/reference`,
for tests, W3.10 and the matrix), reason texts in `packages/i18n` (W3.2). The server (`video.playback`), MCP `playback_diagnose`
and `tools/replay-report` call it; the contract reuses its schemas, so a client sends exactly what `decide` reads.

## Inputs

- **`versions`**: the chosen copy's versions (`VersionInput`: container, bitrate, streams with codec, profile,
  level, size, bit depth, HDR kind, DV profile, channels, interlaced, sidecar flag; `keyframes: false` while the
  server has no keyframe index for the file), best first as the catalogue
  orders them. It runs **within the copy**: language and edition were chosen before (packages/lang copy rule, the
  person's pick), and `decide` never changes them.
- **`deviceProfile`** (`DeviceProfile`): what the client measured at runtime: platform, model, model year, OS,
  direct-play containers, HLS (native, MSE, fMP4), video decoders (codec, max size, profiles, max level, bit depths,
  ranges, DV profiles, interlaced), audio decoders (codec, max channels), WebVTT and ASS drawing, bandwidth
  estimate, network. Clients report what they saw and never patch quirks into it.
- **`limits`** (`Limits`): what the household's workers can do right now (codecs encoded, HDR kinds tone-mapped by
  a passed self-test, DV 5, `maxHeight`: the tallest output they encode in real time, 1080 with only CPU workers),
  plus the chosen audio track and subtitle.

## Rules (in this order)

1. **Quirks.** Apply the quirks table for `platform`, `model` and `modelYear` to the profile. Each entry has an id,
   what it removes or caps, and the vendor document it comes from (LG webOS developer specs for the C1, Samsung
   Tizen specs, Android `MediaCodecList` and ExoPlayer docs, Apple AVFoundation and HLS authoring spec, MDN and
   Media Capabilities for browsers), or a measurement on the real device where it contradicts its vendor's table. No entry from another media server's code.
2. **Per version, best first**, the first that plays wins; among equals, direct play beats direct stream beats
   transcode:
   - **Direct play** when the container is in `containers`, the video passes (codec, profile, level, size, bit
     depth, range or a DV profile the device lists, interlaced only if allowed), the chosen audio passes (codec,
     channels) and is the track a player picks in the file on its own (the default-flagged one, else the first:
     a TV's `<video>` and Chrome have no track choice; reason `audio-track` otherwise) (a version's own `audioTrack` overrides the limits' one, which is counted on the first version: another version may list its tracks in another order), the bitrate is under 80 % of `bandwidthKbps` (when known), and the chosen subtitle is text the
     player draws (WebVTT side track) or none. Containers match any member of ffprobe's family name
     (`matroska,webm`, `mov,mp4,…`); a device that lists `webm` but not `matroska` takes only WebM's codecs.
   - **Direct stream** when only the container, the audio or the bitrate headroom of the audio fails: HLS with the
     video copied (`Target.video = { copy: true }`); the audio is copied when it passes, else AAC stereo (or E-AC-3
     5.1 when the device lists `eac3` and the source has more than 2 channels). Only what HLS carries is copied
     (Apple HLS authoring spec 1.5, 1.39, 2.2, 2.5, 2.25): video H.264 only in TS; in fMP4 H.264 and HEVC for a
     native HLS player, plus AV1 and VP9 for an MSE-only player (hls.js: MediaSource takes what the browser decodes).
     VP9 is in no vendor's HLS list and LG's webOS 6.0 streaming page names no AV1 for HLS ("formats not mentioned
     are not supported"), so a native player gets neither copied and they are transcoded instead; a device with both
     paths counts as native, since the client may pick either. Audio AAC, AC-3, E-AC-3, FLAC, ALAC, MP3 in fMP4, no
     FLAC or ALAC in TS. When only the bitrate is over and swapping the sound for AAC stereo (rough rates per codec)
     brings it under, that is a direct stream too. The video is copied only with a keyframe index (`keyframes` not
     false, D19: its segments are the source's GOPs); without one it is transcoded. An AVI's sound is never
     copied (its coarse index starts a copied track seconds early after a seek, W3.10).
     A profile with `loadFailed` (the player refused this playback's file or copied stream before its first frame)
     never plays directly or as a direct stream: reason `load-failed`, then the transcode below.
   - **Transcode** otherwise: H.264 unless the device takes HEVC and a worker encodes it and the source is above
     1080p (and `maxHeight` allows more than 1080p); size capped at the device's, the source's and `maxHeight`; bitrate from a size ladder capped by the bandwidth;
     **HDR kept (PLAY-9)** when the device shows the source's range (HDR10, HLG, or the base of a DV 7/8 file; HDR10+
     keeps its HDR10) in HEVC Main 10 (`ranges`, 10 in `bitDepths`, `Main 10` in `profiles` when listed) over fMP4 HLS
     and a worker encodes it (`Limits.hdr`, a worker's probe passed its Main 10 trial), and no subtitle is burned in
     (drawn at SDR white, the screen's peak in PQ or HLG): then the codec is HEVC,
     `tonemap` false and `video.hdr` the kind kept; otherwise `tonemap` for every HDR source (the `video-range` reason
     says when the device itself could not show it); `deinterlace` for every interlaced source (an encode is progressive; the
     `interlaced` reason says when the device could not show fields); `burnIn` for an image subtitle, or any
     subtitle when the player draws no WebVTT. ASS on a player without `ass` becomes WebVTT and loses its styling
     (no new stream: a text subtitle switch only changes `selected`).
   - **Ranges:** Dolby Vision 7, 8 and 10 (AV1) fall back to their base layer on a device without that DV profile, by its
     compatibility id (`dvCompat`, PLAY-10): 4 is HLG (8.4, phone clips), 2 SDR (8.2), anything else HDR10 (8.1,
     10.1, and 6 for profile 7); a tone map follows the same base. DV 5 and 10.0 have no base, so they need a DV 5 tone map
     (`dv-profile` reason). A tone map of DV 5 or HLG is made at 1080p at most (`PLACEBO_MAX_HEIGHT`): an integrated
     GPU makes 4K at 0.6x. HDR10+ falls back to HDR10.
   - **Per-container limits (PLAY-11):** a video decoder's `containers` (played directly only from those) and `tags`
     (sample entries it takes) fail the `container` check for direct play only, so such a file is remuxed into HLS
     (whose HEVC the worker always tags `hvc1`). The quirks set them; a client may report them too.
   - **Among versions:** the first (best) that plays wins; a later version of the same height and range wins when it
     plays more directly.
3. **Unsupported** when a needed step has no worker (`no-worker` with `need`: an encoder, or a tone map of `hdr10` or
   `hlg`; `dv5-no-worker` for DV 5: the file needs another version), or the device plays no HLS and no version plays directly (`hls-unavailable`).
4. **Segments:** `fmp4` unless `hls.fmp4` is false, then `ts`.

A quirk is named (`quirk` reason, first) only when deciding without it gives a better mode. Every step that moved
away from direct play adds a `Reason` (`code` plus `params`). Codes are the `ReasonCode`
enum; texts live in `packages/i18n` as `playback.reason.<code>` in en, de, it, fr, es, in plain words ("This TV
cannot play TrueHD sound, so the sound is converted.").

## Shapes the protocol shares

`Target` is the video, audio and burn-in part of `TranscodeSpec` (`protocols/transcode`), field for field, plus
`segmentType`. Packages may not import protocols, so the shape is written twice; `video.playback` maps one into the
other and its typecheck fails when they drift. `DevicePlatform` repeats the contract's `Platform` for the same
reason.

## Quirks

| Id | Platform | What | Source |
|---|---|---|---|
| `webos6-no-truehd` | webOS, 2021 | No TrueHD | LG webOS TV 6.0 video and audio formats |
| `webos6-no-dts` | webOS, 2021 | No DTS (the 6.0 table names it for MKV; the C1 plays it silent) | Measured on the C1, 28 Nov 2026 (C1-4) |
| `webos6-no-opus-flac-in-video` | webOS, 2021 | Opus and FLAC only in audio-only files | same |
| `webos6-hevc-level-5.1` | webOS, 2021 | HEVC up to level 5.1, 3840×2160 | same |
| `webos6-h264-level-5.1` | webOS, 2021 | H.264 up to level 5.1, 3840×2160 | same |
| `tizen2021-no-dts` | Tizen, 2021+ | "The DTS Audio codec is not supported on 2021 TVs." | Samsung 2021 TV video specifications |
| `tizen2021-no-truehd` | Tizen, 2021+ | No TrueHD | same |
| `tizen2021-vc1-level-3` | Tizen, 2021+ | "VC-1 AP L4: Not supported." | same |
| `webos6-vp9-mkv-only` | webOS, 2021 | VP9 only in Matroska | same |
| `tizen2021-hevc-containers` | Tizen, 2021+ | "HEVC: Supported only for MKV/MP4/TS containers." | Samsung 2021 TV video specifications |
| `apple-hevc-hvc1` | iOS, Safari | HEVC files as `hvc1` (or `dvh1`), not `hev1` (1.10) | Apple HLS authoring specification |
| `apple-hevc-level-5.1` | iOS, Safari | "Profile, Level, and Tier for HEVC MUST be less than or equal to Main 10 Profile, Level 5.1, High Tier." (1.6b) | same |

Android (ExoPlayer, `MediaCodecList`), iOS (AVPlayer) and browsers (Media Capabilities, MSE) report what they
decode at runtime, so they have no entries; their HLS limits are rules above, not quirks.

## Tests (W3.2)

Table tests over every test-media class × every reference device profile (C1 2021, a Tizen TV, Android ExoPlayer
phone, Android TV, iPhone AVPlayer, Safari, Chrome, Firefox), with the expected mode and reasons in a reviewed
snapshot (`__snapshots__/decide.test.ts.snap`); class fixtures in `classes.fixture.ts` are written from an ffprobe
run over the read-only test library. Rule tests for each branch above; the reason texts present in de, it and en
with every placeholder filled by the params (the i18n missing-key test covers fr and es).
