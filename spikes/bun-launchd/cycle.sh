#!/bin/bash
# Spike bun-launchd (architecture §12): 24 h of SIGSTOP/SIGCONT and kill cycles against the compiled worker under
# launchd on the Mac mini. Run on the Mac, with the daemon from deploy/launchd installed and enrolled:
#   sudo ./cycle.sh [seconds, default 86400] [log, default ./cycle.csv]
# Every 20-60 s it does one of: stop for 1-30 s then continue (the worker must carry on: its lease is 60 s), SIGTERM
# (it must hand back its attempt and exit; launchd restarts it), SIGKILL (launchd restarts it). After a restart it
# checks a new pid appears within 20 s and that the log shows "registered" again. One CSV row per cycle; the summary
# at the end is the verdict input. Exits 1 on the first cycle where the worker did not come back.
set -u
LABEL=system/tv.catodi.worker
DURATION=${1:-86400}
OUT=${2:-./cycle.csv}
LOG=/Users/Shared/catodi-worker/worker.log

pid_of() { launchctl print "$LABEL" 2>/dev/null | awk '/^\tpid = / { print $3 }'; }
rss_kb() { ps -o rss= -p "$1" 2>/dev/null | tr -d ' '; }
registered_count() { grep -c '"msg":"registered"' "$LOG" 2>/dev/null || echo 0; }

wait_new_pid() { # old pid → prints the new pid, or nothing after 20 s
  for _ in $(seq 1 40); do
    p=$(pid_of)
    if [ -n "$p" ] && [ "$p" != "$1" ]; then echo "$p"; return; fi
    sleep 0.5
  done
}

wait_registered() { # count before → 0 when the log shows one more "registered" within 30 s
  for _ in $(seq 1 60); do
    [ "$(registered_count)" -gt "$1" ] && return 0
    sleep 0.5
  done
  return 1
}

echo "time,cycle,action,pid,new_pid,rss_kb,recovered_ms,ok" > "$OUT"
end=$(( $(date +%s) + DURATION ))
n=0; fails=0
while [ "$(date +%s)" -lt "$end" ]; do
  n=$((n + 1))
  pid=$(pid_of)
  if [ -z "$pid" ]; then echo "$(date -u +%FT%TZ),$n,none,,,,,no" >> "$OUT"; echo "worker not running"; exit 1; fi
  rss=$(rss_kb "$pid")
  case $((RANDOM % 4)) in
    0|1)
      action=stop; kill -STOP "$pid"; sleep $((1 + RANDOM % 30)); kill -CONT "$pid"; sleep 2
      new=$(pid_of); ok=$([ "$new" = "$pid" ] && echo yes || echo no); ms=0 ;;
    2|3)
      [ $((RANDOM % 2)) -eq 0 ] && action=term || action=kill
      before=$(registered_count); t0=$(perl -MTime::HiRes=time -e 'printf "%d", time*1000')
      kill "-$( [ "$action" = term ] && echo TERM || echo KILL )" "$pid"
      new=$(wait_new_pid "$pid")
      if [ -n "$new" ] && wait_registered "$before"; then ok=yes; else ok=no; fi
      ms=$(( $(perl -MTime::HiRes=time -e 'printf "%d", time*1000') - t0 )) ;;
  esac
  echo "$(date -u +%FT%TZ),$n,$action,$pid,${new:-},${rss:-},$ms,$ok" >> "$OUT"
  if [ "$ok" != yes ]; then fails=$((fails + 1)); echo "cycle $n ($action) failed"; exit 1; fi
  sleep $((20 + RANDOM % 41))
done
echo "cycles=$n failures=$fails"
awk -F, 'NR > 1 { c[$3]++; if ($7 > m[$3]) m[$3] = $7 } END { for (a in c) printf "%s: %d cycles, slowest recovery %d ms\n", a, c[a], m[a] }' "$OUT"
