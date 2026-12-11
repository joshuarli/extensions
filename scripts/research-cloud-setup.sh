#!/bin/sh
set -eu
umask 077
export LC_ALL=C

fail() { printf 'research-cloud: %s\n' "$*" >&2; exit 1; }

if [ "$#" -ne 1 ] || [ "$1" != --check ]; then
    printf 'usage: sh scripts/research-cloud-setup.sh --check\n' >&2
    exit 2
fi

scripts=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
. "$scripts/research-cloud-browser.lock"
[ "$(uname -sm)" = "Linux $linux_arch" ] || fail "owned browser $release requires Linux $linux_arch"
[ "$(id -u)" != 0 ] || fail 'the browser check requires a non-root worker'
for tool in curl sha256sum flock tar xz node readelf unshare; do
    command -v "$tool" >/dev/null || fail "missing $tool"
done

repo=${scripts%/*}
cache=$repo/.work/tools/research-cloud
for path in "$repo/.work" "$repo/.work/tools" "$cache"; do
    [ ! -L "$path" ] || fail "cache directory is a symlink: $path"
    mkdir -p -- "$path"
done
slot=$cache/$release-$archive_sha256
[ ! -L "$cache/setup.lock" ] || fail 'cache lock is a symlink'
exec 9>"$cache/setup.lock"
flock -w 240 9 || fail 'timed out waiting for the browser cache lock'

verify_sha() {
    [ ! -L "$1" ] && [ -f "$1" ] && printf '%s  %s\n' "$2" "$1" | sha256sum --check --status ||
        fail "SHA-256 mismatch or missing regular file: $1 (expected $2)"
}

verify_package() {
    browser=$1/${archive%.tar.xz}
    verify_sha "$1/$archive" "$archive_sha256"
    verify_sha "$1/$archive.acceptance.json" "$acceptance_sha256"
    [ -d "$browser" ] && [ ! -L "$browser" ] || fail "invalid browser directory: $browser"
    verify_sha "$browser/package-manifest.json" "$manifest_sha256"
    node --input-type=module - "$browser" "$1/$archive.acceptance.json" "$archive" "$archive_sha256" "$release_arch" "$version" "$cdp_product" <<'JS'
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const [root, sidecar, archive, digest, arch, version, product] = process.argv.slice(2);
const accepted = JSON.parse(await readFile(sidecar, 'utf8'));
const host = accepted.host_headless;
if (accepted.schema !== 1 || accepted.status !== 'complete' || accepted.product !== 'helium' ||
    accepted.architecture !== arch || accepted.archive !== archive || accepted.archive_sha256 !== digest ||
    accepted.archive_root !== archive.slice(0, -7) || !host || host.executable_version !== version ||
    host.devtools_browser !== product || host.checks['host-headless-page'] !== true ||
    host.checks['host-headless-sandbox-renderer'] !== true || host.checks['host-headless-clean-exit'] !== true ||
    host.checks['host-headless-load'] !== true || host.load.crashes !== 0 || host.load.sigsys_exits !== 0) {
    throw new Error('pinned acceptance sidecar does not qualify this archive');
}

const manifest = JSON.parse(await readFile(join(root, 'package-manifest.json'), 'utf8'));
if (manifest.schema !== 1 || manifest.status !== 'complete' || manifest.product !== 'helium' ||
    manifest.architecture !== arch || manifest.launcher !== 'helium-wrapper' || manifest.executable !== 'helium') {
    throw new Error('pinned package manifest has the wrong runtime identity');
}
const files = new Map(manifest.files.map(file => [file.path, file]));
for (const path of await readdir(root, { recursive: true })) {
    const full = join(root, path);
    const info = await lstat(full);
    if (info.isDirectory()) continue;
    if (path === 'package-manifest.json') continue;
    const file = files.get(path);
    if (!file || !info.isFile() || info.size !== file.size || (info.mode & 0o7777) !== (Number(file.mode) & 0o700)) {
        throw new Error(`browser cache file identity mismatch: ${path}`);
    }
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(full)) hash.update(chunk);
    if (hash.digest('hex') !== file.sha256) throw new Error(`browser cache SHA-256 mismatch: ${path}`);
    files.delete(path);
}
if (files.size) throw new Error(`browser cache file missing: ${files.keys().next().value}`);
JS
}

if [ -e "$slot" ] || [ -L "$slot" ]; then
    [ -d "$slot" ] && [ ! -L "$slot" ] || fail "invalid cache directory: $slot"
    verify_package "$slot" || fail 'cached browser verification failed'
    printf 'research-cloud: warm cache verified (%s)\n' "$release" >&2
else
    pending=$(mktemp -d "$cache/.download.XXXXXXXX")
    trap 'rm -rf -- "$pending"' EXIT
    trap 'exit 1' HUP INT TERM
    download() {
        curl -q --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
            --connect-timeout 15 --max-time 180 --max-filesize "$3" --output "$2" "$1" || fail "download failed: $1"
    }
    download "$acceptance_url" "$pending/$archive.acceptance.json" 65536
    verify_sha "$pending/$archive.acceptance.json" "$acceptance_sha256"
    download "$archive_url" "$pending/$archive" 250000000
    verify_sha "$pending/$archive" "$archive_sha256"
    tar --no-same-owner --no-same-permissions -xf "$pending/$archive" -C "$pending"
    verify_package "$pending" || fail 'downloaded browser verification failed'
    mv -T -- "$pending" "$slot"
    printf 'research-cloud: cold cache installed and verified (%s)\n' "$release" >&2
fi
browser=$slot/${archive%.tar.xz}
[ "$(readelf -h "$browser/helium" | sed -n 's/^ *Machine: *//p')" = 'Advanced Micro Devices X86-64' ] ||
    fail "unexpected ELF architecture: $browser/helium"
interpreter=$(readelf -l "$browser/helium" | sed -n 's/.*Requesting program interpreter: \(.*\)]/\1/p')
[ "$interpreter" = "$loader" ] || fail "expected ELF interpreter $loader, found $interpreter"
printf 'research-cloud: verified launcher %s and ELF %s (%s, %s)\n' \
    "$browser/helium-wrapper" "$browser/helium" "$linux_arch" "$interpreter" >&2
[ -f "$loader" ] && [ -x "$loader" ] ||
    fail "verified $release requires host musl loader $loader, which is missing or not executable; retry on a Linux $linux_arch worker providing that loader: sh scripts/research-cloud-setup.sh --check"
unshare --user --pid --net --fork -- true ||
    fail 'Chromium needs non-root user, PID, and network namespaces; retry on a worker that permits them: sh scripts/research-cloud-setup.sh --check'
exec 9>&-
exec node "$scripts/research-cloud-loopback.mjs" "$browser" "$cache" "$version" "$cdp_product"
