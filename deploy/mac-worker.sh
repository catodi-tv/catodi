#!/bin/bash
# Installs or updates Catodi's worker on a Mac with an M chip (https://docs.catodi.tv/gpu/#mac):
#   curl -fsSL https://docs.catodi.tv/mac-worker.sh | bash -s -- http://192.168.1.20:7787
# The address is your Catodi server's; an update needs none. Installs Homebrew's ffmpeg-full and molten-vk, puts the
# worker into /usr/local/catodi and starts it with the Mac as a LaunchDaemon that runs as you. An update asks for no
# password unless the daemon's own settings changed: the folder is yours, and macOS restarts a worker that ends.
# CATODI_WORKER_URL: another download, for tests.
set -euo pipefail

fail() { echo "✗ $*" >&2; exit 1; }

# A function, so bash has read the whole script before anything runs.
main() {
  local label=tv.catodi.worker data=/Users/Shared/catodi-worker brew=/opt/homebrew/bin/brew app=/usr/local/catodi
  local plist=/Library/LaunchDaemons/$label.plist log=$data/worker.log
  local url=${CATODI_WORKER_URL:-https://github.com/catodi-tv/catodi/releases/latest/download/catodi-worker-mac.tar.gz}
  local server=${1:-} from=1 asked= new line

  [[ $(uname -sm) == "Darwin arm64" ]] || fail "This is for a Mac with an M chip."
  [[ $EUID != 0 ]] || fail "Run it without sudo; it asks for your password when it needs it."
  [[ -n $server || ! -f $plist ]] || server=$(plutil -extract EnvironmentVariables.CATODI_SERVER raw "$plist")
  [[ $server =~ ^https?://[^/]+/?$ ]] || fail "Add your server's address, for example http://192.168.1.20:7787"
  curl -fsS -m 15 -o /dev/null "${server%/}/api/v1/hello" || fail "No Catodi server answers at $server"
  [[ -x $brew ]] || fail "Install Homebrew first: https://brew.sh"

  echo "▶ ffmpeg"
  # stdin is this script when it comes through a pipe.
  # molten-vk: Vulkan on the Mac's GPU, which ffmpeg needs to convert Dolby Vision without a normal picture (profile 5).
  for new in ffmpeg-full molten-vk; do
    "$brew" list "$new" >/dev/null 2>&1 || "$brew" install "$new" </dev/null
  done

  echo "▶ the worker"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  curl -fL --progress-bar "$url" | tar -xz -C "$tmp"
  # The name macOS shows for it in Privacy & Security; Bun's own is "a.out".
  codesign --force --sign - --identifier "$label" "$tmp/catodi-worker-darwin-arm64" 2>/dev/null
  plutil -replace UserName -string "$(id -un)" "$tmp/$label.plist"
  plutil -replace EnvironmentVariables.CATODI_SERVER -string "$server" "$tmp/$label.plist"

  if [[ -w $app ]] && cmp -s "$tmp/$label.plist" "$plist"; then
    echo "▶ restarting it"
    # A new file under the old name: macOS stops a program whose own file is written over.
    install -m 755 "$tmp/catodi-worker-darwin-arm64" "$app/catodi-worker.new"
    mv -f "$app/catodi-worker.new" "$app/catodi-worker"
    [[ ! -f $log ]] || from=$(($(wc -l <"$log") + 1))
    # It hands its work back and ends; KeepAlive starts the new one.
    pkill -TERM -f "^$app/catodi-worker" || true
  else
    echo "▶ starting it (macOS may ask for your password)"
    sudo launchctl bootout "system/$label" 2>/dev/null || true
    # It hands its work back first; a new start is refused until it is gone.
    for _ in {1..40}; do launchctl print "system/$label" >/dev/null 2>&1 || break; sleep 1; done
    sudo install -d -m 755 -o "$(id -un)" "$app"
    sudo install -d -m 700 -o "$(id -un)" "$data"
    sudo install -m 755 "$tmp/catodi-worker-darwin-arm64" "$app/catodi-worker"
    sudo install -m 644 "$tmp/$label.plist" "$plist"
    [[ ! -f $log ]] || from=$(($(wc -l <"$log") + 1))
    sudo launchctl bootstrap system "$plist"
  fi

  for _ in {1..180}; do
    new=$(tail -n "+$from" "$log" 2>/dev/null || true)
    line=$(grep -m1 -oE 'Approve code [0-9 ]+|"msg":"registered"' <<<"$new" || true)
    case $line in
      Approve*) echo "✓ Running. In Catodi, open Admin → Workers and approve the code ${line#Approve code }(valid for 10 minutes)."; return ;;
      ?*) echo "✓ Running and connected to $server"; return ;;
    esac
    # curl reached the server from here, so this is macOS asking first.
    if [[ -z $asked && $new == *EHOSTUNREACH* ]]; then
      asked=1
      echo "▶ macOS asks on the Mac's screen whether the worker may find devices on your network: click Allow"
    fi
    sleep 1
  done
  [[ -z $asked ]] || fail "macOS keeps it off your network. Allow it in System Settings → Privacy & Security → Local Network."
  fail "It has not connected yet. Its log: $log"
}

main "$@"
