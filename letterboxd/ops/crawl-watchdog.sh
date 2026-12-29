#!/bin/sh
set -eu
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
exec "$here/../../xsh/run" "$here/crawl-watchdog.xsh" "$@"
