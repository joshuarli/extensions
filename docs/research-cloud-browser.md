# Research Cloud browser qualification

The pinned Helium r6 archive and acceptance sidecar passed byte verification. On this Linux x86-64 Cloud worker, running as UID and GID 1000, the normal check stops before browser startup because `/lib/ld-musl-x86_64.so.1` is absent.

The unmapped user, PID, and network namespace probe exited zero. A private mount namespace that preserves the worker's identity requires UID and GID mapping. The mapped probes both exited 1 with `/proc` mounted read-only:

```text
unshare: cannot open /proc/self/uid_map: Read-only file system
bwrap: setting up uid map: Read-only file system
```

The owner-published [Alpine musl APK](https://github.com/laputa-systems/chromium-build/releases/download/alpine-apks-v3.24/x86_64-musl-1.2.6-r3.apk) `x86_64-musl-1.2.6-r3.apk` was verified in checkout scratch at SHA-256 `e142255d0fa397f14318996bc10378093dcc069dc3dd1b6818c8f28a789c21da`. Its x86-64 ELF loader hashes to `095b047c631447e4fa50401fa7ffce01f678587040d65ba18c574981dc630de5`. The APK also contains `libc.musl-x86_64.so.1` as an alias for the loader. That alias is the only direct ELF dependency listed as a host requirement in the browser package manifest.

Live CDP, renderer sandbox, and shutdown qualification wait for a non-root Cloud worker with the loader and alias at their canonical `/lib` paths and normal Chromium sandbox support. Retry with `sh scripts/research-cloud-setup.sh --check`.
