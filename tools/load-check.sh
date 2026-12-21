#!/bin/sh
# Check under load (owner, 28 Nov 2026): a test that fails while the machine is busy is a finding, not noise.
# Runs every workspace's `bun test` (tools/e2e included) in parallel on cores 16-19 while CPU and disk stress run on
# the same cores, RUNS times, and collects every failing test with its log. Cores 0-15 stay free for the four locked full-check
# slots (tools/check/full-check.sh).
# Usage: sh tools/load-check.sh [runs=3] [out dir]
#   env: CORES (16-19), JOBS (parallel test processes, 4), HOGS (CPU burners, 6), TEST_DATABASE_URL
# Output: <out>/run-N/<workspace>.log per run, <out>/failures.txt (run, workspace, failing test lines). Exit 1 when
# anything failed.
set -u
ROOT=$(cd "$(dirname "$0")/.." && pwd)
RUNS=${1:-3}
OUT=${2:-$ROOT/.load-check}
CORES=${CORES:-16-19}
JOBS=${JOBS:-4}
HOGS=${HOGS:-6}
export CATODI_LOCAL_CHECK=1
export TEST_DATABASE_URL=${TEST_DATABASE_URL:-postgres://catodi:catodi@127.0.0.1:55432/catodi}
for t in "$ROOT/.local/tools" "$ROOT/../../.local/tools"; do [ -x "$t/ffmpeg" ] && PATH=$(cd "$t" && pwd):$PATH; done
export PATH
rm -rf "$OUT" && mkdir -p "$OUT" && OUT=$(cd "$OUT" && pwd) # absolute: each test runs in its workspace

# Stress on the test cores: CPU burners plus a disk writer that fsyncs (throttled I/O for the DB and ffmpeg).
PIDS=""
i=0
while [ $i -lt "$HOGS" ]; do taskset -c "$CORES" sh -c 'while :; do :; done' & PIDS="$PIDS $!"; i=$((i + 1)); done
taskset -c "$CORES" sh -c "while :; do dd if=/dev/zero of='$OUT/io.bin' bs=1M count=256 conv=fsync 2>/dev/null; done" &
PIDS="$PIDS $!"
trap 'kill $PIDS 2>/dev/null; rm -f "$OUT/io.bin"' EXIT INT TERM

WORKSPACES=$(cd "$ROOT" && for d in core/* packages/* protocols/* servers/* workers/* connectors/* products/* apps/* tools/*; do
  [ -f "$d/package.json" ] && grep -q '"test":' "$d/package.json" && echo "$d"
done)

FAILED=0
run=1
while [ "$run" -le "$RUNS" ]; do
  dir="$OUT/run-$run"
  mkdir -p "$dir"
  echo "load-check: run $run/$RUNS ($(date +%H:%M:%S)), load $(cut -d' ' -f1 /proc/loadavg)"
  # One `bun run test` per workspace, JOBS at a time; the log name is the workspace path with / -> _.
  echo "$WORKSPACES" | xargs -P "$JOBS" -I{} sh -c '
    log="$1/$(echo "$2" | tr / _).log"
    cd "$3/$2" && taskset -c "$4" bun run test >"$log" 2>&1 || echo "EXIT $?" >>"$log"
  ' _ "$dir" {} "$ROOT" "$CORES"
  logs=$(ls "$dir"/*.log 2>/dev/null | wc -l)
  if [ "$logs" -ne "$(echo "$WORKSPACES" | wc -l)" ]; then
    FAILED=1
    echo "run $run: $logs logs for $(echo "$WORKSPACES" | wc -l) workspaces" >>"$OUT/failures.txt"
  fi
  for log in "$dir"/*.log; do
    if grep -q '^EXIT ' "$log"; then
      FAILED=1
      ws=$(basename "$log" .log)
      lines=$(grep -E '^\(fail\)|error: |Timed out|timed out|Unhandled|did not complete' "$log" | head -20)
      # A non-zero exit with no failing test (an error after the tests, a hook timeout): keep the log's end.
      grep -q '^(fail)' "$log" || lines="$lines
$(tail -15 "$log")"
      printf 'run %s %s\n%s\n\n' "$run" "$ws" "$lines" >>"$OUT/failures.txt"
    fi
  done
  run=$((run + 1))
done

if [ "$FAILED" = 1 ]; then
  echo "load-check: failures (logs under $OUT/run-N/):"
  cat "$OUT/failures.txt"
  exit 1
fi
echo "load-check: $RUNS runs clean"
