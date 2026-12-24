# Offline Onefile evidence

Pass appended Onefile bytes and a trusted local Defuddle executor to
`extractOnefileEvidence`. The executor gets a copy and returns a plain-text
projection and referenced sidecars. The adapter checks each sidecar against the
captured entry bytes before passing it to the derivative. The returned archive
and capture metadata retain the requested and saved URLs, timestamp, and
unresolved resources. The evidence adapter accepts HTTP(S) provenance without
userinfo or recognized credential parameters. It preserves ordinary query
fields and drops fragments. Raw ingestion and the original archive retain the
original metadata. Treat the preserved archive as active evidence bytes.
Only the derivative is intended for inert Markdown consumption.

Offline ingestion caps the original input and aggregate declared ZIP data at
8 MiB each, the directory at 1,024 entries, metadata at 512 KiB, and archive
media at 512 entries. The directory and metadata pass runs before any
resource copies. Non-media entries are still checked for integrity.
The adapter selects at most eight image references. The derivative
re-encodes validated PNG pixels and records missing
sidecars, unmatched bytes, unsupported raster formats, and invalid PNGs. Capture
failures remain separately recorded even when Defuddle removes the corresponding
elements. Defuddle deduplicates identical sidecars; the adapter uses the first
matching archive entry as its label. Inline ZIP Onefile remains supported by
ingestion alone. PDF, live capture, registry wiring, and persistence have
separate qualification. With no unresolved-resource record, ingestion and the
derivative report an unknown count. A recorded empty list means zero recorded
failures. Malformed records fail ingestion.

## Replay

With the repository's frozen Node/pnpm setup, the scoped static checks are:

```sh
pnpm exec tsrs --noEmit -p research-acquire/tsconfig.json
pnpm exec oxlint --type-aware --threads=1 --tsconfig research-acquire/tsconfig.json research-acquire
```

Use the repository's pinned Node build and frozen pnpm. Supply a trusted
Sharp installation for the raster replay test.
Build from a clean detached Defuddle checkout at
`9c2bfcd63c99773afa6aa25a595cabf4c854bd80` with the repository's
`nightly-2026-11-09` toolchain and configured Cargo mirror.

```sh
# Set DEFUDDLE_SRC and CARGO_TARGET_DIR to absolute scratch paths.
git -C "$DEFUDDLE_SRC" rev-parse HEAD
(cd "$DEFUDDLE_SRC" && cargo build --locked -p defuddle-cli --bin defuddle)
export R3_DEFUDDLE="$CARGO_TARGET_DIR/debug/defuddle"
export R3_ONEFILE_FIXTURE="$DEFUDDLE_SRC/crates/defuddle-cli/tests/fixtures/onefile-images.u.zip.html"
# Set R3_DEFUDDLE_SHA256 to the independently approved executable digest.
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

Without the replay configuration, the suite skips the real process test
and runs the in-process controls. A rebuilt or repackaged binary needs its
own independently approved digest.

## Tool approval and isolation

For offline ingestion, set `RESEARCH_DEFUDDLE` to the absolute executable path
and `RESEARCH_DEFUDDLE_SHA256` to the digest from a trusted approval record.
The Linux runner verifies the ELF image and launches it through the checked
file descriptor. Pathname replacement cannot redirect a verified invocation.
Keep executable storage, the loader, and shared libraries trusted and
protected from writes during use.

LinkeDOM parses only the JSON fragment emitted by Defuddle. The projection
excludes active subtrees, records references to local image sidecars in
document order, and emits plain text with paragraph and line breaks.
The derivative records `defuddle-linkedom-v1` as its extractor and the
approved Defuddle SHA-256 as its extractor version. Increment the renderer
revision in the extractor name when the projection changes. Existing packets
retain their stored derivative bytes and byte-range locators.

Child-process isolation requires a separate boundary
that denies ambient filesystem, network, and unrelated IPC access while
allowing only the verified runtime, supplied input, and private scratch.
Qualification covers trusted local fixtures. Arbitrary or public intake
requires the separate child-isolation gate.
