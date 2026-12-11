# Source revisions and extracted text

`archiveSourceRevision` preserves the original archive bytes. Acquisition
passes the plain UTF-8 output of its extractor to `archiveSourceDerivative`
with the extractor name and version, raw revision and digest, and text
digest. A changed extraction gets its own immutable derivative. This
storage boundary verifies bytes and records the supplied extractor identity.
Acquisition owns the identity of the executable that actually ran.

`rebuildSourceIndex` builds the disposable `index.sqlite` from published
derivatives. Each nonblank line yields one passage, with long lines broken
at UTF-8 boundaries. `querySourceIndex` searches a literal FTS5 phrase with
optional source, revision, derivative and extractor filters. Dates are
currently absent from the canonical records. Missing and stale indexes
return explicit states. Rebuild replaces the index atomically and never
alters source records.

## Evidence locators

`sourceId`, `revisionId` and `rawSha256` identify the original source.
`derivativeId`, `sha256` and `[startByte, endByte)` identify the quoted text.
Evidence readers use `readSourceDerivativePassage` and compare the returned
identity and exact `passage` with the citation. FTS5 positions alone cannot
verify a citation.

The [pinned R6 verifier](https://github.com/joshuarli/extensions/blob/ff6ab056ffe2ba328e52f118192d70e16ae51505/research-core/src/evidence/verify.ts)
can verify one extraction of a raw revision with the derivative bytes and
`sha256`. Its current map uses `revisionId` alone. To verify multiple
extractions of one raw revision in the same call, the evidence adapter
needs to key them by both `revisionId` and `derivativeId`. Keep raw
provenance available for grouping copies.

```sh
pnpm exec vitest run research-core/test --maxWorkers=1
```
