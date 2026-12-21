# Spike: Bun worker under launchd

**Question** (architecture §12, roadmap W0.10): does a `bun build --compile` darwin-arm64 worker binary run
reliably under launchd on the Mac mini M4 through 24 h of SIGSTOP/SIGCONT and kill cycles? If not, Go is the named
fallback for the macOS worker.

**Verdict: pending on the Mac mini.** No Mac was reachable when this was built (24 Nov 2026). What is ready:

1. Build (works here, cross-compiled from Linux in under a second, about 89 MB):

   ```sh
   cd workers/transcode && bun run build:darwin
   # = bun build --compile --target=bun-darwin-arm64 main.ts --outfile dist/catodi-worker-darwin-arm64
   ```

2. Install on the Mac (Homebrew ffmpeg at `/opt/homebrew/bin/ffmpeg`, a `catodi` user, or edit `UserName`):
   the commands at the top of [`deploy/launchd/tv.catodi.worker.plist`](../../deploy/launchd/tv.catodi.worker.plist).
   Set `CATODI_SERVER` to the staging URL. The first start logs "Approve code 1234 5678"; approve it with the MCP
   tool `worker_enrol`. Unsigned binaries copied with `scp` carry no quarantine flag; one downloaded in a browser
   needs `xattr -d com.apple.quarantine`.

3. Run the cycles: `sudo spikes/bun-launchd/cycle.sh` (24 h by default; `cycle.sh 600` for a 10-minute smoke). It
   writes `cycle.csv` (action, pid before and after, RSS, recovery time) and stops at the first cycle where the
   worker did not come back.

**Pass:** every cycle recovers (stop/continue keeps the pid; TERM and KILL bring a new pid that registers again
within 30 s), RSS does not grow over the day, and a probe job queued during the run completes. Then Bun stays.
**Fail:** a hang after SIGCONT, launchd giving up, or a crash loop under launchd that does not happen in a shell;
then write the reason here and plan the Go worker.

Checked on Linux meanwhile: the worker's stop path (`q`, then SIGTERM, then SIGKILL) and the hand-back of a
running attempt on SIGTERM are unit-tested in `workers/transcode`; a SIGKILLed worker's job is claimed again after
its lease, and the stale attempt gets 409 (`core/jobs/workers/workers.test.ts`).
