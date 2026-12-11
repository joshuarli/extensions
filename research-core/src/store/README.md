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

Before a query reports completion, it checks FTS5 postings and matches every
indexed row against the passages generated from the verified raw and text
blobs. These checks and the search use one read-only SQLite transaction.
The query checks the derivative inventory again after verification. A cache
with missing rows, altered filters, or inconsistent postings must be rebuilt,
even when the selected phrase produces no hits. Query cost grows with the
verified corpus, including for a no-match result.

On Linux x86-64 Cloud, seven warm measurements per operation used 96 KiB
raw fixtures and about 32 KiB of extracted text in 128 passages per source.
The medians below are in milliseconds. Setup is excluded.

| Node | Passages | Previous hit | Native FTS5 check | Verified hit | Verified no-match | Rebuild |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 24.22.3 | 2,560 | 18.4 | 6.7 | 90.5 | 87.1 | 78.8 |
| 24.22.3 | 7,680 | 29.3 | 20.2 | 320.8 | 249.4 | 232.1 |
| 22.24.0 | 2,560 | 19.4 | 6.9 | 114.2 | 126.5 | 89.7 |
| 22.24.0 | 7,680 | 37.3 | 20.2 | 256.0 | 308.8 | 275.8 |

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
