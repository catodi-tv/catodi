# Spikes

One line per spike question: verdict, or "pending on device".

| Spike | Question | Verdict |
|---|---|---|
| [tv-hls](tv-hls/) | Does native `<video>` play a CMAF/fMP4 HLS stream (muxed H.264 + AAC, 6 s segments) and seek across segments? | Works in Chromium 156 here (`canPlayType` "maybe", plays 1920x1080, seek to 31 s clean). **Pending on device**: the C1 (Chromium 79 plus webOS's own HLS pipeline) and Tizen in the emulator, which decide whether hls.js is needed. |
| [tv-hls](tv-hls/) | Is hls.js needed on the C1? | **Pending on device.** Plan per architecture §13: native first, hls.js lazy-loaded only when the native probe fails, so it stays out of the 120 KB first-paint budget. |
| [tv-discovery](tv-discovery/) | Can tv-web find the server on webOS and Tizen with no typed address? | **Works with limits** (design and tested code): neither platform offers discovery to web apps, so remembered address → own origin → sweep of the TV's /24 on port 7787. Fallback named: TV code/QR approved from a phone (M1), typed address last. On-device timing **pending on device**; the server still needs CORS on `/api/v1/hello`. |
| tv-web budget | Does the shell fit 120 KB gz of JS in ES2019? | Works: 7.5 KB gzipped, `es-check es2019 --checkFeatures` passes. First render 208 ms in desktop Chromium; on the C1 over CDP **pending on device** (read `window.catodiFirstRender`). |
| tv-web .ipk | Does the shell package as a webOS app? | Works: `bun run package:webos` makes `tv.catodi.app_0.1.0_all.ipk` with ares-package 3.2.6. Install and run on the C1 via ares-cli **pending on device**. |
| [bun-launchd](bun-launchd/) | Does the `bun build --compile` darwin-arm64 worker survive 24 h of SIGSTOP/SIGCONT and kill cycles under launchd on the Mac mini? | **Pending on the Mac mini.** Binary cross-compiles here (`bun run build:darwin`, 89 MB); launchd plist in `deploy/launchd/`, 24 h cycle script `cycle.sh` ready. Go stays the named fallback if it fails. |
