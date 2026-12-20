#!/bin/sh
# Letterboxd archive snapshot transport: publish one immutable,
# generation-named snapshot of the SQLite archive to Google Drive
# via the gcsf Rust CLI. Never touches the live database or WAL;
# never deletes remote objects. The watchdog's online backup
# (letterboxd.sqlite.backup) is the only source.
#
# Path convention matches crawl-watchdog.sh and supervised-crawl.sh:
#   DB=${DL_ROOT:-/Volumes/Sync/letterboxd}/letterboxd/letterboxd.sqlite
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
#   SNAPSHOT_KEEP   staging directories to retain (default: 3)
set -eu

GCSF=${GCSF:-gcsf}
PROFILE=${GCSF_PROFILE:-personal}
DL_ROOT=${DL_ROOT:-/Volumes/Sync/letterboxd}
DB=${DL_ROOT}/letterboxd/letterboxd.sqlite
BACKUP="$DB.backup"
ROOT=${SNAPSHOT_ROOT:-drive://archives/letterboxd/}
KEEP=${SNAPSHOT_KEEP:-3}
RESERVE_BYTES=${SNAPSHOT_RESERVE_BYTES:-268435456}

die() { echo "drive-snapshot: $*" >&2; exit 1; }

require_verified() {
  python3 - "$1" <<'PY'
import json, sys
try:
    doc = json.loads(sys.argv[1])
except Exception:
    sys.exit(1)
sys.exit(0 if doc.get("outcome") == "verified" else 1)
PY
}

receipt_id() {
  python3 - "$1" <<'PY'
import json, sys
try:
    print(json.loads(sys.argv[1])["result"]["id"])
except Exception:
    sys.exit(1)
PY
}

valid_generation() {
  case "$1" in
    ''|*[!0-9A-Za-z-]*|*/*) die "invalid generation name: $1" ;;
  esac
}

free_bytes() {
  df -k "$1" 2>/dev/null | awk 'NR==2 {print $4 * 1024}'
}

# Require free space >= need_bytes on the filesystem containing $1.
require_free_space() {
  local dir=$1 need=$2
  local free
  free=$(free_bytes "$dir")
  [ -n "$free" ] || die "cannot determine free space on $dir; refusing"
  [ "$free" -ge "$need" ] || die "insufficient free space on $dir: have $free, need $need"
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

# Decompress $1 into $2 if $3 is .zst; otherwise copy. Always produce $2.
# The extension is passed explicitly: callers download into mktemp
# files, which carry no .zst suffix.
materialize_sqlite() {
  if [ "${3:-}" = ".zst" ]; then
    command -v zstd >/dev/null 2>&1 || die "zstd not installed"
    zstd -q -d -f -c "$1" > "$2"
  else
    cp "$1" "$2"
  fi
}

# Validate a SQLite file at $1: non-empty, integrity ok, films table
# present, and (when $2 given) film count equals $2.
validate_sqlite() {
  python3 - "$1" "${2:-}" <<'PY'
import sqlite3, sys, os
path = sys.argv[1]
if not os.path.isfile(path) or os.path.getsize(path) == 0:
    sys.exit("file is missing or empty")
db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
ok = db.execute("PRAGMA integrity_check").fetchone()[0]
if ok != "ok":
    sys.exit(f"integrity_check failed: {ok}")
tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
if "films" not in tables:
    sys.exit("snapshot is missing the films table")
if len(sys.argv) > 2 and sys.argv[2]:
    count = db.execute("SELECT COUNT(*) FROM films").fetchone()[0]
    if count != int(sys.argv[2]):
        sys.exit(f"film count mismatch: expected {sys.argv[2]}, got {count}")
PY
}

# Prune old staging directories, keeping the newest $KEEP.
prune_staging() {
  local base=$1
  [ -d "$base" ] || return 0
  ls -1dt "$base"/snapshot-* 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
    rm -rf "$old"
  done
}

publish() {
  [ -f "$BACKUP" ] || die "no backup at $BACKUP; run the watchdog backup first"
  generation=$(date -u +%Y%m%dT%H%M%SZ)
  stage="$DL_ROOT/.work/snapshot-$generation"
  payload_name=letterboxd.sqlite
  [ "${SNAPSHOT_ZSTD:-0}" = "1" ] && payload_name=letterboxd.sqlite.zst
  # Budget: one copy of the backup in staging plus the zstd output
  # (if compressing) plus reserve. Fail closed when free space is
  # unknown or below the requirement.
  local backup_bytes
  backup_bytes=$(stat -f %z "$BACKUP" 2>/dev/null || stat -c %s "$BACKUP" 2>/dev/null) || die "cannot stat backup"
  local need=$((backup_bytes * 2 + RESERVE_BYTES))
  mkdir -p "$(dirname "$stage")"
  require_free_space "$(dirname "$stage")" "$need"
  mkdir -p "$stage"
  cp "$BACKUP" "$stage/letterboxd.sqlite"
  if [ "${SNAPSHOT_ZSTD:-0}" = "1" ]; then
    command -v zstd >/dev/null 2>&1 || die "zstd not installed"
    zstd -q -f -19 "$stage/letterboxd.sqlite" -o "$stage/letterboxd.sqlite.zst"
    rm -f "$stage/letterboxd.sqlite"
  fi
  payload="$stage/$payload_name"
  # Validate the payload before upload: decompress if needed, then
  # integrity-check the SQLite bytes themselves.
  local check="$stage/.validate.sqlite"
  materialize_sqlite "$payload" "$check" "$(case "$payload_name" in *.zst) echo .zst;; *) echo "";; esac)"
  validate_sqlite "$check" || die "snapshot failed pre-upload validation"
  local film_count
  film_count=$(python3 -c "import sqlite3; print(sqlite3.connect('file:$check?mode=ro', uri=True).execute('SELECT COUNT(*) FROM films').fetchone()[0])")
  rm -f "$check"
  local payload_sha payload_size
  payload_sha=$(sha256_file "$payload") || die "cannot hash payload"
  payload_size=$(stat -f %z "$payload" 2>/dev/null || stat -c %s "$payload")
  # Immutable generation manifest, uploaded next to the payload.
  python3 - "$stage/manifest.json" "$generation" "$payload_name" "$payload_sha" "$payload_size" "$film_count" <<'PY'
import json, sys
doc = {
    "generation": sys.argv[2], "payload": sys.argv[3], "sha256": sys.argv[4],
    "size": int(sys.argv[5]), "films": int(sys.argv[6]),
    "published_at": sys.argv[2],
}
with open(sys.argv[1], "w") as fh:
    json.dump(doc, fh, indent=2, sort_keys=True)
    fh.write("\n")
PY
  remote="$ROOT$generation.$payload_name"
  out=$("$GCSF" --profile "$PROFILE" cp "$payload" "$remote" --json) \
    || die "upload failed"
  require_verified "$out" || die "upload receipt was not verified"
  id=$(receipt_id "$out") || die "could not parse receipt id"
  manifest_out=$("$GCSF" --profile "$PROFILE" cp "$stage/manifest.json" "$ROOT$generation.manifest.json" --json) \
    || die "manifest upload failed"
  require_verified "$manifest_out" || die "manifest receipt was not verified"
  stat_out=$("$GCSF" --profile "$PROFILE" stat "$remote" --json) \
    || die "stat failed"
  require_verified "$stat_out" || die "stat receipt was not verified"
  echo "published generation=$generation id=$id remote=$remote sha256=$payload_sha films=$film_count"
  prune_staging "$DL_ROOT/.work"
}

# Download a remote object to a temp file and return its path.
download_to_tmp() {
  local remote=$1 prefix=$2
  local tmp
  tmp=$(mktemp -t "$prefix.XXXXXX")
  local out
  out=$("$GCSF" --profile "$PROFILE" cp "$remote" "$tmp" --json) \
    || { rm -f "$tmp"; die "download failed"; }
  require_verified "$out" || { rm -f "$tmp"; die "download receipt was not verified"; }
  printf '%s' "$tmp"
}

restore() {
  generation=$1
  dest=$2
  [ -n "$generation" ] && [ -n "$dest" ] || die "usage: restore <generation> <local-path>"
  valid_generation "$generation"
  # Manifest first: it tells us the payload name and expected hash.
  local manifest
  manifest=$(download_to_tmp "$ROOT$generation.manifest.json" "gcsf-manifest") \
    || die "manifest download failed"
  local payload_name expected_sha film_count
  payload_name=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['payload'])" "$manifest")
  expected_sha=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['sha256'])" "$manifest")
  film_count=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['films'])" "$manifest")
  # Stage the download next to the destination, validate fully,
  # then publish atomically. The destination is never written
  # until the payload is independently verified.
  local staged
  staged=$(download_to_tmp "$ROOT$generation.$payload_name" "gcsf-restore") \
    || die "payload download failed"
  local actual_sha
  actual_sha=$(sha256_file "$staged") || die "cannot hash downloaded payload"
  [ "$actual_sha" = "$expected_sha" ] || { rm -f "$staged" "$manifest"; die "payload hash mismatch: expected $expected_sha, got $actual_sha"; }
  local dest_tmp="$dest.tmp.$$"
  materialize_sqlite "$staged" "$dest_tmp" "$(case "$payload_name" in *.zst) echo .zst;; *) echo "";; esac)" || { rm -f "$staged" "$manifest" "$dest_tmp"; die "decompression failed"; }
  validate_sqlite "$dest_tmp" "$film_count" || { rm -f "$staged" "$manifest" "$dest_tmp"; die "restored payload failed validation"; }
  rm -f "$staged" "$manifest"
  mv -f "$dest_tmp" "$dest"
  echo "restored generation=$generation to $dest (integrity ok, sha256=$actual_sha, films=$film_count)"
}

verify() {
  generation=$1
  [ -n "$generation" ] || die "usage: verify <generation>"
  valid_generation "$generation"
  local manifest
  manifest=$(download_to_tmp "$ROOT$generation.manifest.json" "gcsf-verify-manifest") \
    || die "manifest download failed"
  local payload_name expected_sha film_count
  payload_name=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['payload'])" "$manifest")
  expected_sha=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['sha256'])" "$manifest")
  film_count=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['films'])" "$manifest")
  local staged check
  staged=$(download_to_tmp "$ROOT$generation.$payload_name" "gcsf-verify") \
    || die "payload download failed"
  local actual_sha
  actual_sha=$(sha256_file "$staged") || die "cannot hash downloaded payload"
  [ "$actual_sha" = "$expected_sha" ] || { rm -f "$staged" "$manifest"; die "payload hash mismatch"; }
  check=$(mktemp -t "gcsf-verify-sqlite.XXXXXX")
  materialize_sqlite "$staged" "$check" "$(case "$payload_name" in *.zst) echo .zst;; *) echo "";; esac)" || { rm -f "$staged" "$manifest" "$check"; die "decompression failed"; }
  validate_sqlite "$check" "$film_count" || { rm -f "$staged" "$manifest" "$check"; die "downloaded snapshot failed validation"; }
  rm -f "$staged" "$manifest" "$check"
  echo "verified generation=$generation (sha256=$actual_sha, films=$film_count)"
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
