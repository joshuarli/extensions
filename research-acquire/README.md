# Offline acquisition evidence

## Onefile

Pass appended Onefile bytes and a trusted local Defuddle executor to
`extractOnefileEvidence`. The executor gets a copy and returns a plain-text
projection and referenced sidecars. The adapter checks each sidecar against the
captured entry bytes before passing it to the derivative. The returned archive
and capture metadata retain the requested and saved URLs, timestamp, and
unresolved resources. Treat the preserved archive as active evidence bytes.
Only the derivative is intended for inert Markdown consumption.

The adapter accepts archives up to 8 MiB and selects at most eight image
references. The derivative re-encodes validated PNG pixels and records missing
sidecars, unmatched bytes, unsupported raster formats, and invalid PNGs. Capture
failures remain separately recorded even when Defuddle removes the corresponding
elements. Defuddle deduplicates identical sidecars; the adapter uses the first
matching archive entry as its label. Inline ZIP Onefile remains supported by
ingestion alone. Live capture, registry wiring, and persistence have separate
qualification.

### Onefile replay

Use Node 24, a local Pandoc with `--sandbox` support, and a trusted Sharp
installation. The last two are qualification helpers supplied by the caller.
Build from a clean detached Defuddle checkout at
`9c2bfcd63c99773afa6aa25a595cabf4c854bd80` with the repository's
`nightly-2026-11-09` toolchain and configured Cargo mirror.

```sh
# Set DEFUDDLE_SRC and CARGO_TARGET_DIR to absolute scratch paths.
git -C "$DEFUDDLE_SRC" rev-parse HEAD
(cd "$DEFUDDLE_SRC" && cargo build --locked -p defuddle-cli --bin defuddle)
export R3_DEFUDDLE="$CARGO_TARGET_DIR/debug/defuddle"
export R3_ONEFILE_FIXTURE="$DEFUDDLE_SRC/crates/defuddle-cli/tests/fixtures/onefile-images.u.zip.html"
export R3_PANDOC="$(command -v pandoc)"
# Set R3_SHARP to the absolute path of the trusted installed Sharp module.
node --test research-acquire/test/*.test.ts
```

The exact fixture SHA-256 is
`720fbe11974ff2036a8de9f4f1c9d0adfd257a828b1093d45dbf699ea053bdd4`.
The test checks two references to one localized sidecar with SHA-256
`a4bcd7b80c65e14e3809783fc4c587ce66a995dcc142e25bf61c9337ef6f3443`
that is byte-identical to both captured entries. Strict decoding rejects that
fixture's PNG. A second archive produced by the owner Onefile builder verifies
pixel-equivalent PNG re-encoding, deferred GIF and missing remote media, and
preservation of the capture metadata and original archive.

The Codex Cloud Linux x86-64 run passed 16 tests with Rust
`1.102.0-nightly (5b7b37aef)`, Node 24.22.3, Pandoc 3.1.11.1, and Sharp
0.35.5. The observed scratch-built Defuddle SHA-256 was
`c504c0ce976641edf38d51ae4ebb0d74b2eaea357f1efb4193c1a31af6915948`.
A process and file trace showed two fixed-argument Defuddle invocations,
with writes limited to the private run directories and cleanup complete.
It showed zero IPv4/IPv6 socket calls. Pandoc attempted local Unix NSS socket
lookups that returned `ENOENT`. Without the four `R3_*` inputs, the suite
skips the real process test and runs the in-process controls.

## PDF

`extractPdfEvidence` accepts local bytes. For bounded inputs it returns an owned
copy, its SHA-256, the pinned extractor identity, and an extraction outcome.
Inputs larger than 8 MiB stay with the caller. Text is limited to 64 pages and
64 KiB of UTF-8, including page separators. Locator page numbers are one-based.
Byte ranges are half-open offsets in the combined UTF-8 text, excluding
separators. Use the page number to locate the original PDF page.

The worker reads through pypdf's strict reader. It distinguishes a missing
final EOF marker, unsupported header or encryption, budget limits, and parser
failure. Parser warnings fail the extraction. An `image-only` outcome means
there is no extractable text and a direct raster paint was detected on every
page. Other textless results are `no-text`. Raster pixels and embedded actions
are left untouched. PDF bytes and extracted text remain source data.

### PDF replay

Run `node --test research-acquire/test/pdf-evidence.test.ts` on the managed
Linux x86-64 Cloud runtime. The extractor is bundled CPython 3.12.14 with
pypdf 6.21.4. Its installed source pin is
`b94ab71fd0e7d30d63b7c9a995cc06af016ef5e4736ad6f753b4112813c50ec1`.
The worker hashes sorted pypdf `.py` paths and contents before import and
starts with a private empty bytecode path. There is no package install.

The committed fixtures are synthetic. `pdf-text.pdf` includes a Unicode
character across the locator checks and a synthetic document JavaScript
action. Its SHA-256 is
`68fc7de3e781103eca630ef98a592d2fe2bfc476b53dde622b887c4c2319a997`.
`pdf-image-only.pdf` contains a synthetic raster and hashes to
`11eb7b00cd29741e46ebfc13227d65b4a1b6c0e2050e3a02da5d0fb29dfd4eb8`.

The path uses fixed command arguments and pipes. Setpriv installs a kernel
seccomp filter before Python starts. The worker has a five-second wall
deadline, CPU and address-space limits, and a Python audit policy for its
filesystem access. A trace on this worker confirmed the filter was installed,
zero worker socket calls, and a single scratch filter write per worker. Node
used local Unix socket pairs for child stdio. A bad source hash was rejected
before import, and an encrypted synthetic PDF returned `unsupported`.
Bubblewrap cannot set up its UID map here and Landlock returns `ENOSYS`.
Admission of hostile downloads needs an independent filesystem sandbox.
