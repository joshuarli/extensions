#!/bin/sh
# Letterboxd archive snapshot transport: publish one immutable,
# generation-named snapshot of the SQLite archive to Google Drive
# via the gcsf Rust CLI. Never touches the live database or WAL;
# never deletes remote objects. The watchdog's online backup
# (letterboxd.sqlite.backup) is the only source.
#
# Usage:
#   ops/drive-snapshot.sh publish [--root drive://archives/letterboxd/]
#   ops/drive-snapshot.sh restore <generation> <local-path>
#   ops/drive-snapshot.sh verify  <generation>
#
# Environment:
#   GCSF            path to the gcsf binary (default: gcsf on PATH)
#   GCSF_PROFILE    gcsf profile (default: personal)
#   DL_ROOT         archive root (default: /Volumes/Sync/letterboxd)
#   SNAPSHOT_ZSTD   1 to compress with zstd before upload (default: 0)
set -eu

GCSF=${GCSF:-gcsf}
PROFILE=${GCSF_PROFILE:-personal}
DL_ROOT=${DL_ROOT:-/Volumes/Sync/letterboxd}
DB="$DL_ROOT/letterboxd.sqlite"
BACKUP="$DB.backup"
ROOT=${SNAPSHOT_ROOT:-drive://archives/letterboxd/}

die() { echo "drive-snapshot: $*" >&2; exit 1; }

# Parse gcsf JSON output and require outcome=verified.
require_verified() {
  # $1 = captured JSON
  python3 - "$1" <<'PY'
import json, sys
try:
    doc = json.loads(sys.argv[1])
except Exception:
    sys.exit(1)
sys.exit(0 if doc.get("outcome") == "verified" else 1)
PY
}

# Print the remote object id from a verified cp receipt.
receipt_id() {
  python3 - "$1" <<'PY'
import json, sys
try:
    print(json.loads(sys.argv[1])["result"]["id"])
except Exception:
    sys.exit(1)
PY
}

publish() {
  [ -f "$BACKUP" ] || die "no backup at $BACKUP; run the watchdog backup first"
  generation=$(date -u +%Y%m%dT%H%M%SZ)
  stage="$DL_ROOT/.work/snapshot-$generation"
  mkdir -p "$stage"
  # Copy the backup into staging first: never read the live DB or WAL.
  cp "$BACKUP" "$stage/letterboxd.sqlite"
  if [ "${SNAPSHOT_ZSTD:-0}" = "1" ]; then
    command -v zstd >/dev/null 2>&1 || die "zstd not installed"
    zstd -q -f -19 "$stage/letterboxd.sqlite" -o "$stage/letterboxd.sqlite.zst"
    rm -f "$stage/letterboxd.sqlite"
    payload="$stage/letterboxd.sqlite.zst"
  else
    payload="$stage/letterboxd.sqlite"
  fi
  # Integrity proof before upload: the snapshot must open cleanly
  # and actually contain the archive schema (an empty file passes
  # integrity_check, so require the films table too).
  python3 - "$payload" <<'PY'
import sqlite3, sys
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
ok = db.execute("PRAGMA integrity_check").fetchone()[0]
if ok != "ok":
    sys.exit(f"integrity_check failed: {ok}")
tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
if "films" not in tables:
    sys.exit("snapshot is missing the films table")
print("integrity ok")
PY
  suffix=""
  [ "${SNAPSHOT_ZSTD:-0}" = "1" ] && suffix=".zst"
  remote="$ROOT$generation.sqlite$suffix"
  out=$("$GCSF" --profile "$PROFILE" cp "$payload" "$remote" --json) \
    || die "upload failed"
  require_verified "$out" || die "upload receipt was not verified"
  id=$(receipt_id "$out") || die "could not parse receipt id"
  # Verify the manifest independently: stat the object back.
  stat_out=$("$GCSF" --profile "$PROFILE" stat "$remote" --json) \
    || die "stat failed"
  require_verified "$stat_out" || die "stat receipt was not verified"
  echo "published generation=$generation id=$id remote=$remote"
  # Keep the staging copy until the next successful publish; it is
  # the recovery copy if the remote object is later lost.
  echo "staging kept at $stage"
}

restore() {
  generation=$1
  dest=$2
  [ -n "$generation" ] && [ -n "$dest" ] || die "usage: restore <generation> <local-path>"
  case "$generation" in
    *[!0-9A-Za-z-]*|*/*) die "invalid generation name" ;;
  esac
  remote="$ROOT$generation.sqlite"
  out=$("$GCSF" --profile "$PROFILE" cp "$remote" "$dest" --json) \
    || die "download failed"
  require_verified "$out" || die "download receipt was not verified"
  python3 - "$dest" <<'PY'
import sqlite3, sys, os
if not os.path.isfile(sys.argv[1]) or os.path.getsize(sys.argv[1]) == 0:
    sys.exit("restored file is missing or empty")
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
ok = db.execute("PRAGMA integrity_check").fetchone()[0]
if ok != "ok":
    sys.exit(f"restored integrity_check failed: {ok}")
tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
if "films" not in tables:
    sys.exit("restored snapshot is missing the films table")
PY
  echo "restored generation=$generation to $dest (integrity ok)"
}

verify() {
  generation=$1
  [ -n "$generation" ] || die "usage: verify <generation>"
  case "$generation" in
    *[!0-9A-Za-z-]*|*/*) die "invalid generation name" ;;
  esac
  tmp=$(mktemp -t "gcsf-verify.XXXXXX")
  trap 'rm -f "$tmp"' EXIT INT TERM
  out=$("$GCSF" --profile "$PROFILE" cp "$ROOT$generation.sqlite" "$tmp" --json) \
    || die "download failed"
  require_verified "$out" || die "download receipt was not verified"
  python3 - "$tmp" <<'PY'
import sqlite3, sys, os
if not os.path.isfile(sys.argv[1]) or os.path.getsize(sys.argv[1]) == 0:
    sys.exit("downloaded file is missing or empty")
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
ok = db.execute("PRAGMA integrity_check").fetchone()[0]
if ok != "ok":
    sys.exit(f"integrity_check failed: {ok}")
tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
if "films" not in tables:
    sys.exit("snapshot is missing the films table")
PY
  echo "verified generation=$generation"
}

case "${1:-}" in
  publish) shift; while [ $# -gt 0 ]; do case "$1" in
    --root) ROOT=$2; shift 2 ;;
    *) die "unknown publish option: $1" ;;
  esac; done; publish ;;
  restore) shift; restore "$@" ;;
  verify) shift; verify "$@" ;;
  *) echo "usage: $0 publish [--root drive://archives/letterboxd/] | restore <generation> <local-path> | verify <generation>" >&2; exit 2 ;;
esac
