#!/bin/sh
# Letterboxd archive snapshot transport: publish one immutable,
# generation-named snapshot of the SQLite archive to Google Drive with
# gdrive. Never touches the live database or WAL; never deletes remote
# objects. The watchdog's online backup (letterboxd.sqlite.backup) is the
# only source.
#
# Path convention matches crawl-watchdog.sh and supervised-crawl.sh:
#   DB=${DL_ROOT:-/Volumes/Sync/letterboxd}/letterboxd/letterboxd.sqlite
#
# Usage:
#   ops/drive-snapshot.sh publish [--root drive://archives/letterboxd/]
#   ops/drive-snapshot.sh restore <generation> <local-path>
#   ops/drive-snapshot.sh verify  <generation>
#
# A failed transfer exits with gdrive's exit code; 7 means run the same
# command again. The next publish first finishes an interrupted generation.
#
# Environment:
#   GDRIVE          path to the gdrive binary (default: gdrive on PATH)
#   GDRIVE_PROFILE  gdrive profile (default: personal)
#   DL_ROOT         archive root (default: /Volumes/Sync/letterboxd)
#   SNAPSHOT_ROOT   remote folder (default: drive://archives/letterboxd/)
#   SNAPSHOT_ZSTD   1 to compress with zstd before upload (default: 0)
#   SNAPSHOT_KEEP   staging directories to retain (default: 3)
set -eu

GDRIVE=${GDRIVE:-gdrive}
PROFILE=${GDRIVE_PROFILE:-personal}
DL_ROOT=${DL_ROOT:-/Volumes/Sync/letterboxd}
DB=${DL_ROOT}/letterboxd/letterboxd.sqlite
BACKUP="$DB.backup"
STAGING="$DL_ROOT/.work"
ROOT=${SNAPSHOT_ROOT:-drive://archives/letterboxd/}
KEEP=${SNAPSHOT_KEEP:-3}
RESERVE_BYTES=${SNAPSHOT_RESERVE_BYTES:-268435456}

die() { echo "drive-snapshot: $*" >&2; exit 1; }

# Print one field, such as result.id, of the JSON document in file $1.
json_field() {
  python3 - "$1" "$2" <<'PY'
import json, sys
try:
    with open(sys.argv[1]) as fh:
        value = json.load(fh)
    for key in sys.argv[2].split("."):
        value = value[key]
except Exception:
    sys.exit(1)
print(value)
PY
}

# Run one gdrive copy from $1 to $2 and leave its receipt in file $3.
transfer() {
  local status=0
  "$GDRIVE" --profile "$PROFILE" cp --json -- "$1" "$2" > "$3" || status=$?
  if [ "$status" != 0 ]; then
    echo "drive-snapshot: gdrive exited $status ($(json_field "$3" error.category || echo unknown)) copying to $2" >&2
    exit "$status"
  fi
  [ "$(json_field "$3" outcome)" = verified ] || die "receipt was not verified: $2"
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
db = sqlite3.connect(f"file:{path}?immutable=1", uri=True)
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

# A prepared stage has a manifest; an uploaded one is also marked published.
is_pending() { [ -f "$1/manifest.json" ] && [ ! -e "$1/published" ]; }

# Prune staging directories, keeping the newest $KEEP and any pending upload.
prune_staging() {
  ls -1dt "$STAGING"/snapshot-* 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r old; do
    is_pending "$old" || rm -rf "$old"
  done
}

# Stage and validate a copy of the backup. Sets stage.
prepare() {
  [ -f "$BACKUP" ] || die "no backup at $BACKUP; run the watchdog backup first"
  local generation payload_name=letterboxd.sqlite
  generation=$(date -u +%Y%m%dT%H%M%SZ)
  stage="$STAGING/snapshot-$generation"
  [ "${SNAPSHOT_ZSTD:-0}" = "1" ] && payload_name=letterboxd.sqlite.zst
  # Budget: one copy of the backup in staging plus the zstd output
  # (if compressing) plus reserve. Fail closed when free space is
  # unknown or below the requirement.
  local backup_bytes
  backup_bytes=$(stat -f %z "$BACKUP" 2>/dev/null || stat -c %s "$BACKUP" 2>/dev/null) || die "cannot stat backup"
  mkdir -p "$STAGING"
  require_free_space "$STAGING" $((backup_bytes * 2 + RESERVE_BYTES))
  mkdir "$stage" || die "generation $generation already exists"
  cp "$BACKUP" "$stage/letterboxd.sqlite"
  if [ "${SNAPSHOT_ZSTD:-0}" = "1" ]; then
    command -v zstd >/dev/null 2>&1 || die "zstd not installed"
    zstd -q -f -19 "$stage/letterboxd.sqlite" -o "$stage/letterboxd.sqlite.zst"
    rm -f "$stage/letterboxd.sqlite"
  fi
  local payload="$stage/$payload_name"
  # Validate the payload before upload: decompress if needed, then
  # integrity-check the SQLite bytes themselves.
  local check="$stage/.validate.sqlite"
  materialize_sqlite "$payload" "$check" "${payload_name#letterboxd.sqlite}"
  validate_sqlite "$check" || die "snapshot failed pre-upload validation"
  local film_count
  film_count=$(python3 -c "import sqlite3,sys; print(sqlite3.connect(f'file:{sys.argv[1]}?immutable=1', uri=True).execute('SELECT COUNT(*) FROM films').fetchone()[0])" "$check")
  rm -f "$check"
  local payload_sha payload_size
  payload_sha=$(sha256_file "$payload") || die "cannot hash payload"
  payload_size=$(stat -f %z "$payload" 2>/dev/null || stat -c %s "$payload")
  # Immutable generation manifest, uploaded next to the payload. Its rename
  # marks the stage as ready, so it comes last.
  python3 - "$stage/manifest.json.new" "$generation" "$payload_name" "$payload_sha" "$payload_size" "$film_count" <<'PY'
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
  mv "$stage/manifest.json.new" "$stage/manifest.json"
}

# Upload the payload, then the manifest that makes the generation restorable.
upload() {
  local stage=$1 generation payload_name sha films remote
  generation=$(json_field "$stage/manifest.json" generation)
  payload_name=$(json_field "$stage/manifest.json" payload)
  sha=$(json_field "$stage/manifest.json" sha256)
  films=$(json_field "$stage/manifest.json" films)
  remote="$ROOT$generation.$payload_name"
  transfer "$stage/$payload_name" "$remote" "$stage/receipt.json"
  [ "$(json_field "$stage/receipt.json" result.sha256)" = "$sha" ] \
    || die "receipt hash does not match the payload"
  transfer "$stage/manifest.json" "$ROOT$generation.manifest.json" "$stage/manifest-receipt.json"
  : > "$stage/published"
  echo "published generation=$generation id=$(json_field "$stage/receipt.json" result.id) remote=$remote sha256=$sha films=$films"
}

publish() {
  local pending finished=
  for pending in "$STAGING"/snapshot-*; do
    is_pending "$pending" || continue
    upload "$pending"
    finished=$pending
  done
  if [ -z "$finished" ] || [ "$BACKUP" -nt "$finished/manifest.json" ]; then
    prepare
    upload "$stage"
  fi
  prune_staging
}

# Download generation $1 into directory $2 and validate it. Sets archive,
# actual_sha and film_count.
fetch_generation() {
  valid_generation "$1"
  transfer "$ROOT$1.manifest.json" "$2/manifest.json" "$2/receipt.json"
  local payload_name expected_sha
  payload_name=$(json_field "$2/manifest.json" payload)
  expected_sha=$(json_field "$2/manifest.json" sha256)
  film_count=$(json_field "$2/manifest.json" films)
  case "$payload_name" in
    letterboxd.sqlite|letterboxd.sqlite.zst) ;;
    *) die "unexpected payload name in manifest: $payload_name" ;;
  esac
  transfer "$ROOT$1.$payload_name" "$2/payload" "$2/receipt.json"
  actual_sha=$(sha256_file "$2/payload") || die "cannot hash downloaded payload"
  [ "$actual_sha" = "$expected_sha" ] || die "payload hash mismatch: expected $expected_sha, got $actual_sha"
  archive="$2/archive.sqlite"
  materialize_sqlite "$2/payload" "$archive" "${payload_name#letterboxd.sqlite}" || die "decompression failed"
  validate_sqlite "$archive" "$film_count" || die "downloaded snapshot failed validation"
}

# Make a scratch directory in $1 that is removed on exit. Sets scratch.
make_scratch() {
  mkdir -p "$1"
  scratch=$(mktemp -d "$1/.drive-snapshot.XXXXXX")
  trap 'rm -rf "$scratch"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
}

# The destination is replaced by a rename, only once the download validates.
restore() {
  [ $# = 2 ] || die "usage: restore <generation> <local-path>"
  make_scratch "$(dirname "$2")"
  fetch_generation "$1" "$scratch"
  mv -f "$archive" "$2"
  echo "restored generation=$1 to $2 (integrity ok, sha256=$actual_sha, films=$film_count)"
}

verify() {
  [ $# = 1 ] || die "usage: verify <generation>"
  make_scratch "$STAGING"
  fetch_generation "$1" "$scratch"
  echo "verified generation=$1 (sha256=$actual_sha, films=$film_count)"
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
