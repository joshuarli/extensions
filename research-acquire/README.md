# Offline Onefile evidence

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
ingestion alone. PDF, live capture, registry wiring, and persistence have
separate qualification.

## Replay

With the repository's frozen Node/pnpm setup, the scoped static checks are:

```sh
pnpm exec tsrs --noEmit -p research-acquire/tsconfig.json
pnpm exec oxlint --type-aware --threads=1 --tsconfig research-acquire/tsconfig.json research-acquire
```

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

## Offline PDF

`extractPdfEvidence` returns an owned copy and SHA-256 of bounded input,
extractor identity, and an extraction outcome. Inputs over 8 MiB stay with
the caller. The adapter limits the derivative to 64 pages and 64 KiB of
UTF-8, including separators. Locators use one-based page numbers and
half-open ranges in the derivative's UTF-8 bytes. A missing final EOF
marker, timeout, budget rejection, unsupported input, and extraction
failure have distinct outcomes. `image-only` requires a raster signal on
every page and no extracted text. Other textless documents are `no-text`.

The TypeScript adapter starts no process by itself. Without an injected
extractor it preserves the original and returns
`unsupported / isolated-extractor-unavailable`. A caller accepting
untrusted bytes needs a pinned text-only worker inside a default-deny
filesystem boundary with pinned read-only runtime files and private
scratch, network and external IPC denied, CPU and memory limits, bounded
output, and a deadline that stops the worker and its descendants and
reaps the process. The worker needs
no browser, OCR, or PDF action execution.

### Poppler fixture qualification

Run `R3_PDF_POPPLER=1 node --test research-acquire/test/pdf*.test.ts` on
the matching Linux x86-64 Cloud worker. It uses the installed Debian
`poppler-utils` and `libpoppler147` version `25.03.0-5+deb13u4`.
Debian identifies the core license as GPL-2 or GPL-3. The probe invokes
the installed executables and distributes no Poppler files.
See [Debian's copyright notice](https://metadata.ftp-master.debian.org/changelogs/main/p/poppler/poppler_25.03.0-5%2Bdeb13u4_copyright).

The installed files matched members of the Debian archives after
verifying their published SHA-256 checksums.
[Utils archive](https://packages.debian.org/trixie/amd64/poppler-utils/download),
[library archive](https://packages.debian.org/trixie/amd64/libpoppler147/download).

| File | SHA-256 |
| --- | --- |
| `pdftotext` | `7fe3559cac3ba61dd93650a1ba90499b9fc488184ef8d0f2f1305ddf52c0378b` |
| `pdfimages` | `213eba4a36ef021f49a0abc94292a7566baba8dfafef5017467166d9f06074f5` |
| `libpoppler.so.147` | `8f199d8f320d485c8a0051676b8a0d6c6019900e5643b685afd7e304250ef340` |
| `pdf-text.pdf` | `68fc7de3e781103eca630ef98a592d2fe2bfc476b53dde622b887c4c2319a997` |
| `pdf-image-only.pdf` | `11eb7b00cd29741e46ebfc13227d65b4a1b6c0e2050e3a02da5d0fb29dfd4eb8` |

The test-only probe verifies these pins and admits only those two
synthetic fixture digests. It runs Poppler through fixed argv and pipes
with a five-second wall deadline, 384 MiB address space, a three-second
CPU soft limit, and zero file/core size allowance. A process/file trace
observed two `pdftotext` invocations, one `pdfimages -list` invocation,
the pinned library, zero IP connections, and zero file write opens.
The probe returned exact originals and either text with UTF-8 locators
or an explicit image-only outcome.

Hostile downloads remain blocked. Bubblewrap fails to write its UID map
on this worker and Landlock returns `ENOSYS`, so the fixture trace does
not qualify filesystem confinement. The Cambridge report remains outside
this qualification.

On Codex Cloud, a disposable adapter linked against installed Poppler GLib
`25.03.0-5+deb13u4` using matching headers unpacked in scratch from official
packages verified against Debian's signed trixie index. The inert pre-read
isolation check passed. The approved `pdf-text.pdf` fixture produced no
derivative because Poppler attempted filesystem access and needed additional
memory allocation after startup. Both child processes were reaped. The sealed
adapter was not run on the image-only fixture. TypeScript injection remains
fail-closed. Retry public PDF intake only with an independently reviewed,
approved extractor that enforces isolation before reading document bytes,
with resource bounds and filesystem and network confinement.
