#!/bin/sh
# Offline round-trip tests for ops/drive-snapshot.sh against a mock
# gcsf transport. No real cloud account is touched.
# Usage: sh letterboxd-archive-cli/test/drive-snapshot.test.sh
set -u
script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
root=$(CDPATH= cd -- "$script_dir/../.." && pwd)
fail=0
pass() { echo "ok - $1"; }
bad() { echo "not ok - $1"; fail=1; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT INT TERM
export DL_ROOT="$work"
export GCSF="$script_dir/mock-gcsf.sh"
export MOCK_STORE="$work/store"
mkdir -p "$DL_ROOT/letterboxd"

# Build a fixture backup with a films table.
python3 - "$DL_ROOT/letterboxd/letterboxd.sqlite.backup" <<'PY'
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("CREATE TABLE films (id INTEGER PRIMARY KEY, title TEXT)")
db.executemany("INSERT INTO films VALUES (?, ?)", [(1, "Alpha"), (2, "Beta"), (3, "Gamma")])
db.commit(); db.close()
PY

# Publish (uncompressed).
out=$(SNAPSHOT_ROOT="drive://snap/" SNAPSHOT_ZSTD=0 sh "$root/letterboxd-archive-cli/ops/drive-snapshot.sh" publish 2>&1) || bad "publish uncompressed: $out"
gen=$(printf '%s' "$out" | sed -n 's/.*generation=\([0-9TZ]*\).*/\1/p')
[ -n "$gen" ] || bad "no generation in publish output: $out"
pass "publish uncompressed"

# Publish (compressed).
out=$(SNAPSHOT_ROOT="drive://snap/" SNAPSHOT_ZSTD=1 sh "$root/letterboxd-archive-cli/ops/drive-snapshot.sh" publish 2>&1) || bad "publish compressed: $out"
gen_z=$(printf '%s' "$out" | sed -n 's/.*generation=\([0-9TZ]*\).*/\1/p')
[ -n "$gen_z" ] || bad "no generation in compressed publish: $out"
pass "publish compressed"

# Verify both (exercises manifest + decompress + hash paths).
SNAPSHOT_ROOT="drive://snap/" sh "$root/letterboxd-archive-cli/ops/drive-snapshot.sh" verify "$gen" >/dev/null 2>&1 \
  || bad "verify uncompressed $gen"
SNAPSHOT_ROOT="drive://snap/" sh "$root/letterboxd-archive-cli/ops/drive-snapshot.sh" verify "$gen_z" >/dev/null 2>&1 \
  || bad "verify compressed $gen_z"
pass "verify compressed and uncompressed"

# Restore compressed generation; destination must be the decompressed DB.
SNAPSHOT_ROOT="drive://snap/" sh "$root/letterboxd-archive-cli/ops/drive-snapshot.sh" restore "$gen_z" "$work/restored.sqlite" >/dev/null 2>&1 \
  || bad "restore compressed"
python3 - "$work/restored.sqlite" <<'PY' || bad "restored contents"
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
assert db.execute("SELECT COUNT(*) FROM films").fetchone()[0] == 3
assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
PY
pass "restore compressed, integrity ok, 3 films"

# Restore uncompressed generation.
SNAPSHOT_ROOT="drive://snap/" sh "$root/letterboxd-archive-cli/ops/drive-snapshot.sh" restore "$gen" "$work/restored2.sqlite" >/dev/null 2>&1 \
  || bad "restore uncompressed"
[ -f "$work/restored2.sqlite" ] && pass "restore uncompressed" || bad "restore uncompressed missing"

# Tampered download must be refused and must not clobber a destination.
printf 'preexisting' > "$work/keep.sqlite"
if MOCK_TAMPER=1 SNAPSHOT_ROOT="drive://snap/" sh "$root/letterboxd-archive-cli/ops/drive-snapshot.sh" restore "$gen_z" "$work/keep.sqlite" >/dev/null 2>&1; then
  bad "tampered restore succeeded"
elif [ "$(cat "$work/keep.sqlite")" = "preexisting" ]; then
  pass "tampered restore refused, destination untouched"
else
  bad "tampered restore clobbered destination"
fi

# Missing backup must fail closed.
rm -f "$DL_ROOT/letterboxd/letterboxd.sqlite.backup"
if SNAPSHOT_ROOT="drive://snap/" sh "$root/letterboxd-archive-cli/ops/drive-snapshot.sh" publish >/dev/null 2>&1; then
  bad "publish without backup succeeded"
else
  pass "publish without backup refused"
fi

# Staging retention: create extra staging dirs and publish one more;
# at most $SNAPSHOT_KEEP + 1 dirs should remain after the publish.
python3 - "$DL_ROOT/letterboxd/letterboxd.sqlite.backup" <<'PY'
import sqlite3, sys
db = sqlite3.connect(sys.argv[1]); db.execute("CREATE TABLE IF NOT EXISTS films (id INTEGER PRIMARY KEY, title TEXT)")
db.commit(); db.close()
PY
for n in 1 2 3 4 5; do mkdir -p "$DL_ROOT/.work/snapshot-20200101T00000${n}Z"; done
SNAPSHOT_KEEP=2 SNAPSHOT_ROOT="drive://snap/" sh "$root/letterboxd-archive-cli/ops/drive-snapshot.sh" publish >/dev/null 2>&1
count=$(find "$DL_ROOT/.work" -maxdepth 1 -type d -name 'snapshot-*' | wc -l | tr -d ' ')
[ "$count" -le 3 ] && pass "staging retention bounded ($count dirs)" || bad "staging retention unbounded ($count dirs)"

[ "$fail" = 0 ] && echo "all drive-snapshot tests passed"
exit "$fail"
