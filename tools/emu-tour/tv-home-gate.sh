#!/bin/sh
# The TV tour's tv-web Home gate (tour.ts tvHomeGate, TV_HOME_GATE=tools/emu-tour/tv-home-gate.sh): a GPU Chromium,
# tv-web signed in on Home by tools/e2e/tv-budget.ts (its own server and generated library, first card within budget),
# then tools/e2e/tv-frames.ts walks Home with the D-pad at the C1 stand-in's CPU speed and fails above FRAMES_MAX_P95.
# Exit 0 = both within budget. The browser container is removed at the end, whatever happened.
# ponytail: FRAMES_MAX_P95 defaults to 100 ms, a first bound well above the 29 Nov measurements (apps/tv-web/spec.md);
# tighten it once a few green runs show the spread.
set -u
root=$(cd "$(dirname "$0")/../.." && pwd)
name=catodi-tvgate-gpu
port=${CDP_PORT:-9333}
cores=${EMU_CORES:-16-19}
docker rm -f "$name" >/dev/null 2>&1
docker run -d --name "$name" --device /dev/dri --gpus all -e NVIDIA_DRIVER_CAPABILITIES=all \
  --network "container:$(hostname)" --cpuset-cpus "$cores" \
  --entrypoint /ms-playwright/chromium-1248/chrome-linux64/chrome mcr.microsoft.com/playwright:v1.64.0-noble \
  --headless=new --no-sandbox --remote-debugging-port="$port" --window-size=1920,1080 --ignore-gpu-blocklist \
  --enable-gpu-rasterization --use-angle=vulkan --enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan \
  --disable-vulkan-surface about:blank >/dev/null || exit 1
log=$(mktemp)
(cd "$root" && exec env CDP="$port" KEEP=1 taskset -c "$cores" bun tools/e2e/tv-budget.ts >"$log" 2>&1) &
budget=$!
status=1
i=0
until grep -q '^kept:' "$log"; do
  kill -0 "$budget" 2>/dev/null || break
  i=$((i + 1))
  [ $i -lt 300 ] || break
  sleep 2
done
if grep -q '^kept:' "$log" && grep -q '✓ first card' "$log"; then
  (cd "$root" && FRAMES_MAX_P95=${FRAMES_MAX_P95:-100} taskset -c "$cores" bun tools/e2e/tv-frames.ts "$port") && status=0
else
  echo "tv-budget did not reach a kept Home within budget:" >&2
  tail -n 5 "$log" >&2
fi
kill -INT "$budget" 2>/dev/null
wait "$budget" 2>/dev/null
rm -f "$log"
docker rm -f "$name" >/dev/null 2>&1
exit $status
