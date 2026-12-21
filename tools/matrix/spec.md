# Release matrix tool

`tools/matrix` runs the rows of [`matrix/expected.yaml`](../../matrix/expected.yaml) and builds
`matrix-report.json`; [`tools/release`](../release/index.ts) tags only on a green report for the same commit.
Runners and usage: `deploy/runners/README.md`.

`bun tools/matrix list` is the dry run: every row with its runner, its expected results and what it waits for
(`ready` when nothing). A row waits while its runner is not registered (`runners:` in the YAML, D12) or while it has
its own `pending` note; a row tools/matrix has no flow for must have that note (the loader refuses it otherwise), and
`run` refuses a row with one.

| Row kind | How it runs | Pass |
|---|---|---|
| Codec (`backend` set) | `catodi-worker selftest` over the whole golden set (`protocols/transcode/golden.ts`) in the `catodi-worker` image (`--image`, the backend's device mapped, capped to `CATODI_MATRIX_CPUS`), or the worker from source (`bun workers/transcode/main.ts`, the Mac mini). The Dolby Vision cases read the files under `sources:` from `CATODI_MATRIX_MEDIA` (read-only; neutral default paths, a runner's own names in the YAML `CATODI_MATRIX_SOURCES` points at) | The probe picks the row's backend, and every case ends exactly as `EXPECTED` says for it: `pass` (codec, SDR colour, duration, SSIM, burn-in checked by the worker) or `unsupported` (buildArgv refuses on purpose). `skipped` (no source) fails |
| `install` | `tools/smoke.sh --compose` with the images tagged `--tag` | The smoke passes |
| `server` | `bun test <file>` for each check (a test file of the real composition with fakes), `TEST_DATABASE_URL` a throwaway Postgres (`deploy/ci.sh run --pg`) | Every file passes |
| `c1-hello` | The matrix stack on port 7787, the .ipk installed and launched with ares-cli, the page text read over DevTools (`ares-inspect`) | "Connected to" within `helloWithinS` |
| `music-boot` | `deploy/compose.music.yaml` under a throwaway project with the local image `catodi-music:<--tag>` (release.yml builds it: not pushed before wave 8), no published port; routes read with `wget` inside the server | health, version, hello, and a setup link with a one-time code while sign-in methods say setup is needed |
| `ios`, `tvos` | By an agent (no runner on the Mac's host by design): `tools/ios-tour/tour.ts … --flows` on the Mac mini's simulators, the tours and their checks in `matrix.ts` `TOURS`; each check is judged from the runs' `steps.json` | Every check's steps passed in every run it names, and none of those runs broke off or crashed |
| Client flows (`web`, `android-phone`, `android-tv`, `webos`, `tizen`) | Pending: no flow scripts yet; their `checks` are the shared `flows:` of architecture §16 | Every flow passes |
| `music-scan`, `music-stream` | Pending on W7.1 and W7.2; the flows come with W7.11's music journey | Every check passes |

**Sample files.** Dolby Vision cannot be generated, so the codec rows need two real files. The repo names only
neutral paths (`dolby-vision/dv-8.1-1080p-eac3.mkv`, `dolby-vision/dv-5-2160p.mkv`, relative to `CATODI_MATRIX_MEDIA`).
A runner either keeps its files there, or sets `CATODI_MATRIX_SOURCES` to a local YAML of the same shape as `sources:`
(`dv-5: <path relative to CATODI_MATRIX_MEDIA>`), which wins per case. Real library file names stay on the runner,
never in the repo.

Rows with `checks` keep one case per check in their result (`fromChecks`), judged like the codec rows: the row passes
only when exactly its checks passed, and `tools/release` judges again against today's YAML.

`row-<id>.json`: `{ id, sha, runner, status: pass|fail|pending, startedAt, seconds, cases?: { <case>: { outcome,
seconds, ssim?, speed?, detail? } }, detail? }`. `matrix-report.json`: `{ sha, createdAt, green, rows: [one per expected row] }`; a
row without a result for that sha is `pending` with the row's note. Results are stored per commit in the Gitea
generic package `catodi-matrix` (`--upload`, `--download`).

## Not yet

- 4 parallel live sessions per GPU row (architecture §16).
- The `qsv` row: the probe takes QSV only when it beats VAAPI by 10 %, so on the Arc and the Arrow Lake iGPU the
  self-test runs VAAPI; it needs a way to point `catodi-worker selftest` at a backend.
- Flow scripts for the client rows (Playwright for web, Maestro for Android and iOS, ares-cli and DevTools for webOS,
  the Tizen emulator once a Samsung certificate exists) and for `music-scan` and `music-stream`.
- The install row does not yet import a household bundle or reach "playing".
