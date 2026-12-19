#!/bin/sh
# Event-driven monitor for the supervised all-films crawl. Exits only when
# attention is needed: completion, stall (no crawl log growth for thirty
# minutes), supervisor death, or three crash-restarts within an hour. Rotates
# a consistent sqlite backup next to the archive every two hours. Events are
# appended to .work/tmp/letterboxd-watchdog-events.log; silence means healthy.
# Usage: ops/crawl-watchdog.sh   (DL_ROOT overrides the archive location)
set -u
root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$root" || exit 1
mkdir -p .work/tmp
exec >> .work/tmp/letterboxd-watchdog-events.log 2>&1
DB=${DL_ROOT:-/Volumes/Sync/letterboxd}/letterboxd/letterboxd.sqlite
lastlog=-1
stall=0
lastbackup=0
while true; do
  sleep 600
  now=$(date +%s)
  count=$(python3 -c "
import sqlite3
try:
    db = sqlite3.connect('file:$DB?mode=ro', uri=True)
    print(db.execute('select count(*) from films').fetchone()[0])
except Exception:
    print(-1)
" 2>/dev/null)
  running=$(pgrep -f 'cli.ts films' | head -1)
  supervised=$(pgrep -f 'supervised-crawl' | head -1)
  if tail -1 .work/tmp/letterboxd-all-supervisor.log 2>/dev/null | grep -q completed; then
    echo "$(date -u +%FT%TZ) COMPLETE count=$count"
    exit 0
  fi
  cutoff=$(date -u -v-1H +%FT%TZ 2>/dev/null || date -u -d '1 hour ago' +%FT%TZ)
  fails=$(awk -v c="$cutoff" '$1 > c && /failed/' .work/tmp/letterboxd-all-supervisor.log 2>/dev/null | wc -l | tr -d ' ')
  fails=${fails:-0}
  crawl_pid=$(pgrep -f 'cli.ts films' | head -1)
  crawl_age=$(ps -o etime= -p "$crawl_pid" 2>/dev/null | awk -F'[-:]' '{ if (NF==2) print $1*60+$2; else if (NF==3) print $1*3600+$2*60+$3; else if (NF==4) print $1*86400+$2*3600+$3*60+$4 }')
  crawl_age=${crawl_age:-0}
  if [ "$fails" -ge 3 ] && { [ -z "$crawl_pid" ] || [ "$crawl_age" -lt 240 ]; }; then
    echo "$(date -u +%FT%TZ) CRASHLOOP recent-fails=$fails count=$count — stopping supervisor and crawler"
    sup=$(pgrep -f 'letterboxd-all-supervised' | head -1)
    [ -n "$sup" ] && kill "$sup" 2>/dev/null
    sleep 1
    [ -n "$crawl_pid" ] && kill "$crawl_pid" 2>/dev/null
    exit 0
  fi
  if [ -z "$supervised" ]; then
    echo "$(date -u +%FT%TZ) SUPERVISOR-DEAD count=$count fails=$fails"
    exit 0
  fi
  logsize=$(stat -f %z .work/tmp/letterboxd-all-crawl.err 2>/dev/null || echo 0)
  if [ "$logsize" = "$lastlog" ]; then
    stall=$((stall + 1))
  else
    stall=0
  fi
  if [ "$stall" -ge 3 ]; then
    echo "$(date -u +%FT%TZ) STALLED logsize=$logsize count=$count running=${running:-none} fails=$fails"
    exit 0
  fi
  lastlog=$logsize
  # Disk budget: a rotation needs one full live-database copy plus headroom
  # for the WAL while the new backup is written. Skip (and log) rather than
  # risk ENOSPC on the live archive when free space is below 2x the live
  # file plus 256 MiB reserve.
  if [ $((now - lastbackup)) -ge 7200 ]; then
    dbbytes=$(stat -f %z "$DB" 2>/dev/null || echo 0)
    freebytes=$(df -k "$(dirname "$DB")" 2>/dev/null | awk 'NR==2 {print $4 * 1024}')
    need=$((dbbytes * 2 + 268435456))
    if [ -n "$freebytes" ] && [ "$freebytes" -lt "$need" ]; then
      echo "$(date -u +%FT%TZ) BACKUP-SKIPPED free=$freebytes need=$need db=$dbbytes (live+WAL+new-backup budget)"
    elif python3 -c "
import sqlite3
src = sqlite3.connect('file:$DB?mode=ro', uri=True)
dst = sqlite3.connect('$DB.backup-new')
src.backup(dst)
dst.close()
src.close()
" 2>/dev/null; then
      mv -f "$DB.backup-new" "$DB.backup" 2>/dev/null && lastbackup=$now
    else
      rm -f "$DB.backup-new"
    fi
  fi
done
