#!/usr/bin/env bash
# Smoke test of a Catodi install.
#   tools/smoke.sh <url>        A running server (staging): health, version, hello, sign-in methods and the contract.
#   tools/smoke.sh --compose    The household install: deploy/compose.yaml, unchanged, under a throwaway project
#                               (no published port), with the images tagged :latest on this Docker. Checks the same
#                               routes from inside, the setup link from the log (its code opens setup, a wrong one
#                               does not; /setup and /tv/ serve the web clients), then has the worker probe a
#                               generated fixture, then removes everything (volumes too). CATODI_SMOKE_KEEP=1 keeps the stack for a look.
# Needs bash, curl (url mode) or docker compose (compose mode). Exit 0 = passed.
set -euo pipefail

fail() { echo "✗ smoke: $*" >&2; exit 1; }

# check <getter>: the getter prints the body of a GET on the given path.
check() {
  local get=$1 body
  body=$($get /api/v1/health) || fail "health unreachable"
  grep -q '"status":"ok"' <<<"$body" || fail "health: $body"
  body=$($get /api/v1/version) || fail "version unreachable"
  grep -q '"workerProtocol":[0-9]' <<<"$body" || fail "version: $body"
  echo "· version $body"
  body=$($get /api/v1/hello) || fail "hello unreachable"
  grep -q '"id":"' <<<"$body" || fail "hello: $body"
  body=$($get /api/v1/openapi.json) || fail "openapi unreachable"
  grep -q '"openapi":"3.1' <<<"$body" || fail "openapi.json is not OpenAPI 3.1"
  echo "✓ routes answer"
}

if [[ ${1:-} != --compose ]]; then
  url=${1:?usage: tools/smoke.sh <url> | --compose}
  url=${url%/}
  http_get() { curl -fsS --max-time 10 "$url$1"; }
  check http_get
  # A running server either still waits for its setup link or has finished setup; both answer here.
  http_get /api/v1/auth/methods | grep -q '"setupNeeded":' || fail "auth methods do not answer"
  echo "✓ smoke passed: $url"
  exit 0
fi

root=$(cd "$(dirname "$0")/.." && pwd)
project=${CATODI_SMOKE_PROJECT:-catodi-smoke-$$}
# The household file as is; the override only drops the published port so the smoke never collides on the host,
# mounts media where a household does (the server only: the worker must see it too) and picks the image tag (CATODI_SMOKE_TAG, default latest; the release matrix tests the candidate's :<sha>).
tag=${CATODI_SMOKE_TAG:-latest}
dc() {
  docker compose -p "$project" -f "$root/deploy/compose.yaml" -f - "$@" <<EOF
services:
  catodi:
    image: ghcr.io/catodi-tv/catodi:$tag
    ports: !reset []
    volumes: ["smoke-media:/media"]
  catodi-worker:
    image: ghcr.io/catodi-tv/catodi-worker:$tag
volumes:
  smoke-media:
EOF
}
cleanup() {
  if [[ ${CATODI_SMOKE_KEEP:-} == 1 ]]; then echo "· kept: docker compose -p $project … down -v"; return; fi
  dc down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "▶ compose up ($project)"
dc up -d --wait --wait-timeout 120 || { dc logs --tail 50; fail "the stack did not become healthy"; }
in_server() { dc exec -T catodi wget -qO- "http://127.0.0.1:7787$1"; }
check in_server

echo "▶ the setup link"
# A fresh install prints one link with a one-time code; the code must open setup (the folder list, which does not
# use it up) and a wrong one must not. Without CATODI_PUBLIC_URL the host is a placeholder until a browser comes.
link=$(dc logs --no-log-prefix catodi | grep -o 'Set up Catodi: http[^"]*' | tail -1 | sed 's/^Set up Catodi: //')
[[ $link =~ ^http://[^/]+:7787/setup#code=[0-9a-z]{8}$ ]] || fail "no setup link in the log (got '$link')"
code=${link##*#code=}
post() { dc exec -T catodi wget -qO- --header 'content-type: application/json' --post-data "$2" "http://127.0.0.1:7787$1"; }
post /api/v1/setup/folders "{\"code\":\"$code\"}" | grep -q '"items":' || fail "the setup code from the log is refused"
wrong=$([[ ${code:0:1} == a ]] && echo b || echo a)${code:1}
if post /api/v1/setup/folders "{\"code\":\"$wrong\"}" >/dev/null 2>&1; then fail "a wrong setup code is accepted"; fi
in_server /api/v1/auth/methods | grep -q '"setupNeeded":true' || fail "methods do not say setup is needed"
in_server /setup | grep -qi '<html' || fail "/setup does not serve the web app"
in_server /tv/ | grep -qi '<html' || fail "/tv/ does not serve tv-web"
echo "✓ setup link ${link%%#*}#code=… works, a wrong code does not"

echo "▶ worker probes a fixture"
dc exec -T catodi-worker ffmpeg -v error -y -f lavfi -i testsrc2=d=2:s=320x240 -f lavfi -i sine=d=2 \
  -c:v libx264 -c:a aac -metadata:s:a:0 language=eng /cache/smoke.mkv || fail "could not make the fixture"
dc exec -T -u root catodi cp /cache/smoke.mkv /media/smoke.mkv || fail "could not add the fixture to the media"
psql() { dc exec -T postgres psql -U postgres -d catodi -tAc "$1"; }
# ponytail: queued straight into the job table; use the probe route or MCP tool once one exists (M1 libraries).
id="jb_smoke$(date +%s)"
psql "INSERT INTO job (id, kind, payload, run_at, max_attempts, created_at) VALUES ('$id', 'transcode.probe',
  '{\"kind\":\"probe\",\"source\":{\"path\":\"/media/smoke.mkv\"}}', now(), 1, now())" >/dev/null
for _ in $(seq 1 60); do
  state=$(psql "SELECT state FROM job WHERE id = '$id'")
  [[ $state == done || $state == failed ]] && break
  sleep 1
done
[[ $state == done ]] || { dc logs --tail 30 catodi-worker; fail "probe job ended as '$state'"; }
container=$(psql "SELECT result->>'container' FROM job WHERE id = '$id'")
[[ $container == *matroska* ]] || fail "probe result container: $container"
sameHost=$(psql "SELECT count(*) FROM worker WHERE same_host")
echo "✓ probe done ($container), same-host workers: $sameHost"
echo "✓ smoke passed: compose"
