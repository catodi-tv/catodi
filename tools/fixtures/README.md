# tools/fixtures

`bun run fixtures [outDir]` writes the video fixture library to `./.fixtures` (gitignored). `library.ts` is the
manifest: tests import it to know which files, streams, languages and subtitles to expect. Needs ffmpeg 7 on
`PATH` (in the agent container: prepend `.local/tools`; `sh tools/setup-local.sh` fetches it). About one second on one core.

| File | Covers |
|---|---|
| Paper Lanterns (2019).mkv | h264; AAC eng, ger and one with no language tag; SRT eng, forced SRT eng, ASS ger, PGS ita; sidecar `.fre.srt` |
| Glass Harbour (2021).mkv | HEVC Main 10, HDR10 (PQ, BT.2020, mastering display and content light level); E-AC-3 5.1 |
| Quiet Orbit (2023).mkv | AV1, Opus ita, SRT ita |
| Small Hours (2020).mp4 | h264 + AAC eng/ita + mov_text in MP4 (faststart), the browser direct-play case |
| Long Night (2018) {edition-…}.mkv | Two editions of one film with different runtimes |
| Harbour Lights - S01E01/E02.mkv | Two TV episodes |

Notes and limits:

- **Reproducible per ffmpeg build.** Bitexact flags, single-threaded encoders, no metadata, fixed inputs: the same
  ffmpeg gives the same bytes every run (the test builds twice and compares hashes). A different ffmpeg or x264/x265
  version may give different bytes, so never pin hashes across machines.
- **Untagged audio** has no language element at all. Matroska's spec default for a missing language is `eng`, so a
  scanner must treat "missing" as unknown, not as English. ffprobe shows no `language` tag.
- **Image subtitles:** ffmpeg cannot render text into bitmap subtitles, so `pgs.ts` writes a minimal HDMV PGS
  (`.sup`) cue by hand (one framed box, 0.5 s to 1.5 s) and ffmpeg muxes it unchanged. ffmpeg's decoder reads it;
  real Blu-ray players were not tried. VobSub (dvd_subtitle) is not covered.
- The AAC encoder delay gives MKV files a start time of about -0.02 s, as real encodes have.
- Every cue runs from 0.5 s to 1.5 s, so every file is at least 2 s long.
