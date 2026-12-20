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
#   ops/drive-snapshot.sh publish
#   ops/drive-snapshot.sh restore <generation> <local-path>
#   ops/drive-snapshot.sh verify  <generation>
#
# A failed transfer exits with gdrive's exit code; 7 means run the same
# command again. The next publish first finishes an interrupted generation,
# and publishes a new one only if the backup changed.
#
# Environment:
#   GDRIVE          path to the gdrive binary (default: gdrive on PATH)
#   GDRIVE_PROFILE  gdrive profile (default: personal)
#   DL_ROOT         archive root (default: /Volumes/Sync/letterboxd)
#   SNAPSHOT_ROOT   remote folder, ending in / (default: drive://archives/letterboxd/)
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
  df -kP "$1" 2>/dev/null | awk 'NR==2 {print $4 * 1024}'
}

# Require free space >= need_bytes on the filesystem containing $1.
require_free_space() {
  local dir="$1" need="$2"
  local free
  free=$(free_bytes "$dir")
  [ -n "$free" ] || die "cannot determine free space on $dir; refusing"
  [ "$free" -ge "$need" ] || die "insufficient free space on $dir: have $free, need $need"
}

sha256_stdin() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi | awk '{print $1}'
}

sha256_file() { sha256_stdin < "$1"; }

# Validate a SQLite file at $1 (non-empty, integrity ok, films table present)
# and print its film count.
validate_sqlite() {
  python3 - "$1" <<'PY'
import os, pathlib, sqlite3, sys
path = pathlib.Path(sys.argv[1]).resolve()
if not path.is_file() or os.path.getsize(path) == 0:
    sys.exit("file is missing or empty")
db = sqlite3.connect(path.as_uri() + "?immutable=1", uri=True)
ok = db.execute("PRAGMA integrity_check").fetchone()[0]
if ok != "ok":
    sys.exit(f"integrity_check failed: {ok}")
tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
if "films" not in tables:
    sys.exit("snapshot is missing the films table")
print(db.execute("SELECT COUNT(*) FROM films").fetchone()[0])
PY
}

# Remove the unfinished directory $1 if the script ends before keep_scratch.
discard_on_exit() {
  scratch=$1
  trap 'rm -rf "$scratch"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
}

keep_scratch() { trap - EXIT INT TERM; }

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
  local generation payload_name=letterboxd.sqlite
  generation=$(date -u +%Y%m%dT%H%M%SZ)
  stage="$STAGING/snapshot-$generation"
  [ "${SNAPSHOT_ZSTD:-0}" = "1" ] && payload_name=letterboxd.sqlite.zst
  # Budget: one copy of the backup in staging plus the zstd output
  # (if compressing) plus reserve. Fail closed when free space is
  # unknown or below the requirement.
  mkdir -p "$STAGING"
  require_free_space "$STAGING" $(($(wc -c < "$BACKUP") * 2 + RESERVE_BYTES))
  mkdir "$stage" || die "generation $generation already exists"
  discard_on_exit "$stage"
  local archive="$stage/letterboxd.sqlite" payload="$stage/$payload_name"
  cp "$BACKUP" "$archive"
  local films archive_sha
  films=$(validate_sqlite "$archive") || die "snapshot failed pre-upload validation"
  archive_sha=$(sha256_file "$archive")
  if [ "$payload" != "$archive" ]; then
    command -v zstd >/dev/null 2>&1 || die "zstd not installed"
    zstd -q -19 "$archive" -o "$payload"
    [ "$(zstd -q -d -c "$payload" | sha256_stdin)" = "$archive_sha" ] || die "compressed snapshot does not match"
    rm -f "$archive"
  fi
  # Immutable generation manifest, uploaded next to the payload. Its rename
  # marks the stage as ready, so it comes last.
  python3 - "$stage/manifest.json.new" "$generation" "$payload_name" "$(sha256_file "$payload")" "$(wc -c < "$payload")" "$films" "$archive_sha" <<'PY'
import json, sys
doc = {
    "generation": sys.argv[2], "payload": sys.argv[3], "sha256": sys.argv[4],
    "size": int(sys.argv[5]), "films": int(sys.argv[6]),
    "archive_sha256": sys.argv[7], "published_at": sys.argv[2],
}
with open(sys.argv[1], "w") as fh:
    json.dump(doc, fh, indent=2, sort_keys=True)
    fh.write("\n")
PY
  mv "$stage/manifest.json.new" "$stage/manifest.json"
  keep_scratch
}

# Upload the payload, then the manifest that makes the generation restorable.
upload() {
  local stage="$1" generation payload_name sha films remote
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
  [ $# = 0 ] || die "usage: publish"
  [ -f "$BACKUP" ] || die "no backup at $BACKUP; run the watchdog backup first"
  local existing newest=
  for existing in "$STAGING"/snapshot-*; do
    [ -f "$existing/manifest.json" ] || continue
    newest=$existing
    if is_pending "$existing"; then upload "$existing"; fi
  done
  if [ -n "$newest" ] && [ "$(json_field "$newest/manifest.json" archive_sha256)" = "$(sha256_file "$BACKUP")" ]; then
    echo "current generation=$(json_field "$newest/manifest.json" generation)"
  else
    prepare
    upload "$stage"
  fi
  prune_staging
}

# Download generation $1 into directory $2 and validate it. Sets archive,
# archive_sha and films.
fetch_generation() {
  valid_generation "$1"
  transfer "$ROOT$1.manifest.json" "$2/manifest.json" "$2/receipt.json"
  local payload_name payload
  payload_name=$(json_field "$2/manifest.json" payload)
  archive="$2/letterboxd.sqlite"
  case "$payload_name" in
    letterboxd.sqlite|letterboxd.sqlite.zst) payload="$2/$payload_name" ;;
    *) die "unexpected payload name in manifest: $payload_name" ;;
  esac
  transfer "$ROOT$1.$payload_name" "$payload" "$2/receipt.json"
  if [ "$payload" != "$archive" ]; then
    command -v zstd >/dev/null 2>&1 || die "zstd not installed"
    zstd -q -d "$payload" -o "$archive" || die "decompression failed"
  fi
  archive_sha=$(sha256_file "$archive")
  [ "$archive_sha" = "$(json_field "$2/manifest.json" archive_sha256)" ] || die "archive hash mismatch"
  films=$(validate_sqlite "$archive") || die "downloaded snapshot failed validation"
  [ "$films" = "$(json_field "$2/manifest.json" films)" ] || die "film count mismatch"
}

# The destination is replaced by a rename, only once the download validates.
restore() {
  [ $# = 2 ] || die "usage: restore <generation> <local-path>"
  [ ! "$2" -ef "$DB" ] || die "refusing to replace the live archive"
  [ ! -d "$2" ] || die "destination is a directory: $2"
  # SQLite would replay a leftover WAL into the restored file.
  [ ! -s "$2-wal" ] || die "unfinished changes to another database at $2-wal"
  mkdir -p "$(dirname "$2")"
  discard_on_exit "$(mktemp -d "$(dirname "$2")/.drive-snapshot.XXXXXX")"
  fetch_generation "$1" "$scratch"
  mv -f "$archive" "$2"
  echo "restored generation=$1 to $2 (integrity ok, sha256=$archive_sha, films=$films)"
}

verify() {
  [ $# = 1 ] || die "usage: verify <generation>"
  mkdir -p "$STAGING"
  discard_on_exit "$(mktemp -d "$STAGING/.drive-snapshot.XXXXXX")"
  fetch_generation "$1" "$scratch"
  echo "verified generation=$1 (sha256=$archive_sha, films=$films)"
}

case "$ROOT" in
  drive://*/) ;;
  *) die "SNAPSHOT_ROOT must be a drive:// folder ending in /" ;;
esac
case "${1:-}" in
  publish|restore|verify) "$@" ;;
  *) echo "usage: $0 publish | restore <generation> <local-path> | verify <generation>" >&2; exit 2 ;;
esac
