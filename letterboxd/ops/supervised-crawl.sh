#!/bin/sh
# Restart-on-crash supervisor for the all-films crawl. The crawl exits with
# code 42 on its memory-bounding rotation budget, which restarts immediately
# without logging a failure. Logs append under .work/tmp at the repo root.
# Usage: ops/supervised-crawl.sh   (DL_ROOT overrides the archive destination)
set -u
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd "$root" || exit 1
mkdir -p .work/tmp
attempt=0
while true; do
  attempt=$((attempt+1))
  echo "$(date -u +%FT%TZ) attempt $attempt" >> .work/tmp/letterboxd-all-supervisor.log
  DL_ROOT=${DL_ROOT:-/Volumes/Sync/letterboxd} "$root/xsh/run" "$root/letterboxd/main.xsh" films --all --rate 30 >> .work/tmp/letterboxd-all-crawl.out 2>> .work/tmp/letterboxd-all-crawl.err
  code=$?
  if [ "$code" -eq 0 ]; then
    echo "$(date -u +%FT%TZ) completed" >> .work/tmp/letterboxd-all-supervisor.log
    exit 0
  fi
  if [ "$code" -eq 42 ]; then
    echo "$(date -u +%FT%TZ) rotation restart" >> .work/tmp/letterboxd-all-supervisor.log
    continue
  fi
  echo "$(date -u +%FT%TZ) failed($code); restarting in 30s" >> .work/tmp/letterboxd-all-supervisor.log
  sleep 30
done
