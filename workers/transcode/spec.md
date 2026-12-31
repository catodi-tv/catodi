# Transcode worker

`catodi-worker` (architecture §12): a Bun process that pulls jobs from the server, runs ffmpeg or ffprobe, and sends
results, outputs and captures back. It never listens on a port and never sees Postgres. It may import only
`protocols/transcode` and `packages/*`. ffmpeg arguments come from the upstream ffmpeg docs (ffmpeg-filters,
ffmpeg-codecs, the VAAPI and QSV wiki pages) and the vendors' guides (NVIDIA Video Codec SDK, Apple VideoToolbox).

| File | Does |
|---|---|
| `main.ts` | Reads the environment, probes the machine, runs the supervisor until SIGTERM or SIGINT. `catodi-worker selftest [case[=source] …]` prints a `SelftestResult` as JSON instead |
| `caps.ts` | The capability probe: backend (one per render node), codecs it encodes, NVENC's session cap, units |
| `supervisor.ts` | Token, registration, claims, up to `units` attempts at once with a heartbeat each, preemption, steering, outputs |
| `jobs.ts` | What each kind does: probe, keyframes, live, prepare, repack, subtitles, trickplay, selftest |
| `argv.ts` | `buildArgv(backend, spec, io)`: the only code that knows each backend's ffmpeg arguments, snapshot-tested; plus the subtitle and trickplay argv |
| `selftest.ts` | The golden set (`protocols/transcode/golden.ts`) through `buildArgv`, with its checks |
| `pgs.ts` | A minimal PGS writer: ffmpeg decodes PGS but cannot encode it, and the burn-in case needs one |
| `tool.ts` | Spawns a tool; stderr tail (200 lines, 64 KB); pause and resume (SIGSTOP/SIGCONT); stops it with `q`, then SIGTERM, then SIGKILL |
| `probe.ts` | The `probe` job: ffprobe argv and its JSON turned into `ProbeResult`; the `keyframes` job's argv, parser and `trustIndex` |
| `keyindex.ts` | Keyframe times and positions from the container index (MKV Cues, MP4 stss/stts/ctts/elst with stsc/stsz/stco), local file or range requests |
| `keyread.ts` | Trickplay's keyframe reader: which keyframes the sheets show, their bytes, and the Matroska stream that feeds them to ffmpeg |
| `tune.ts` | Self-tuning parallelism of the light analysis kinds (below) |

## Environment

| Variable | Default | Effect |
|---|---|---|
| `CATODI_SERVER` | `http://catodi:7787` | The server to pull jobs from (the bundled compose file's service name) |
| `CATODI_DATA` | `/data` | Where a worker on another machine keeps its token. Not needed next to the server: the join token is in the cache volume (a server up to 1.0.0 left it in its data volume, so a worker without one in the cache still looks here). A remote worker also stages outputs under `work/` here until they are uploaded. |
| `CATODI_CACHE` | `/cache` | The server's cache volume: the join token (`worker-join-token`) and the outputs; used only on the server's host |
| `CATODI_FFMPEG` | `ffmpeg` | The ffmpeg binary (macOS: Homebrew's `ffmpeg-full`). ffprobe is taken from the same folder. |
| `CATODI_RENDER_NODE` | none | Only when the container sees several render nodes: the one this worker drives (`renderD129`) |
| `CATODI_MEDIA_MAP` | none | Only when the worker's media mount differs from the server's: `server-prefix=worker-prefix`, comma-separated |
| `CATODI_WORKER_UNITS` | none | Only when a shared GPU (several servers on one card) needs a limit below what the worker measures: at most this many units, so transcodes at once. A whole number ≥ 1; anything else stops the worker at start with an error |

The image sets `NVIDIA_DRIVER_CAPABILITIES=compute,video,utility,graphics` (graphics brings the Vulkan driver for
libplacebo) and adds an EGL Vulkan ICD (`VK_ADD_DRIVER_FILES`): the runtime's own ICD names libGLX_nvidia, which
cannot create a Vulkan instance without a display. For Intel it holds Mesa's Vulkan driver alone (21 MB), without the
package's other drivers and LLVM. A Mac gets Vulkan from Homebrew's `molten-vk` (`deploy/mac-worker.sh` installs it);
the plist's `DYLD_FALLBACK_LIBRARY_PATH` lets ffmpeg find Homebrew's Vulkan loader.

## The probe (at start)

1. Candidates, best first (`candidates()`, pure): macOS → VideoToolbox; the NVIDIA runtime (`/dev/nvidiactl`) →
   NVENC; a render node (`CATODI_RENDER_NODE`, else the first non-NVIDIA one) → VAAPI, and QSV after it when the
   node's kernel driver is `i915` or `xe`; the CPU last.
2. Each candidate encodes a generated 3 s 1080p H.264 clip (looped three times) to 720p H.264 with its own
   `buildArgv`; the first that works wins. QSV replaces VAAPI on the same node only when at least 10 % faster
   (VAAPI won on an Arc A750). NVENC runs once to warm up first: CUDA compiles its
   kernels on first use in a fresh container (3.4 s on the RTX 5090).
3. The winner tries HEVC and AV1 too (`encode`), then, on a GPU backend, HEVC Main 10 tagged HDR10
   (`encodeHdr: ["hevc"]` when it works, PLAY-9; a CPU worker never claims it: libx265 Main 10 is no real-time encoder
   on a household CPU, the tone map to H.264 is). NVENC's `sessionCap` is the most outputs one ffmpeg opens at once
   (1 to 32, binary search; 12 on the RTX 5090 with driver 615.78).
4. `units = clamp(floor(speed / 2), 1, sessionCap or 16)` from ffmpeg's own `speed=`: one live 720p job needs real
   time with headroom, then at most `CATODI_WORKER_UNITS` when set. `tonemap` is never sent: the server derives it
   from the self-test.
5. Before its trial, VideoToolbox checks the ffmpeg build (`NEEDS`, read from `-encoders` and `-filters`):
   `h264_videotoolbox`, `hevc_videotoolbox`, `scale_vt` (ffmpeg 7.0+) and `yadif_videotoolbox` (Metal). Homebrew's
   ffmpeg varies, so a lack is logged as `missing` and the CPU takes over. On macOS the probe reports the chip
   (`sysctl machdep.cpu.brand_string`, "Apple M4") as `device` and `macOS <version>` as `driver`.
6. A container CPU quota (cgroup v2 `cpu.max` or v1 `cpu.cfs_quota_us`, compose `cpus:`) caps ffmpeg's threads (`cpuQuota`, rounded up):
   live, prepare, trickplay and self-test runs pass `-threads n` for the decoder and the encoders. ffmpeg otherwise
   starts one thread per host core, each holding its own frames: on a 20-core host a 1080p 10-bit HEVC encode with a
   burned-in PGS track took 1.3 GB and staging's 1 GB worker was killed (W9b.1); two threads take about 470 MB.
   A SIGKILL the worker did not send is reported as "out of memory?" in the job's error. The self-test's generated
   clips are encoded lean (x265 without B-frames and lookahead, SVT-AV1 `lp=1`, x264 4 threads) and its SSIM and
   burn-in reads pass `-threads n` too: the 4K HDR10 clip alone took 2.15 GB with the encoders' defaults and pushed
   staging's 2 GB worker to 95 % right after start (28 Nov); now under 1 GB.
7. **A restart never waits for the full probe** (28 Nov: it took 3.5 s idle, 16 s at 2x and ~30 s at 3x CPU
   oversubscription before the first claim, and a TV's 25 s stall watch ended the stream). The full probe's result is
   kept in the scratch folder (`catodi-worker-probe[-<node>].json`: outlives the process and a container restart, not
   a new container), keyed by the worker build (version, the executable's and probe sources' size and mtime), the
   whole `ffmpeg -version`, the render nodes with their kernel drivers and PCI ids, the NVIDIA card models, `CATODI_RENDER_NODE`, the NVIDIA runtime and
   `/proc/driver/nvidia/version`, the kernel release, the macOS chip and version, and the CPUs (`probeKey`). Under
   the same key the worker registers with the cached result and claims every kind at once. Without it a **fast
   probe** (a 1 s 360p clip, the first candidate that encodes h264, no other codecs, one unit) registers it, and it
   claims only `live` work. Either way the full probe runs behind it at normal priority (niced it took 151 s instead
   of 18 s at 2x load, and batch work waits on it), is cached, and the worker registers again when it found
   something else (same worker id). Beside live work the probe measures less, so on the same key the units only
   grow. Measured restart → live claim (tools/e2e/worker-restart.test.ts, 12 CPUs): cached 83 / 165 / 241 ms and
   fast 331 / 858 / 1074 ms, idle / 2x / 3x, against 3.3 / 6.2 / 9.5 s before. The `selftest` command probes in full.

## An attempt

The worker heartbeats every third of the lease. A heartbeat carries `lastSegment` (live), `progress` (prepare: seconds written of the source's, from ffmpeg's `time=`) and, once
after an answer asked for it, the running tool's capture. A 404 or 409 on any attempt call means the server gave the
job to someone else: the worker stops the tool and sends nothing more for that attempt. On SIGTERM running attempts
fail as retryable `worker.stopping`.

After a failed server call the worker registers again before its next claim, so the server answers at once and the log
says `reconnected to the server` (a claim alone could wait out a 25 s long poll first).

- **Answers.** `cancel` kills the tool (SIGKILL, after a capture asked for is sent): a parked live job resumes from
  its folder, which must hold no cut-short segment. `throttle: true` pauses it (SIGSTOP), `false` resumes it. `restartAt: n`
  kills ffmpeg (SIGKILL: a polite stop would name the cut-short segment as whole) and starts it again at segment `n` in the same folder (segments already written stay). `capture` asks
  for the capture with the next heartbeat, or with `complete`.
- **An ffmpeg that breaks midway** (seen on 27 Dec 2026: a Mac's VideoToolbox answered the first frame after a 193 s
  pause with -17691, `kVTSessionMalfunctionErr`; macOS had dropped the encoder's process). ffmpeg ends with an error
  and closes its half-written segment under its final name. A live job deletes that segment instead of publishing it
  and starts ffmpeg again there, in the same folder; the facts say `brokeAt` and `error`. A run that adds no segment
  fails the job, so a file that breaks at one spot does not loop. A `prepare` (one file) fails as retryable for that
  error and starts over. Pauses of 45 to 700 s alone did not bring the error back; ending the encoder's process
  during a pause does the same (-12912).
- **A GPU that makes nothing** (a driver error, a source its filters refuse): a live job whose GPU run ends with an
  error before anything was handed over runs once more on the CPU, in the same attempt; the facts say
  `encodeOn: "cpu"` and `gpuFailed`. Not above `CPU_MAX_HEIGHT` (far from real time), not for Dolby Vision 5 (the CPU
  refuses it) and not once the player holds the GPU's `init.mp4`, which would not fit the CPU's segments.
- **Preemption.** Up to `units` attempts run at once. While batch attempts (`prepare`, `trickplay`,
  `keyframes-scan`, `fingerprint`, `selftest`) fill the units, the worker still claims `live` (their units count as free for it) and pauses the
  newest batch attempts (SIGSTOP) until no more than `units` run; they keep heartbeating and resume when live work
  ends. Batch work is claimed only up to the free units and the per-kind caps, counting running and paused attempts,
  one claim at a time, so without live work nothing is paused (on 566fc57 a negative count paused five of seven
  attempts on 9 units, no live work running). Each pause is logged with its `reason`: `live work catching up`,
  `beside live work (LIVE_BATCH)` or `over units`. **Live wins (W14.10):** while a live attempt catches up (is not throttled), every batch attempt is paused,
  whatever the units, and no batch work is claimed; a throttled live attempt (a minute ahead of the player) lets them
  run again, but only `LIVE_BATCH` (1) of them beside it: their ffmpegs pause, their steps off the main thread do
  not (one beside a libx264 encode on 4 CPUs cost it nothing measurable, three cost it 44 %). A live attempt beats at once and then every second (others every third of the lease); the server holds a live
  beat with no news up to 800 ms, so a seek's `restartAt` and an unthrottle reach ffmpeg at once, not with the next beat. Beats never overlap: the next waits for the answer, and a beat gives up
  after a third of the lease, so answers on a slow server never arrive out of order.
- **The main thread only steers (27 Nov, 0666c1d).** Heartbeats, claims and a live job's segment hand-over share
  one event loop, so nothing CPU-heavy runs on it: fingerprint hashing, the container index (up to 32 MB per
  element) and a whole-file packet list run in a fresh Bun Worker each (`offThread`, `cpu-worker.ts`, ended after
  2 minutes or when the attempt stops). On 0666c1d the hashing ran on the main thread: on staging the loop froze
  14 to 21 s, the live job's 10 s lease expired three times and the TV got `playback.failed`. A watch (`watchLoop`)
  logs every stall of 500 ms or more as `event loop stalled` with the running kinds and sends the worst one with the
  next heartbeat (`stalledMs`; the server logs it too).
- **A stall keeps the attempt.** Every claim names the attempts the worker runs (`holding`); the server never hands
  those to it again, even with their lease expired, so a stall that outlasts a lease (the long poll was sent before
  it) does not start the live job over: its ffmpeg ran on meanwhile, and the next heartbeat renews the lease of the
  same attempt. The list is complete: a running job claimed by the worker but not on it (the answer to a long poll
  it gave up on, a restart) comes back to it at once as a new attempt. When an attempt ends or a throttle changes
  what the worker may claim, it gives up the waiting long poll and claims again at once.
- **One line per attempt.** When an attempt ends the worker logs `attempt finished` (warn when failed or lost,
  else info): `jobId`, `kind`, `attempt`, `outcome` (`done`, `failed`, `cancelled`, `lost`, `stopped`), `code` for a
  failure, `err` for a worker error, `ms` (wall time from the claim), and what the kind put in `att.facts`. Trickplay:
  `path` (`keyread` or `full`), `ticks`, `bytes` (keyread: the index and the keyframes read; full: the file's size),
  `keyframes` read, and on the full read `fallback`: `no-duration`, `no-index`, `compressed-track`, `codec`, `gap`,
  `changed`, `read-failed` (with `error`, URLs cut), `read-timeout` (a range request over 60 s), `open-gop` (a keyframe h264.ts cannot rewrite, with `error`) or
  `ffmpeg-failed`, and `decode: "every"` when every frame is decoded (open-GOP H.264). Keyframes: `source` (`index` or `scan`, the
  latter meaning a `keyframes-scan` follows), index `bytes`, `keyframes`. Keyframes-scan: `keyframes`, `csvBytes`.
  Fingerprint: `headS`, `tailS`, `tailFromS`, `durationMs`. No paths, no URLs. Nothing is logged per tick.
- **Per kind** (`PER_KIND`), whatever the units: `keyframes-scan` 1, `repack` 1, `subtitles` 2; `trickplay`, `keyframes` and
  `fingerprint` are self-tuned (below), starting at 2, 8 and 3. Staging's iGPU worker (16 units, 4 CPUs) took 16
  keyframe scans and 12 subtitle demuxes at once, and a live copy beside them ran at 1.1x: 15 s to its first
  segment (El Dorado, 27 Nov); 16 sprite runs went over its 2 GB.
- **Trickplay's full read is heavy:** once an attempt falls back to the whole file (`path: "full"`, 6 % on staging,
  10 to 160 s and up to 10 GB) it waits for the worker's one heavy slot (`att.heavyRead`) and holds it until it
  ends: one whole-file sprite run at a time. It gives its light slot back meanwhile, and so does the next one
  waiting behind it; further waiters keep theirs, so a row of fallbacks holds at most the limit + 2 attempts of the
  kind, and at a limit of 1 a keyframe read (a played file's) still runs beside a read and its waiter (staging,
  28 Nov: a waiter on the only slot kept every keyframe read out for 16 minutes, so the tuner had no sample either).
- **Light kinds** (`probe`, `subtitles`, `frame`, `keyframes`) need no encoder or GPU (`keyframes-scan` reads the
  whole file, so it is not one). They take no unit; as many run as the worker has units, at least 2, so a one-unit
  worker (the iGPU over VAAPI) still extracts subtitles while it plays (W3.10: 14 of 146 tracks in 2 minutes), and a
  self-test or prepare that holds the only unit never keeps a file's keyframe index waiting (17.7 s behind the
  start-up self-test, and the first play re-encoded instead of copying). They are never paused, except `keyframes`:
  batch work too, it waits and pauses for live work like the rest.
- **Outputs.** Same host: written straight into `outputDir(cache, job, attempt)`. Remote: written to
  `$CATODI_DATA/work/<jb>/a<n>/` and uploaded with `PUT` as each file appears (streamed from disk); segments are
  deleted after upload.
  ffmpeg's HLS muxer writes with `temp_file`, so a segment's name appears only once its file is complete; `init.mp4`
  is there empty from the start, so an empty file is not handed over yet. A file is read before it is published:
  afterwards a remote worker no longer has it (`remote.test.ts`).
- **Source.** `CATODI_MEDIA_MAP` moves the server's path onto this worker's mount; when the file is not there and
  the spec has a `url`, ffmpeg reads the film from the server by range, so a worker on another machine needs no share.
  A dropped connection is opened again where it stopped (`overHttp`): the server closes the idle one of an ffmpeg
  paused by `throttle`. A text sidecar is fetched whole first (its encoding is checked like a local one's).

| Kind | Does | Fails as |
|---|---|---|
| `probe` | ffprobe JSON → `ProbeResult` | `probe.unreadable` (retryable only when killed); `probe.file-not-found` when ffprobe says "No such file or directory" or the server answers 404 |
| `keyframes` | The container index (MKV Cues; MP4 stss with stts, ctts and the edit list), read alone (well under 1 MB), when it passes `trustIndex`: the duration known, every gap at most 12 s (to the end too) and exactly the packet scan's list in a 10 s window at the start and, from a minute long, one in the middle → `KeyframesResult`, keyframe times in ms from the container's start. Otherwise (no Cues, fragmented MP4, sample groups, other containers) `{ timesMs: [], needsScan: true }`, and the server queues `keyframes-scan` | `keyframes.unreadable` (retryable only when killed) |
| `keyframes-scan` | ffprobe of the first video stream's packets over the whole file (no decoding) → `KeyframesResult` | `keyframes.unreadable` (retryable only when killed) |
| `live` | `buildArgv` → CMAF/fMP4 (or TS) HLS segments, `init.mp4` | `transcode.unsupported` (the backend refuses on purpose), `transcode.ffmpeg-failed`; neither retryable. An ffmpeg that breaks after it wrote segments is started again (below) |
| `prepare` | `prepareArgv` → one `prepared.mp4` (`+faststart`, the first audio track default), handed over when ffmpeg ends | as `live`, retryable when macOS took the encoder away (below); `transcode.source-unreadable` (retryable) |
| `repack` | `repackArgv` from ffmpeg's `bluray:` input, always with the playlist, tracks picked by PID → `repacked.mkv`; then checked: as long as the playlist (5 s or 0.2 %), every track there, pictures decode at five spots. Same host only, one at a time, batch work | `disc.not-mounted`, `disc.failed` (ffmpeg), `disc.incomplete` (a check); none retryable, and the file is deleted at once |
| `subtitles` | `sub_<track>.vtt` per track and sidecar (below: from the Matroska index, else one whole-file read for all tracks); `SubtitlesResult` with cues per track | A bad track is listed in `failed` as `subtitles.unreadable`; the job completes |
| `trickplay` | Keyframes only (below), `tpad,fps=1/interval,trim,scale,tile` (HDR10 and HLG tone-mapped) → `sprite_00000.jpg` …; `TrickplayResult` | `trickplay.failed` |
| `selftest` | The golden set; `SelftestResult` | never fails as a job: each case has its outcome |

## Self-tuning

The keyframe-only sprite read (3 to 15 s, 5 to 25 MB per file on staging), the keyframe index and the fingerprint
windows are bound by the machine and the disks, not the encoder, and what fits differs per host. So the worker
finds it out (`tune.ts`, no setting; a restart starts over from the start values):

- **Signal.** Each finished attempt of a tuned kind that ran undisturbed (never paused, no live attempt beside it,
  not the heavy full read) is a sample: its per-attempt rate, bytes read per second for trickplay (one keyframe per
  tick, so its bytes follow its work) and fingerprint (a fixed span of audio, so its bytes follow the file's bitrate:
  the windows' share of the file's size; as attempts per second a remux next to an episode, 91 s against 3 s, flapped
  it 1 → 4 → 1 on staging), an attempt that reports none dropped; attempts per second for keyframes (two short
  ffprobe windows; its index bytes follow the container, not the work); and whether the kind was at its limit then.
  A window without a rate above 0 gives no verdict. The log shows rates to three significant digits.
- **Verdict per window** of at least 6 samples and at least the limit, counting only attempts that started at the
  current limit (staging went 1 → 2 → 3 in 8 s on attempts still running from before the first step): the median rate against the kind's
  reference (the first full window's median; it rises halfway toward a better full one, never from a window
  with fewer at once, which is faster per attempt, and at the floor it moves halfway toward
  what one attempt gets alone today, so a slower disk does not pin the kind at 1 and one lucky window of cached
  files does not double it).
  - at least 80 % of the reference, the kind kept full, memory under 75 % and no step down in the last 5 minutes:
    one more at once (additive increase);
  - under 55 %: one fewer;
  - in between: it holds (hysteresis). The 5-minute hold after any step down keeps a boundary from flapping.
- **Trouble halves it** (multiplicative decrease, at most once per 30 s, never below 1): a trickplay range read
  that timed out (`fallback: "read-timeout"`; not `read-failed`, which is the file's own bytes) or an attempt that failed in the worker (`worker.error`) halves its
  kind; an event-loop stall (`watchLoop`) or memory at 90 % of the container's limit (cgroup v2 `memory.stat`
  `anon` over `memory.max`, v1 `total_rss` over `memory.limit_in_bytes`, read every 5 s; the page cache does not
  count) halves every tuned kind.
- **Memory before claiming** (`room`, with a container limit only). The worker reads its memory at start and
  before every claim, and asks for a tuned kind only when the newest reading, plus what its young attempts (under
  4 s, not in the readings yet) will take, plus one more of the kind stays under 75 %. Per kind it learns what one
  attempt holds from the readings: a kind without an estimate starts alone among the unknown ones (no other tuned
  attempt starts while it is unmeasured) and gets what the known ones do not explain, once it ran 4 s or when it
  ends; known ones follow later readings in proportion (up at once, down halfway, down only with every attempt
  warm). So a fresh worker takes one tuned attempt, then sizes the next ones by it, instead of every cap at once
  (staging, 28 Nov: three trickplay attempts at once right after a restart, 91 % five seconds later, killed; one 4K
  HEVC 10-bit keyframe read holds about 450 MB, ffmpeg's decoder 340 MB of it). Alone a kind always
  may start under 90 %, so one larger than the headroom still runs. Nothing is stored: a restart learns again.
- **Bounds.** Floor 1, ceiling twice the CPUs (the CPU quota, else the cores): 8 on staging's 4 CPUs. Trickplay and
  fingerprint still take a unit each, so the units cap them too.
- **Live stays on top.** The tuner only sets the per-kind caps `claimable` uses; live wins, `LIVE_BATCH` and the
  server's "nobody plays" rule apply over them as before, and samples taken beside live work are dropped.
- **Seen.** Each change is logged as `parallelism changed` (`kind`, `from`, `to`, `reason`, and for a window verdict
  `rate`, `ref`, `samples`; `memoryPct`, the newest memory reading, whenever a limit is known). Every claim carries
  the current limits (`parallel`) and that reading (`memoryPct`); the server shows both on the worker list (Admin →
  Workers data, MCP `workers`) and video.playback's sprite backfill queues that many plus a margin.
- **Tested.** `tune.test.ts` (ramps, steps back, hysteresis, hold, halving, bounds, memory, the room check and its
  estimates), `supervisor.test.ts` (the heavy slot, the caps, trouble, a fresh worker's second claim), `selftune.test.ts` (the real worker on a generated file over a range server:
  from 2 to 4 at once with 25 ms reads, back down once each read takes 100 ms).

## Trickplay from the keyframes alone

Sprite sheets need one keyframe per tick, not the whole file. The job reads the container
index off the main thread (`offThread`, op `keyindex`): MKV Cues give each keyframe's Cluster and, when the muxer
wrote it, the block's place in it (else the Cluster is walked to the track's block at the cued time); MP4 sample
tables give each sync sample's offset and size. For tick n it takes the last keyframe before (n + ½)·interval, which
is the frame the `fps` filter would pick from all keyframes; a keyframe two ticks share is read once. Each one is one
or two range requests (a 4 KB peek at the Cluster, then the block's exact rest; MP4 one exact range), checked (this
track, keyframe flag, no lacing, no reference) and written to ffmpeg's stdin as a minimal Matroska stream: the track
with the source's codec setup (CodecPrivate, or avcC, hvcC, av1C), one Cluster per keyframe at its time. ffmpeg
runs the usual filters with `-copyts`, so the sheets are the full read's, byte for byte on every test file.

- Taken: H.264, HEVC, AV1, VP9, VP8 in MKV/WebM and non-fragmented MP4. An H.264 keyframe gets an end-of-sequence
  NAL behind it, and an HEVC CRA keyframe is relabelled BLA (same slice syntax), so open-GOP keyframes leave the
  decoder in time order (alone they come out in picture-order-count order; a CRA after an end of sequence drops the
  pictures before it).
- A gap between keyframes (or to the end) over 12 s (6 % of the sprite jobs on staging, 28 Nov): in MP4 the sample
  tables list every sync sample, so it is a long GOP and the sparse list is right; each tick takes the keyframe
  before it as always. Matroska Cues may list only some keyframes, so the spec's `keyframesMs` (the server passes
  the file's stored keyframe times; with such Cues they come from the packet scan) says which are real: one with a
  cue is read as above, one without from the last Cluster that starts at or before it, found by walking Cluster
  headers (64 bytes each) from the cue before, then walking that Cluster to the block. Real long GOPs need no walk.
  Without the list the job fails at once with `trickplay.needs-keyframes` (the index read only): the keyframes job
  reads the whole file for such Cues anyway, and the server queues the sprites again, with the list, once it stored
  it. Measured (generated 1080p H.264 at 5 Mb/s, 5 min, 10 s ticks, over HTTP ranges; before, each read the whole
  file): 15 s GOPs 191 → 2.4 MB (MKV) and 191 → 2.6 MB (MP4); Cues on every eighth 2 s keyframe 191 → 3.09 MB, against
  3.08 MB with every cue (the Cluster walk costs 10 KB).
- The full read (`-skip_frame nokey` on the whole file) when the index is missing (no Cues, fragmented MP4, other
  containers), the codec is another, the track is compressed (ContentEncodings), or reading fails midway (a block
  that is not what the Cues or the list say, a range error): the half-made sheets are deleted first. The attempt's
  log line says which: `path` (`keyread`, `full`, `wait`), `fallback` (the reason), `gap` and `keys: "scan"`.
- Memory: one keyframe at a time (at most 32 MB, the reader's cap), the next one fetched once ffmpeg took the last.
  A range request that takes over 60 s fails; a cancel stops the fetch and ffmpeg at once.
- Measured (generated 1080p, 10 s ticks, over HTTP range requests): 20 min H.264 at 5 Mb/s, 774 MB → 19 MB (MKV) and
  782 → 24 MB (MP4), 5.7 s → 0.8 s; 10 min HEVC 10-bit HDR10, 464 → 7.5 MB (MKV) and 471 → 11 MB (MP4).
- Open-GOP H.264 (keyframes that are non-IDR I pictures: Blu-ray AVC, x264 `open-gop`; 2.7 % of the H.264 files
  sampled on staging, 28 Nov): fed alone, the decoder sees frame_num gaps and a POC that jumps or wraps and drops
  or reorders them (x264 `-g 50 -bf 3`: 3 of 10, reversed; the end-of-sequence NAL does not help). `h264.ts`
  rewrites each such keyframe into an IDR picture (NAL type 5, frame_num 0, idr_pic_id 0, POC lsb 0, the IDR
  dec_ref_pic_marking; every slice, CAVLC shifted bit for bit, CABAC realigned; 3 to 6 ms per 1.5 MB keyframe),
  using the avcC's SPS/PPS and any repeated in the sample. The sheets then equal a full decode's keyframes, byte for
  byte (tested: `-g` 24/48/50/250, B-frames 0/3, CAVLC and CABAC, MBAFF with 4 slices, MKV and MP4). A keyframe it
  cannot rewrite safely (field pictures, slice groups, data partitioning, nal_ref_idc 0, an unknown parameter set)
  makes the job decode the whole file, every frame (no `-skip_frame`); so does the whole-file read of an H.264 file
  whose first three keyframes (stream-copied, the first two GOPs read) hold a non-IDR I slice. A P picture flagged
  as a keyframe (a cut file's start) goes in as it is, as before.
- VP9: ffmpeg's VP9 decoder ignores `-skip_frame`, so the full read decodes every frame and shows the tick's own
  moment; from the keyframes a VP9 tick shows the keyframe at or before it, like every other codec.

### On the GPU

A worker with a GPU backend decodes trickplay there when its decoder takes the source (`trickGpu`: the codec in
the backend's `HW_DECODE` list, as the live transcode; 4:2:0 at 8 or 10 bits; never 10-bit H.264; never Dolby Vision through VAAPI or QSV, whose HEVC decoder drops to
software frames partway, as in the live table below). Both paths, the
keyframe pipe and the whole-file read (`-skip_frame nokey`, or every frame for open-GOP H.264), put the backend's
`hwaccel` input in front and `scale_vaapi` / `scale_cuda` / `scale_vt=w=<width>:h=-2` (`hwScale`, shared with
`buildArgv`), `hwdownload` and `format=nv12` (`p010le` for 10-bit) first in the filters; the rest (`tpad`, `fps`
with `start_time=0`, `trim`, the full-range `scale`, the CPU tone map on the small picture, `tile`) is the CPU's,
unchanged. No GPU tone map: the CPU chain on a 320-wide picture costs nothing. QSV workers decode through VAAPI on
their node: the `*_qsv` decoders ignore `-skip_frame` (2880 of 2880 frames out instead of 60 keyframes, n8.1.3).

- **Fallback.** A GPU run that exits non-zero (a driver error, a profile the decoder refuses; on the pipe the broken
  write counts as ffmpeg's exit) is run once more on the CPU in the same attempt, and the rest of the attempt stays
  there. The log line says `decodeOn: "gpu" | "cpu"` (only on GPU workers) and `gpuFailed` (stderr's last line);
  `bytes` counts both runs' reads, so the tuner's sample stays honest.
  Workers without a GPU run the very argv of before.
- **Same sheets.** Checked on generated media (SDR H.264 1080p, HEVC Main 10 HDR10 2160p, HEVC with CRA keyframes,
  both paths, VAAPI, QSV and CUDA): the decoded pictures' timestamps equal the CPU's, picture for picture; per tile
  42 to 44 dB PSNR (Y) against the CPU's sheets, HDR 33 dB (VAAPI) and 38 dB (CUDA), the scalers' softness on
  thin lines (neighbouring ticks differ by 29 dB).
- **Measured** (cores 16 to 19, two threads, user+sys / wall per file; 10 s ticks; ffmpeg n8.1.3):

  | File | Path | CPU | VAAPI (Arrow Lake iGPU) | QSV (via VAAPI) | CUDA (RTX 5090) |
  |---|---|---|---|---|---|
  | HEVC 10-bit HDR10 2160p, 10 min (60 ticks) | keyread | 1.65 / 0.77 s | 0.29 / 3.51 s | 0.29 / 3.50 s | 0.53 / 0.60 s |
  | the same | full (300 keyframes) | 6.45 / 6.23 s | 0.80 / 16.7 s | 0.78 / 16.7 s | 0.86 / 0.97 s |
  | H.264 1080p 8 Mb/s, 20 min (120 ticks) | keyread | 0.96 / 0.42 s | 0.23 / 1.53 s | 0.24 / 1.53 s | 0.51 / 0.54 s |
  | the same | full (600 keyframes) | 3.81 / 3.40 s | 0.92 / 7.35 s | 0.93 / 7.35 s | 1.06 / 0.87 s |
  | H.264 1080p 53 Mb/s noise, open GOP (every frame) | full | 56.4 / 28.5 s | 1.84 / 83.3 s | | 6.06 / 10.5 s |

  Four HDR keyread attempts at once: CPU 7.4 / 1.9 s, CUDA 2.5 / 1.4 s, the iGPU 1.3 / 13.4 s (it decodes one
  picture at a time, ~55 ms per 2160p keyframe; staging's Arc A750 is a discrete media engine). CUDA's fixed start
  (~0.35 s of system time) dominates short files; its first run in a fresh container JIT-compiles the scaler for
  Blackwell (~5 s once, cached in the home folder). So the GPU frees the CPU (5x less on the iGPU) at the price of
  wall time on a slow media engine; the tuner sizes trickplay by its rate as before.
- **Live wins on the GPU too.** One worker drives one render node or GPU, and the preemption rule pauses (SIGSTOP)
  every batch ffmpeg, trickplay's GPU ones included, while a live attempt catches up: a stopped process submits no
  GPU work. Beside a throttled live attempt at most `LIVE_BATCH` (1) runs, GPU or not. A paused one keeps its
  decoder surfaces in GPU memory (tens of MB at 320 wide after the scaler, the decoder's 2160p pool more); NVDEC
  takes no NVENC session. Self-tuning and the memory brakes are unchanged: GPU trickplay counts as trickplay.

## buildArgv per backend

| Backend | Decode | Scale, deinterlace | Tone map (HDR10 and DV 7/8.1 as PQ; HLG; DV 5) | Encode |
|---|---|---|---|---|
| `cpu` | software | `scale`, `yadif` | `zscale` + `tonemap=hable`; HLG too; DV 5 refused | libx264, libx265, libsvtav1 (no cap: SVT-AV1 takes `maxrate` only with CRF) |
| `vaapi` | `-hwaccel vaapi` on the node | `scale_vaapi`, `deinterlace_vaapi` | `tonemap_vaapi` for PQ; `libplacebo` on Vulkan for HLG and DV 5 | `*_vaapi` |
| `qsv` | `-hwaccel qsv`, `*_qsv` decoders | `vpp_qsv` (`deinterlace=2`) | `vpp_qsv` `tonemap=1` for PQ; HLG and DV 5 as VAAPI, decode included | `*_qsv`, `-forced_idr 1` (a forced I frame is no cut point otherwise) |
| `nvenc` | `-hwaccel cuda` | `scale_cuda` (nv12), `yadif_cuda` | `hwdownload` + `libplacebo` on Vulkan: PQ, HLG, DV 5 (RPU applied) | `*_nvenc`, `-forced-idr 1` |
| `videotoolbox` | `-hwaccel videotoolbox` | `scale_vt`, `yadif_videotoolbox` | `scale_vt` colour conversion: PQ, HLG; `libplacebo` over MoltenVK for DV 5 | `*_videotoolbox` with `-flags +cgop` (no open GOPs); hardware only (`allow_sw` stays 0); no AV1 |

- Codecs a backend cannot decode in hardware (and 10-bit H.264 everywhere) are decoded in software and uploaded
  (`hwupload` for VAAPI and QSV; NVENC and VideoToolbox take software frames).
- What VideoToolbox decodes differs per Mac: the M4 refuses interlaced H.264 and MPEG-2, an M1 has no AV1. ffmpeg then
  hands over software frames, so the chain starts with `format=nv12|p010le|videotoolbox_vld,hwupload`: those are
  uploaded, GPU frames pass through (same speed on the M4).
- A burned-in subtitle is drawn on software frames at the output size: the backend still decodes, scales and
  tone-maps on the GPU, then `hwdownload` brings the finished frames down and VAAPI and QSV upload them again
  (PLAY-8: 4K HDR + PGS tone-mapped on the CPU never made a first segment). Image subtitles (PGS, VobSub) are thinned
  to 24 pictures a second (`fps=24`), scaled to the output and overlaid: ffmpeg repeats the subtitle picture once per
  packet read, and with TrueHD (1200 packets/s) every copy was scaled and queued (TV-N5: 0.05x, past the 1 GB
  worker). The canvas is scaled as the stored picture was (`sourceVideo.width`/`height`) and laid on the picture's
  bottom edge, centred: a cropped film's 1920x1080 PGS over 1920x804 keeps its shape instead of being squashed
  (decision 29); without the size it is stretched to the output. A PGS track's own size shows only in its first
  picture, often past ffmpeg's probe ("unspecified size", then drawn onto the video's size), so the server sends its
  `canvas` (the 16:9 frame around the stored picture) and the worker passes it as `-canvas_size`. Text ones are drawn by libass (`subtitles=`, path escaped for the filter graph). On NVENC the tone map
  stays libplacebo.
- **A copied video (D19)** with `cuts` is cut at every keyframe (`-hls_time 0.001`), so segment n is the source's
  GOP n, as the playlist says. A restart at GOP n seeks to its keyframe plus up to 0.3 s (never past half the GOP):
  ffmpeg moves an input seek 3/23 s back for video with B-frames and lands on the keyframe before the target
  (measured on MKV and MP4); the same value is the output offset. `argv.test.ts` checks both containers with
  irregular GOPs under the first run's `init.mp4`.
- **VAAPI and Dolby Vision:** the HEVC decoder drops to software frames a few frames into some DV files (HDR10+
  metadata, an enhancement layer), which the VAAPI chain cannot take (W3.10). The probe does not tell them apart,
  so every DV source is decoded in software, uploaded (`format=p010le,hwupload`) and tone-mapped on the GPU.
- **Dolby Vision 5 needs its RPU applied**, and only libplacebo does that. NVIDIA runs it with everything on. Intel
  scales on VAAPI first and maps the small frames into Vulkan, and Intel and the Mac leave out libplacebo's costly
  extras (`placeboLight`). It hands back software frames everywhere: written as Vulkan frames, Intel's driver (Mesa
  25.0) draws the YUV planes green. Measured 31 Dec 2026 on three 4K films (the UHD 770 on 23, all of which
  passed the self-test), 24 fps, H.264 1080p out:

  | Machine | Speed | Against NVIDIA's picture |
  |---|---|---|
  | UHD 770, VAAPI | 1.7 to 3.0x (QSV 1.8x; HEVC 1.7x; 4K HEVC 0.6x) | 46 to 55 dB |
  | Mac mini M4 | 3.8 to 4.9x | 48 to 49 dB after the encode |
  | RTX 5090 | 2.2 to 2.6x | |
  | Arrow Lake desktop iGPU | 0.7 to 1.2x: mostly `selftest.too-slow` | |
  | CPU (Vulkan in software, 3 cores) | 360p at 0.6x, 720p at 0.25x: refused | |

  With the RPU ignored the same pictures are 20 to 26 dB off. So it is offered at 1080p at most
  (`PLACEBO_MAX_HEIGHT`, playback-decision).
- **Kept HDR (PLAY-9, `video.hdr`):** 10-bit all the way (`format=yuv420p10le` on the CPU, `p010le` for uploads,
  `scale_vaapi`/`vpp_qsv` `format=p010`, `scale_cuda` `format=p010le`; a PGS overlay `format=yuv420p10`),
  `-profile:v main10`, and `setparams` tags BT.2020 with PQ or HLG. ffmpeg carries the mastering display and
  content light level side data from the source frames into the encode. Measured 28 Nov 2026 with the worker
  image's ffmpeg n8.1.3 on a 4K HDR10 and an HLG libx265 source, 1080p out, ffprobe on `init.mp4` + the first
  segment: CPU (libx265), NVENC (RTX 5090), VAAPI and QSV (Arrow Lake iGPU, `renderD129`) all write `hevc` Main 10
  `yuv420p10le`, `bt2020`/`bt2020nc`, `smpte2084` or `arib-std-b67`, tag `hvc1`, and for HDR10 the mastering
  display (10000 nits) and MaxCLL 1000 of the source; the DV upload path and the software-decode path too.
  Rechecked per backend (HDR-meta, 28 Nov 2026): the mastering display and MaxCLL/MaxFALL arrive both in-band (SEI
  on every segment's keyframe) and as `mdcv`/`clli` in `init.mp4`, also from a source that keeps them only in the
  container (no SEI); a copied HDR10 keeps the source's SEI. ffmpeg 7.0 and later take them from the decoded frames
  (`decoded_side_data`), so the argv adds nothing; ffmpeg 5.1's libx265 dropped them. `argv.test.ts` checks it on
  the CPU, and on GPUs with `CATODI_HDR_BACKENDS`. VideoToolbox: ffmpeg 8.1's
  `hevc_videotoolbox` writes no mastering or CLL SEI (no option or bitstream filter adds one), so only the
  `mdcv`/`clli` boxes, which libavcodec fills for every encoder, would carry it.
- **Dolby Vision bases (PLAY-10):** a DV 7/8 tone map follows its base layer: `dvCompat` 4 (8.4) as HLG, 2 (8.2)
  none, else PQ.
- **HEVC in MP4 and fMP4 is tagged `hvc1`** (`-tag:v hvc1`, encoded or copied): Apple's HLS authoring spec 1.10
  asks for parameter sets in the sample description, and ffmpeg's default is `hev1`.
- **Draft HEVC setups are rewritten:** mkvmerge wrote CodecPrivate with version byte 0 until 2014. ffmpeg decodes it,
  but its MP4 muxer writes an empty `hvcC` from it and exits 0; ExoPlayer then crashes on `init.mp4` before the first
  segment ("Unexpected IllegalArgumentException", code 2000). A job that copies HEVC reads the Matroska head first
  (`draftHevc`) and such a file, only such a file, goes through `-bsf:v hevc_mp4toannexb`: a full `hvcC`, the same
  frames. A head that cannot be read (all its reads share one deadline) does not hold a live job: after 5 s it starts
  without the rewrite. A `prepare` waits up to 60 s, then fails as `transcode.source-unreadable` (retryable), because
  its file is kept.
- **Text subtitles from the index (PLAY-4):** one ffmpeg per embedded track read the whole file once per track:
  6 min for one film on staging's NAS, 12+ min for a 4K remux, and two such jobs held the kind's limit while every
  other title's subtitles (a played one's, a download's: AND-10) waited. Muxers put a CuePoint on every subtitle block
  (ffmpeg always; mkvmerge's default `iframes` takes every subtitle block), so `subindex.ts` reads each wanted track's
  blocks where the Cues point (CueClusterPosition + CueRelativePosition; BlockDuration or CueDuration) and writes them
  as a small Matroska file of their own (times minus the file's `start_time`, what ffmpeg takes off), which ffmpeg
  converts with `-copyts`: the same WebVTT bytes as the whole-file read. A compressed track (mkvmerge's zlib or header
  stripping) keeps its ContentEncodings in that file, so ffmpeg decodes it as it would the original. Generated 2 h MKV, 5.5 GB, 8 SRT tracks:
  158 MB read instead of 8 × 5.5 GB (a few seconds instead of 6.6 min at 110 MB/s). A track the index does not cover
  (no cues for it, no CueRelativePosition, laced, a block not where its cue points) or is not shown to cover whole
  and every track of a file without one (MP4) are read whole, all in one ffmpeg
  run (`subtitlesArgv`; a failed run runs again per track, so a bad track fails alone). That read marks the attempt
  heavy without waiting for the heavy slot (`heavyRead(false)`): it takes no light slot and, two at most, does not
  count against the kind's limit, so other files' subtitles are claimed beside it. `facts`: `indexed`, `read`.
  Shown whole (`complete`): as many cues as the track's `NUMBER_OF_FRAMES` statistics tag (mkvmerge) counts, or,
  without the tag, a file libavformat wrote (MuxingApp `Lavf…`, which cues every subtitle packet). Proving it any
  other way means walking every Cluster's block headers, every video frame's: as slow as the whole-file read. So a
  muxer that cues only some subtitle blocks (MakeMKV, an unknown one) is read whole and never loses cues; tested on
  hand-written files (partial cues without a tag, compressed tracks) and a film starting at 12.345 s.
- **Sidecar subtitles (PLAY-14):** a `subtitles` job converts each sidecar whole (`-i <sidecar> -map 0:s:0`); a
  sidecar that is not UTF-8 is read as Windows-1252 and handed over as a UTF-8 copy (ffmpeg drops such cues, and its
  `-sub_charenc` crashed the static 7.0.2). A burned-in sidecar is its own input: text through `subtitles=filename=`
  (with the seek's `setpts` shift), an image one overlaid from `[1:s:0]` with `-itsoffset <its start − the seek>`:
  ffmpeg starts every input at 0 and a seek on a `.sup` input drops its pictures (measured on 7.0.2 and 8.1).
- Every encode: `setparams` tags BT.709 (or the kept HDR's BT.2020; encoders take colour from the frames), `-fps_mode passthrough` (no
  duplicated or dropped frames), keyframes forced every `segmentS`, and a seek (`startSegment`) is `-ss` plus
  `-output_ts_offset` so the segments fit the playlist written up front. Every fMP4 run adds
  `-hls_segment_options movflags=+frag_discont`: without it a track's start (a seek's offset, sound that starts
  late) lands in init.mp4's edit list as an empty edit and every fragment's decode time starts at 0. Browsers drop
  empty edits, so a player still holding the first run's init.mp4 put a far seek at 0 (W3.10), and sound that starts
  after the picture (a stream start offset, common for E-AC-3 in MKV) played that much early (W8.3, Hobbit 2).
- **Sound in sync (W8.3):** encoded sound runs through `aresample=async=1:first_pts=0` (ffmpeg-filters): padded with
  silence from the picture's start, sound before it trimmed, gaps inside filled. The person's `audioOffsetMs`
  shifts it first (`asetpts`). A copied track cannot be filtered: the file is read a second time with `-itsoffset`
  and the sound mapped from there. `sync.test.ts` transcodes a generated clip whose sound starts 1.5 s late (beeps
  every 3 s) and reads the segments as a browser does (`-ignore_editlist`): every beep within 45 ms, encoded,
  copied, after a far seek and with ±250 ms offsets.
- Never `scale_npp`, libfdk_aac or anything nonfree.

## Self-test

Each golden case with an `input` is generated with lavfi (`testsrc2`, `sine`; libx264, libx265 or libsvtav1; HDR10
with mastering metadata, HLG, interlaced fields; SRT and ASS files; a PGS box from `pgs.ts`; TrueHD and DTS with
ffmpeg's experimental encoders), then run through `buildArgv`. The joined output (init plus segments) is checked:
codec, audio codec, BT.709 8-bit 4:2:0 for SDR outputs, duration within one segment, SSIM against the source
through the CPU chain (tone-mapped cases against the CPU tone map), and for the burn-in case the box visible at
1 s. Cases without an input (Dolby Vision) need a `source`; a source is cut to 10 s.

The server runs the set again when the worker's version changes: raise `package.json`'s `version` with every change to
the ffmpeg arguments.

Results on the owner's PC (24 Nov 2026, image with BtbN ffmpeg n8.1.3): CPU, the Arrow Lake iGPU over VAAPI and over
QSV, and the RTX 5090 over NVENC each match `EXPECTED` on every case; the DV cases with test-media sources (8.1 on
all four, 5 on NVENC). HLG and DV 5 came to Intel and the Mac on 31 Dec 2026 (the table above).

## Not yet

- VideoToolbox on a Mac mini M4 (macOS 26.6, Homebrew `ffmpeg-full` 9.1, 22 Dec 2026): every case passes except
  `encode-av1` (no such encoder). Real clips of 28 kinds played through the server, before Dolby Vision 5 worked
  there. VVC decodes in software. Not run on an M1 to M3.
- The Arc A750 ran only as snapshots.
- The self-test cannot generate Dolby Vision (ffmpeg cannot write an RPU): since W4.0 the server hands the DV cases
  a library file (`video.playback`), so `tonemap` lists `dv` once a worker passes `dv-5` with it, at real time or more.
- Trickplay decodes keyframes only: a tick shows the keyframe at or before it (a few seconds early in a long GOP);
  `tpad` holds the last picture so the ticks after the last keyframe stay.
- Units come from the probe at start (cached: the most measured on the same key); the self-test's per-case `speed` is reported but not fed back.
- The macOS build: `bun run build:darwin` makes `dist/catodi-worker-darwin-arm64` (cross-compiled from Linux, a
  Mach-O arm64 file of about 89 MB); `bun run package:darwin` adds the tarball with the launchd plist
  (`deploy/launchd/`); `deploy/mac-worker.sh` installs a release's tarball. The program's folder belongs to the person
  who installs it (the daemon runs as them anyway), so an update asks for no password unless the plist changed. macOS keeps the
  worker off the local network (EHOSTUNREACH) until someone allows it, as an agent and as a daemon that runs as a user
  (seen on macOS 26.6). The VideoToolbox probe and the plist are
  tested against a fake ffmpeg (`videotoolbox.test.ts`).
- Unchecked: whether VideoToolbox's hardware encoder opens from a LaunchDaemon with nobody logged in (a LaunchAgent
  works).
