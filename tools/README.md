# tools

Dev and CI tools, one Bun workspace per folder (fakes, generators, checks, e2e runs); each folder's own README or
header says what it does. Root scripts:

- `check.ts`: `bun run check` / `check:changed` (AGENTS.md §5). Sets `CATODI_LOCAL_CHECK=1` for the tests.
- `check/full-check.sh <repo or worktree> [--changed]`: `bun run check` in one of four locked slots (cores 0-15,
  its own test Postgres each; locks in main's `.local/locks`), for a dev container on a machine with 16 cores or
  more. `check/shared-db.sh`: the shared test DB on :55432, on any machine with Docker.
- `wt-link.sh .worktrees/<branch>`: a new worktree's dependencies (reflinks) and its link to main's `.local`.
- `setup-local.sh`: fetches the worker image's ffmpeg/ffprobe into `.local/tools` when missing.
- `load-check.sh`: the **check under load**, local only, never in CI.
  `sh tools/load-check.sh [runs=3] [out=.load-check]` runs every workspace's tests on cores 16-19 beside CPU and
  disk stress and collects each failure with its log in `<out>/failures.txt`. A failure there is a finding: fix
  timing-sensitive product code in the product, pure test timing in the test.
- Tests that inject real slowness: `test.skipIf(!process.env.CATODI_LOCAL_CHECK)("… [local]", …)`; the local check
  and the load check run them, CI skips them (`check.test.ts` keeps it so).
