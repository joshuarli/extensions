#!/bin/sh
# Mock gcsf: stores objects in $MOCK_STORE, emits --json receipts.
# Supports: gcsf --profile P cp <src> <dest> --json   and   gcsf --profile P stat <dest> --json
# cp with a remote src (drive://...) downloads; cp with a local src uploads.
# MOCK_TAMPER=1 corrupts the downloaded bytes (writes garbage over the file).
set -eu
store=${MOCK_STORE:?MOCK_STORE required}
mkdir -p "$store"
if [ "$1" = "--profile" ]; then shift 2; fi
case "${1:-}" in
  cp)
    shift
    src=$1; dest=$2; shift 2
    case "$src" in
      drive://*) key=${src#drive://}; local_path=$dest ;;
      *) key=${dest#drive://}; local_path=$src ;;
    esac
    if [ "$1" = "--json" ]; then :; fi
    case "$key" in
      */|*..*) echo '{"outcome":"rejected","error":"bad key"}'; exit 1 ;;
    esac
    if [ -f "$store/$key" ]; then
      cp "$store/$key" "$local_path"
      if [ "${MOCK_TAMPER:-0}" = "1" ]; then printf 'CORRUPT' > "$local_path"; fi
    else
      if [ ! -f "$local_path" ]; then echo '{"outcome":"not-found"}'; exit 1; fi
      mkdir -p "$(dirname "$store/$key")"
      cp "$local_path" "$store/$key"
    fi
    printf '{"outcome":"verified","result":{"id":"mock-%s","key":"%s"}}\n' "$key" "$key"
    ;;
  stat)
    shift
    key=${1#drive://}
    if [ ! -f "$store/$key" ]; then echo '{"outcome":"not-found"}'; exit 1; fi
    printf '{"outcome":"verified","result":{"id":"mock-%s","key":"%s"}}\n' "$key" "$key"
    ;;
  *)
    echo "mock gcsf: unknown command $1" >&2; exit 2 ;;
esac
