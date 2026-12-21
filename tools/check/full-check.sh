#!/bin/sh
# Full `bun run check` on reserved cores with its own test Postgres, up to four at a time
# (owner, 28 Nov 2026: use the machine; full checks must not queue for hours, and stay reliable).
# Usage: sh tools/check/full-check.sh <repo or worktree path> [--changed] [log file]   (from the main checkout or any worktree)
#   --changed: `bun run check -- --changed` for iterating; the full check (no flag) before a merge into main or a push.
#   slot a = cores 0-3,  Postgres catodi-orch-pg-a-<host id> on 127.0.0.1:55441
#   slot b = cores 4-7,  Postgres catodi-orch-pg-b-<host id> on 127.0.0.1:55442
#   slot c = cores 8-11, Postgres catodi-orch-pg-c-<host id> on 127.0.0.1:55443
#   slot d = cores 12-15,Postgres catodi-orch-pg-d-<host id> on 127.0.0.1:55444
# <host id> = first 12 chars of this Smartcode container's ID. The DBs share this container's network
# namespace, so a portal restart (new container, new ID) gets fresh DBs under new names. A catodi-orch-pg*
# container joined to a container that no longer exists is unreachable and gets removed (owner, 28 Nov 2026).
# Port table (127.0.0.1, all in the Smartcode container's network namespace):
#   55432        shared test DB for targeted tests (catodi-orch-pg-shared-<host id>, shared-db.sh)
#   55441-55444  full-check slots a-d (full-check.sh)
#   55461        lean-docs (catodi-orch-pg-leandocs)
#   55471        music hotfix (catodi-orch-pg-hotfix)
#   >= 55490     tests and helpers
# Cores 16-19 and the shared test DB on :55432 are for targeted tests, the TV tour and load runs.
# Takes whichever slot frees first (waits if all four are busy). Exit code = the check's exit code.
set -u
DIR="${1:?worktree path}"
shift
# Absolute paths: the check runs after `cd "$DIR"`, where a relative DIR or log would point elsewhere.
DIR=$(cd "$DIR" && pwd) || exit 2
MODE=full; ARGS=""
[ "${1:-}" = --changed ] && { MODE=changed; ARGS="-- --changed"; shift; }
# default log per mode, so a full run never overwrites an earlier changed run's log
if [ "$MODE" = changed ]; then LOG="${1:-$DIR/.full-check.changed.log}"; else LOG="${1:-$DIR/.full-check.log}"; fi
case $LOG in /*) ;; *) LOG="$PWD/$LOG";; esac
echo "full-check: mode $MODE, log $LOG"
# Locks and ffmpeg live in the MAIN checkout's .local (gitignored), shared by every worktree.
MAIN=$(dirname "$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)")
BASE="$MAIN/.local/locks"
mkdir -p "$BASE"
HOST=$(hostname)
HOSTID=$(docker inspect -f '{{.Id}}' "$HOST" 2>/dev/null | cut -c1-12)
[ -n "$HOSTID" ] || { echo "full-check: cannot inspect this container ($HOST) via docker"; exit 2; }
reap_stale() { # docker rm -f any catodi-orch-pg* joined (container:<id>) to a container that no longer exists
  for c in $(docker ps -a --format '{{.Names}}' | grep '^catodi-orch-pg'); do
    mode=$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$c" 2>/dev/null) || continue
    case $mode in container:?*) ;; *) continue;; esac
    err=$(docker inspect "${mode#container:}" 2>&1 >/dev/null) && continue
    case $err in *"o such object"*|*"o such container"*) ;; *) continue;; esac # any other docker error: keep it
    docker rm -f "$c" >/dev/null 2>&1 && echo "$0: removed stale test DB $c (joined to gone $mode)"
  done
}
port_listening() { # $1 port: is anything listening on it in this (shared) network namespace?
  awk -v p=":$(printf '%04X' "$1")" '$4 == "0A" && substr($2, length($2) - 4) == p { f = 1 } END { exit !f }' /proc/net/tcp /proc/net/tcp6 2>/dev/null
}
pg_up() { # $1 slot, $2 port, $3 cores
  name="catodi-orch-pg-$1-$HOSTID"
  if ! docker ps --format '{{.Names}}' | grep -qx "$name"; then
    # the slot's fixed port must be free in this network namespace, or someone else's DB would get the check
    if port_listening "$2"; then echo "full-check: port $2 for slot $1 is already served by something other than $name; refusing"; return 1; fi
    # never remove a slot's database: another check may be starting it right now; start it if stopped, create it if missing
    docker start "$name" >/dev/null 2>&1 || docker run -d --name "$name" --network "container:$HOST" --cpuset-cpus "$3" --tmpfs /var/lib/postgresql/data \
      -e POSTGRES_DB=catodi -e POSTGRES_USER=catodi -e POSTGRES_PASSWORD=catodi -e PGPORT="$2" \
      pgvector/pgvector:pg17 -c max_connections=300 >/dev/null || return 1
  fi
  i=0
  while [ $i -lt 180 ]; do
    # pg_isready inside the container: works from sh (dash has no /dev/tcp)
    if docker exec "$name" pg_isready -q -h 127.0.0.1 -p "$2" >/dev/null 2>&1; then
      # ready could be another server on the port; our postmaster running means it bound the port itself
      docker exec -u postgres "$name" pg_ctl status -D /var/lib/postgresql/data >/dev/null 2>&1 && return 0
      echo "full-check: port $2 answers but $name's own Postgres is not running; refusing"; return 1
    fi
    i=$((i + 1)); sleep 1
  done
  return 1
}
reap_stale
echo "full-check: log $LOG; waiting for a slot ($(date +%H:%M:%S))"
while :; do
  for slot in a b c d; do
    exec 9>"$BASE/full-check.$slot.lock"
    if flock -n 9; then
      case $slot in a) CORES=0-3; PORT=55441;; b) CORES=4-7; PORT=55442;; c) CORES=8-11; PORT=55443;; d) CORES=12-15; PORT=55444;; esac
      pg_up "$slot" "$PORT" "$CORES" || { echo "full-check: test Postgres for slot $slot did not start"; exit 2; }
      echo "full-check: slot $slot (cores $CORES, db :$PORT) in $DIR ($(date +%H:%M:%S)); log: $LOG"
      cd "$DIR" || exit 2
      export PATH="$MAIN/.local/tools:$PATH"
      export TEST_DATABASE_URL="postgres://catodi:catodi@127.0.0.1:$PORT/catodi"
      taskset -c "$CORES" bun run check $ARGS >"$LOG" 2>&1
      rc=$?
      tail -3 "$LOG"
      echo "full-check: slot $slot exit $rc ($(date +%H:%M:%S))"
      exit $rc
    fi
    exec 9>&-
  done
  sleep 15
done
