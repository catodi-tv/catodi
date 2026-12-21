# Spike: CMAF/fMP4 HLS with native `<video>`

`./generate.sh` writes a 60 s lavfi stream (1080p25 H.264 High 4.1, AAC stereo 48 kHz, muxed, 6 s fMP4 segments,
VOD playlist) to `out/`. Serve this folder over http and open `index.html`; it plays muted, seeks to 31 s after
2 s of playback, and prints `canPlayType`, events, size and any error (also in `window.spikeResult` for CDP).

On the C1: `ares-launch` a hosted copy, or open the page in the TV browser, then read `window.spikeResult` over
`ares-inspect`. Result: see `../README.md`.
