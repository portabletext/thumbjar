#!/bin/sh
# Scratch probe: what `npx vite` does between start and listening, right after the simulator boots.
mkdir -p out
log=out/vite-probe.log
t0=$(date +%s)
ts() { echo "$(($(date +%s) - t0))s $(date -u +%H:%M:%S) $*" >> "$log"; }
ts "wrapper start, cwd $(pwd), node $(command -v node)"
(
  sampled=0
  while :; do
    ts "--- sample"
    ps -axo pid,ppid,pgid,stat,etime,time,%cpu,rss,command | grep -E 'node|npx|vite|esbuild|rolldown|npm' | grep -v grep >> "$log"
    echo "top cpu:" >> "$log"
    ps -arxo %cpu,pid,etime,comm | head -10 >> "$log"
    lsof -nP -iTCP:5173 >> "$log" 2>&1
    uptime >> "$log"
    vm_stat | head -6 >> "$log"
    now=$(($(date +%s) - t0))
    if [ $sampled -eq 0 ] && [ $now -ge 45 ] && ! lsof -nP -iTCP:5173 -sTCP:LISTEN > /dev/null 2>&1; then
      sampled=1
      ts "not listening after 45s: sampling node stacks"
      for p in $(pgrep -f 'vite|npx|node'); do
        sample "$p" 3 -file "out/vite-sample-$p.txt" > /dev/null 2>&1
      done
      sudo log show --last 3m --style compact --predicate 'process == "syspolicyd" OR process == "XprotectService" OR process == "amfid" OR subsystem == "com.apple.syspolicy"' > out/vite-policy.log 2>&1
    fi
    sleep 3
  done
) &
ts "exec npx --no vite"
npx --no vite vite-page --host 127.0.0.1 --port 5173 --strictPort 2>&1 | while IFS= read -r line; do
  ts "vite: $line"
  echo "$line"
done
ts "vite ended"
