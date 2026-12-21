#!/bin/sh
# Ensure the shared test Postgres for targeted tests (cores 16-19) exists and answers on 127.0.0.1:55432.
# Idempotent; run after every Smartcode portal restart: sh tools/check/shared-db.sh
# Port table (127.0.0.1, all in the Smartcode container's network namespace):
#   55432        shared test DB for targeted tests (catodi-orch-pg-shared-<host id>, shared-db.sh)
#   55441-55444  full-check slots a-d (full-check.sh)
#   55461        lean-docs (catodi-orch-pg-leandocs)
#   55471        music hotfix (catodi-orch-pg-hotfix)
#   >= 55490     tests and helpers
# <host id> = first 12 chars of this container's ID, so a restart gets a fresh DB; catodi-orch-pg* DBs joined to a gone container are removed.
# Exit 0 = ready, 2 = could not start it or port 55432 is taken by something else.
set -u
PORT=55432
HOST=$(hostname)
HOSTID=$(docker inspect -f '{{.Id}}' "$HOST" 2>/dev/null | cut -c1-12)
[ -n "$HOSTID" ] || { echo "shared-db: cannot inspect this container ($HOST) via docker"; exit 2; }
reap_stale() { # docker rm -f any catodi-orch-pg* joined (container:<id>) to a container that no longer exists
  for c in $(docker ps -a --format '{{.Names}}' | grep '^catodi-orch-pg'); do
    mode=$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$c" 2>/dev/null) || continue
    case $mode in container:?*) ;; *) continue;; esac
    err=$(docker inspect "${mode#container:}" 2>&1 >/dev/null) && continue
    case $err in *"o such object"*|*"o such container"*) ;; *) continue;; esac # any other docker error: keep it
    docker rm -f "$c" >/dev/null 2>&1 && echo "$0: removed stale test DB $c (joined to gone $mode)"
  done
}
reap_stale
name="catodi-orch-pg-shared-$HOSTID"
if ! docker ps --format '{{.Names}}' | grep -qx "$name"; then
  if awk -v p=":$(printf '%04X' "$PORT")" '$4 == "0A" && substr($2, length($2) - 4) == p { f = 1 } END { exit !f }' /proc/net/tcp /proc/net/tcp6 2>/dev/null; then
    echo "shared-db: port $PORT is already served by something other than $name; refusing"; exit 2
  fi
  docker start "$name" >/dev/null 2>&1 || docker run -d --name "$name" --network "container:$HOST" --cpuset-cpus 16-19 --tmpfs /var/lib/postgresql/data \
    -e POSTGRES_DB=catodi -e POSTGRES_USER=catodi -e POSTGRES_PASSWORD=catodi -e PGPORT="$PORT" \
    pgvector/pgvector:pg17 -c max_connections=300 >/dev/null || exit 2
fi
i=0
while [ $i -lt 180 ]; do
  if docker exec "$name" pg_isready -q -h 127.0.0.1 -p "$PORT" >/dev/null 2>&1; then
    docker exec -u postgres "$name" pg_ctl status -D /var/lib/postgresql/data >/dev/null 2>&1 || { echo "shared-db: port $PORT answers but $name's own Postgres is not running; refusing"; exit 2; }
    echo "shared-db: $name ready on 127.0.0.1:$PORT"; exit 0
  fi
  i=$((i + 1)); sleep 1
done
echo "shared-db: $name did not become ready"; exit 2
