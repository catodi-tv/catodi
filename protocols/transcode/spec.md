# Transcode worker protocol, version 2

The calls between a transcode worker and the server (architecture §12). `index.ts` holds the zod schemas both
sides parse every body with; `PROTOCOL` is the one number. A worker whose number differs is refused at
registration (`409 worker.protocol-mismatch`); there are no ranges before v1 (principle 5). Raise the number on
any breaking change and update server and worker in the same wave. Internal: no conformance kit. Version 2 (W5.5):
`prepare` became its own `PrepareSpec` (one MP4 for a download) instead of a `TranscodeSpec` kind.

Every call but the two enrolment calls carries `Authorization: Bearer ctk_w_…`. JSON is camelCase; durations end
in `Ms` or `S`. Errors are problem+json with a stable `code`.

| Call | Body → answer |
|---|---|
| `POST /api/v1/workers/enrolments` | `EnrolStart { name }` → 201 `Enrolment { deviceCode, userCode, expiresInS, intervalS }` |
| `POST /api/v1/workers/enrolments/token` | `EnrolPoll { deviceCode }` → 200 `{ token }` once approved (shown once), 202 `{ pending: true }`, 404 when expired |
| `POST /api/v1/workers` | `Register { version, protocol, name, capabilities, sameHost }` → 201 `{ workerId, protocol }` |
| `POST /api/v1/workers/{wk}/claims` | `ClaimRequest { freeUnits, kinds, holding, parallel? }` → 200 `ClaimedJob`, or 204 after a 25 s long poll |
| `POST /api/v1/workers/{wk}/jobs/{jb}/attempts/{a}/heartbeat` | `{ progress?, lastSegment?, capture?, stalledMs? }` → `{ leaseUntil, cancel, capture?, throttle?, restartAt? }` |
| `PUT  …/attempts/{a}/outputs/{name}` | raw bytes → 204. Idempotent; `name` matches `OUTPUT_NAME` |
| `POST …/attempts/{a}/complete` | `{ result?, capture? }` → 204 |
| `POST …/attempts/{a}/fail` | `{ code, message, retryable, capture? }` → 204 |

- **Fencing.** `{a}` is the attempt number from the claim. A call from an attempt that no longer holds the job
  (lease expired and claimed again, cancelled, finished) gets `409 job.attempt-stale`; the worker stops that attempt
  and sends nothing more for it.
- **Leases.** `leaseMs` comes with the claim (10 s live, 60 s otherwise); the worker heartbeats every third of it.
  `holding` lists the jobs the worker runs: the server never hands them to it again, even with an expired lease
  (a stall of the worker), and a heartbeat that comes late renews the lease of the same attempt. It lists all of
  them: a running job claimed by the worker but not listed is one whose claim answer it gave up on (a long poll it
  aborted) or a restart lost; the claim hands it back at once as a new attempt. NVENC's session cap counts only the
  listed jobs. `stalledMs`: the
  worker's worst event-loop stall since its last heartbeat, when one reached 500 ms.
- **Parallelism.** `parallel` (`{ trickplay: 5, keyframes: 8, fingerprint: 3 }`): how many attempts of each
  self-tuned kind the worker runs at once now (workers/transcode/spec.md "Self-tuning"). The server keeps it in
  memory per worker, shows it on the worker list and sizes the sprite backfill by it (video.playback).
- **Kinds.** `live`, `prepare`, `trickplay`, `subtitles`, `probe`, `keyframes`, `fingerprint`, `selftest`, `repack`; the server queues them
  as `transcode.<kind>`. A worker claims only kinds it listed in its capabilities.
- **Specs say what, workers decide how.** `JobSpec` is one of:
  - `ProbeSpec`: the file to probe.
  - `FingerprintSpec`: the file, its audio track, and how many seconds of its start (`headS`, 600) and end
    (`tailS`, 300) to hash; the worker decodes them to mono PCM and hashes them with `packages/fingerprint`.
    Completes with `FingerprintResult` (`head`, `tail`, `tailStartMs`, `durationMs`).
  - `KeyframesSpec`: the file whose first video stream's keyframe times to list; completes with `KeyframesResult`
    (`timesMs`, ascending, from the container's start as `-ss` counts). D19.
  - `TranscodeSpec` (`live`): `sourceVideo` (codec, bit depth, HDR kind, DV profile and its base-layer
    compatibility id `dvCompat`, interlaced, from the server's stored probe), `video` (`{ copy: true }` for direct
    stream, or codec, size, bitrate, `tonemap`, `deinterlace`, and `hdr` (`hdr10` or `hlg`, PLAY-9): the HDR kept as
    10-bit HEVC Main 10, BT.2020 with its transfer, only with `codec: "hevc"` and no tone map), `audio`
    (`{ track, copy: true }`, or track, AAC or E-AC-3, channels, bitrate), `burnIn` (`{ track, image, source? }`:
    a sidecar subtitle file is `source`, with track 0), `segmentS` (6), `startSegment`, `segmentType` (`fmp4`; `ts` only for the fallback
    profile), and with a copied video `cuts` (the keyframe times): then segment n is the source's GOP n, and
    `startSegment` and `restartAt` count GOPs (D19). Its video, audio and burn-in parts are exactly `decide()`'s `Target` (`packages/playback-decision`).
    Outputs `init.mp4` and `seg_00042.m4s` (or `seg_00042.ts`); ffmpeg's own playlist is never served.
  - `PrepareSpec` (protocol 2): one progressive MP4 `prepared.mp4` with `+faststart` for offline downloads and
    TV-safe prepared versions (video.playback, W6.10): the
    video copied or encoded as in `TranscodeSpec` (no forced keyframe cadence), 1–16 audio tracks (each copied or
    encoded; the first is the default track, each keeps the source's language tag), no subtitles and no burn-in.
    Heartbeats carry `progress` (`done` and `total` in seconds of the source); handed over once complete, and the
    job completes without a result.
  - `TrickplaySpec`: one frame every `intervalS` (10), `width` (320) wide, `cols` × `rows` (10 × 10) per JPEG sheet
    `sprite_00000.jpg`; completes with `TrickplayResult`.
  - `SubtitlesSpec`: text subtitle tracks (`tracks`, indexes among the source's subtitle streams) and text sidecar
    files (`sidecars`, each `{ track, source }`, `track` its index among the version's subtitle streams, PLAY-14)
    to `sub_<track>.vtt`; completes with `SubtitlesResult` (cues per track, failed tracks by
    code). Image subtitles are never extracted; they are burned in.
  - `RepackSpec`: one film of a Blu-ray disc image as `repacked.mkv`, nothing re-encoded: the image (`source`), the
    disc's `playlist`, how long it runs (`durationS`) and its `tracks` in order (`pid`, `kind`, `lang` in ISO 639-2,
    `pcm`: Blu-ray PCM, which becomes FLAC). The server reads those off the disc (video.health): ffmpeg gives no
    languages. Only a same-host worker gets one. Heartbeats carry `progress`; it completes without a result.
  - `SelftestSpec`: golden-set case IDs, each with an optional `source`; completes with `SelftestResult`.
- **Source.** `path` is the server's absolute path; a worker whose media mount differs maps it (W3.3). `url` is
  for a worker on another machine without that mount (protocol 3): a path on the server, `/s/<signature>/job/<jb>/<a>/<n>.<ext>`,
  `n` counting the job's files as `sourcesOf` lists them. It answers byte ranges, only while that worker holds the attempt.
- **Capabilities.** Besides backend, host, ffmpeg, device, driver, kinds and units, a probed worker sends `encode`
  (codecs it encodes), `encodeHdr` (codecs its probe encoded as 10-bit HDR: HEVC Main 10, PLAY-9), `tonemap` (HDR
  kinds whose self-test case passed, never assumed) and `sessionCap` (NVENC). All are optional so an unprobed CPU
  worker still registers. A live job with `video.hdr` is claimed only by a worker with that codec in `encodeHdr`.
- **Probe results** keep per video stream the DV profile, its base-layer compatibility id (`dvCompat`, ffprobe's
  `dv_bl_signal_compatibility_id`: 1 HDR10, 2 SDR, 4 HLG, 6 HDR10 for profile 7) and the sample entry
  (`codecTag`: `hvc1`, `hev1`; absent in Matroska).
- **Heartbeats.** The body carries `progress`, `lastSegment` (live: the highest segment written; a
  same-host worker writes without uploading, so this is how the server learns it) and, once after an answer asked
  for it, `capture`. The answer:
  - `cancel: true`: stop the tool, send nothing more for the attempt.
  - `throttle: true` pauses ffmpeg (SIGSTOP) while it is far ahead of the player; `false` resumes it (SIGCONT);
    absent keeps the state. Catodi's server sends it on every live answer (an answer can be lost); the worker acts on
    a change only. A paused attempt keeps heartbeating.
  - `restartAt: n`: stop ffmpeg and start it again at segment `n` in the same attempt and folder (a far seek).
    Segments already written stay. Sent once.
  - `capture: true`: send the capture (argv so far, stderr tail, `exitCode: null` while running) with the next
    heartbeat; a tool that already ended sends it with `complete`.
- **Preemption.** Live work beats batch work (`prepare`, `trickplay`, `keyframes`, `fingerprint`, `selftest`); `probe` and
  `subtitles` are light and run beside the units (the worker decides, `workers/transcode`). While only batch
  attempts run, the worker counts their units as free for claims of kind `live` only; a claimed live job pauses
  (SIGSTOP) batch attempts until enough units are free again. Paused batch attempts keep heartbeating, so they keep
  their lease. No protocol change: the worker decides.
- **Capture.** `argv`, `exitCode`, `signal`, `stderrTail` (the last 200 lines, at most 64 KB) and `durationMs`.
  Sent with every `fail`, with `complete` or a heartbeat when an answer asked for it. The server masks tokens and
  `/s/` paths before storing it.
- **Outputs.** One cache folder per attempt: `outputDir(cache, jobId, attempt)` = `<cache>/jobs/<jb>/a<n>`. A
  same-host worker writes there directly; others upload with `PUT`.
- **Results.** A `probe` completes with `ProbeResult` (container, duration, size, bitrate, streams with codec,
  profile, level, bit depth, size, HDR kind, DV profile, interlaced, channels, language as tagged, title, default,
  forced and hearing-impaired flags). Each kind's result must parse as its schema, or the server refuses it.

## Golden set (`golden.ts`)

The self-test every worker runs at start, after a worker, ffmpeg or driver change and nightly, and the release matrix runs
on every real backend (architecture §12, §16). `GOLDEN` lists 14 cases: SDR H.264, HEVC and AV1 encodes, HDR10
4K tone-map, HLG, Dolby Vision 8.1 and 5, AV1 10-bit decode, interlaced H.264, PGS burn-in, text subtitles to
WebVTT, TrueHD and DTS audio with the video copied, and trickplay. Each case names:

- `input`: a clip the worker generates itself (codec, size, bit depth, HDR, interlacing, audio, subtitle tracks,
  4 s), or `null` for the Dolby Vision cases, which ffmpeg cannot generate. Those run only with a `source` (the
  matrix and W3.10 pass a test-media file) and are `skipped` otherwise.
- `run`: the live target, the subtitle tracks, or the trickplay grid.
- `check`: output codec, SDR colour (BT.709, 8-bit 4:2:0), minimum SSIM against the CPU reference, minimum speed (a Dolby
  Vision 5 tone map under real time is `unsupported`, `selftest.too-slow`), audio codec, WebVTT count or sprite
  count. Every case also needs ffmpeg to exit 0 and the output to last the input's duration within one segment.

Outcomes: `pass`, `fail`, `unsupported` (the backend refuses on purpose: `buildArgv` threw
`transcode.unsupported`), `skipped`. `EXPECTED` says, per case and backend, `pass` or `unsupported` on the reference
GPU (Arc A750 for VAAPI and QSV, RTX 40 or newer for NVENC, M4 for VideoToolbox). The server uses only what passed:
`Capabilities.tonemap` lists an HDR kind only after its case passed (no HDR switch, architecture §4). A real run
that disagrees with `EXPECTED` changes the table in the same commit as the fix, with the reason. The SSIM floors
(0.95, tone-mapped 0.85) come from the first real runs (W3.3: CPU, the Arrow Lake iGPU over VAAPI
and QSV, the RTX 5090 over NVENC); Dolby Vision 5's 0.7 proves a whole picture only, as no CPU filter reads the RPU
(right colours land at 0.79 to 0.98, a picture with dead colour planes cannot pass 0.67); the burn-in case also checks that the subtitle box is visible at 1 s.

## Version

Wave 3 (M3) finished version 1 with additive changes only: new optional fields, new kinds and new spec shapes. The
one shape that changed, `TranscodeSpec.burnIn` (an index, now `{ track, image }`) and `audio` (now also
`{ track, copy }`), was never sent by a server (no live job ran before M3), so `PROTOCOL` stays 1.
