#!/bin/sh
# A development emulator for iterating by hand: boots the phone or TV AVD of `catodi-emu` as a window on the host's
# desktop (XWayland :0 with the login's cookie), rendering on the host GPU (-gpu host through the NVIDIA runtime,
# /dev/dri passed in; never a CPU renderer: the boot fails unless SurfaceFlinger names the real GPU), sharing this
# container's network, and keeps it running. At most one phone and one TV at a time (owner, 29 Nov 2026).
#   sh tools/emu-tour/dev.sh up phone|tv [name]       boot (name defaults to catodi-dev-<avd>-emu); prints the GPU line
#   sh tools/emu-tour/dev.sh install <apk> [name]     install a dist/native APK (path relative to the repo) and reverse
#                                                     Metro's port 8081 (debug builds load their JS from it)
#   sh tools/emu-tour/dev.sh adb [name] -- <args>     run adb in the emulator container
#   sh tools/emu-tour/dev.sh down [name]              remove the container
#   sh tools/emu-tour/dev.sh ssdp <udp port> <speaker port> [name]   the emulator's NAT drops multicast: bridge the
#                                                     app's SSDP search to music-server.ts (EMU_SSDP_PORT=<udp port>)
#                                                     and forward <speaker port> on the phone's own address to the lab
#                                                     speaker (ssdp-guest.c, built with the NDK; root; gone on reboot)
# Development APKs: `BUILD=debug sh tools/emu-tour/build-apks.sh music` (or phone, tv).
# Options (env): EMU_CORES (16-19), EMU_NAV=gesture|3button (phone navigation mode, set after boot), EMU_AUDIO=0 to
# boot without audio, EMU_ARGS=<more emulator flags> (e.g. the camera's virtual scene with a QR poster: `-camera-back
# virtualscene -virtualscene-poster wall=/work/<png>`; the repo is /work in the container). Needs the host Docker socket, /dev/kvm and the desktop's XWayland (memory: host-display-probe).
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
cmd=${1:-}
shift || true
cores=${EMU_CORES:-16-19}
# docker exec with adb pointed at the container's own emulator: its adb server also finds the other emulators in this
# network namespace (port scan), so a bare adb says "more than one device", and the first one listed as "device" can be
# the other container's (the TV's install once landed on the phone). `up` writes the serial into the container.
ex() { docker exec -e ANDROID_SERIAL="$(docker exec "$1" cat /tmp/serial)" "$@"; }

case $cmd in
  up)
    avd=${1:?phone or tv}
    name=${2:-catodi-dev-$avd-emu}
    docker rm -f "$name" >/dev/null 2>&1 || true
    # Each emulator its own console/adb port pair, so two can run side by side in one network namespace; and each
    # container its own adb server (the default port 5037 would be shared, and a server started in another container
    # holds another key: its emulator says "unauthorized").
    port=${EMU_PORT:-5554}
    cookie=$(docker run --rm -v /run/user/1000:/r:ro --entrypoint ls catodi-emu:latest /r | grep '^xauth_' | head -1)
    [ -n "$cookie" ] || { echo "no X cookie in /run/user/1000: the GPU path needs the desktop's XWayland" >&2; exit 1; }
    docker run -d --name "$name" --gpus all -e NVIDIA_DRIVER_CAPABILITIES=all --device /dev/kvm --device /dev/dri \
      --network "container:$(hostname)" --cpuset-cpus "$cores" --memory 10g \
      -e DISPLAY=:0 -e XAUTHORITY=/xa -v /tmp/.X11-unix:/tmp/.X11-unix:ro -v "/run/user/1000/$cookie:/xa:ro" \
      -e ANDROID_ADB_SERVER_PORT=$((port + 30000)) -v "$root:/work:ro" --entrypoint sleep catodi-emu:latest infinity >/dev/null
    cfg="~/.android/avd/$avd.avd/config.ini"
    docker exec "$name" sh -c "grep -q '^hw.keyboard=yes' $cfg || echo hw.keyboard=yes >> $cfg"
    audio=-no-audio
    [ "${EMU_AUDIO:-1}" = 0 ] || audio=
    docker exec "$name" sh -c "echo emulator-$port > /tmp/serial"
    docker exec -d "$name" sh -c "emulator -avd $avd -port $port $audio -no-snapshot -gpu host -no-boot-anim ${EMU_ARGS:-} >/tmp/emu.log 2>&1"
    i=0
    until [ "$(docker exec "$name" adb -s "emulator-$port" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; do
      i=$((i + 1))
      [ $i -lt 120 ] || { echo "emulator did not boot in 6 minutes" >&2; docker exec "$name" tail -n 20 /tmp/emu.log; exit 1; }
      sleep 3
    done
    vendor=$(docker exec "$name" adb -s "emulator-$port" shell dumpsys SurfaceFlinger | grep -m1 '^GLES:')
    case $vendor in *[Ss]wift[Ss]hader* | *llvmpipe* | *lavapipe*) echo "CPU renderer: $vendor" >&2; exit 1 ;; *NVIDIA* | *Intel* | *AMD*) ;; *) echo "unknown renderer: $vendor" >&2; exit 1 ;; esac
    case ${EMU_NAV:-} in
      3button) docker exec "$name" adb -s "emulator-$port" shell cmd overlay enable-exclusive com.android.internal.systemui.navbar.threebutton ;;
      gesture) docker exec "$name" adb -s "emulator-$port" shell cmd overlay enable-exclusive com.android.internal.systemui.navbar.gestural ;;
    esac
    # Gboard's stylus handwriting caught adb's taps as a pen: its "Try out your stylus" tutorial covered the sign-in
    # and doubled typed text (round 3). Off, so `input tap` and `input text` reach the fields. Type into a field
    # only after clearing it (KEYCODE_MOVE_END, then DELs) and read its value back before submitting.
    docker exec "$name" adb -s "emulator-$port" shell settings put secure stylus_handwriting_enabled 0
    echo "$name up on emulator-$port: $vendor"
    ;;
  install)
    apk=${1:?apk path}
    name=${2:-catodi-dev-phone-emu}
    ex "$name" adb install -r -g "/work/$apk"
    ex "$name" adb reverse tcp:8081 tcp:8081
    ;;
  adb)
    name=catodi-dev-phone-emu
    [ "${1:-}" = -- ] || { name=${1:-$name}; shift; }
    [ "${1:-}" = -- ] && shift
    ex "$name" adb "$@"
    ;;
  metro)
    cd "$root/apps/${1:?app or music}"
    exec taskset -c "$cores" node node_modules/expo/bin/cli start --port "${2:-8081}" </dev/null
    ;;
  host)
    pkg=${1:?package} port=${2:?port} name=${3:-catodi-dev-phone-emu}
    ex "$name" adb shell am force-stop "$pkg"
    ex "$name" adb shell "run-as $pkg sh -c 'mkdir -p shared_prefs && echo \"<map><string name=\\\"debug_http_host\\\">10.0.2.2:$port</string></map>\" > shared_prefs/${pkg}_preferences.xml'"
    ;;
  ssdp)
    port=${1:?udp port} sp=${2:?speaker port} name=${3:-catodi-dev-phone-emu}
    # Under the checkout (ignored): a bind mount names a host path, and this container's /tmp is not the host's.
    out=$root/node_modules/.ssdp-guest
    mkdir -p "$out"
    docker run --rm -v catodi-sdk-v22.0-cache:/opt/android:ro -v "$root/tools/emu-tour:/src:ro" -v "$out:/out" \
      --entrypoint sh reactnativecommunity/react-native-android:v22.0 -c \
      'cc=$(ls /opt/android/ndk/*/toolchains/llvm/prebuilt/linux-x86_64/bin/x86_64-linux-android24-clang | tail -1)
       "$cc" -O2 -static -o /out/ssdp-guest /src/ssdp-guest.c'
    docker cp "$out/ssdp-guest" "$name:/tmp/ssdp-guest"
    ex "$name" adb root >/dev/null
    ex "$name" adb wait-for-device
    ex "$name" adb push /tmp/ssdp-guest /data/local/tmp/ssdp-guest >/dev/null
    ip=$(ex "$name" adb shell "ip -4 addr show wlan0" | sed -n 's/.*inet \([0-9.]*\).*/\1/p')
    # Once per boot: a second bridge or forward would only fail to bind.
    ex "$name" adb shell "chmod 755 /data/local/tmp/ssdp-guest; pidof ssdp-guest >/dev/null ||
      (/data/local/tmp/ssdp-guest $ip $port >/dev/null 2>&1 &); (nc -L -s $ip -p $sp nc 10.0.2.2 $sp >/dev/null 2>&1 &)"
    echo "ssdp bridge on $ip: searches to 10.0.2.2:$port, speaker port $sp forwarded"
    ;;
  down) docker rm -f "${1:-catodi-dev-phone-emu}" >/dev/null ;;
  *) sed -n '2,18p' "$0"; exit 2 ;;
esac
