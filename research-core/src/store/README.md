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
optional source, revision, derivative and extractor filters. An optional
store-only third argument applies publication-date bounds. Missing and stale indexes
return explicit states. Rebuild replaces the index atomically and never
alters source records.

Before a query reports completion, it checks FTS5 postings and matches every
indexed row against the passages generated from the verified raw and text
blobs. These checks and the search use one read-only SQLite transaction.
The query checks the derivative inventory again after verification. A cache
with missing rows, altered filters, or inconsistent postings must be rebuilt,
even when the selected phrase produces no hits. Query cost grows with the
verified corpus, including for a no-match result.

## Publication dates

`recordSourcePublicationDate(root, { revisionId, publicationDate, evidence })`
publishes one immutable version-2 source assertion at
`sources/publication-dates/<revisionId>.json`. Select the full line from a
verified derivative of that raw revision, excluding its line terminator.
The line must contain only an ISO day labeled `Published`, `Published on`,
or `Publication date`, or a standalone quoted `"datePublished"` field.
Trailing qualifiers and repeated publication fields in that derivative
prevent recording a day. The host must leave the date unknown if the
surrounding context disputes the assertion and the conflict is unresolved.
The store verifies the cited bytes and records semantic truth as unreviewed.
Capture times, retrieval times, lead snippets, topic events and dates without
day precision supply no publication date. Version-1 review receipts require
requalification.

`readSourcePublicationDate(root, revisionId)` verifies the record and its
evidence, and returns `null` when there is no record. The optional third
argument to `querySourceIndex` is `{ from?, through? }`, with at least one
inclusive ISO day bound. Dated queries exclude undated revisions, combine
with the source filter, and apply their bound before the result limit. They
verify the cited date bytes while verifying canonical passage coverage.
If a concurrent date publication changes the matching set, retry the query.

Existing packets and SQLite indexes open without migration. Adding a date
leaves the raw revision, derivative and passage locators intact. The public
base query schema and passage result shape stay stable. To expose dates in
the registry, add an optional field using `publicationDateFilterSchema` and
forward it as the third argument.

For R6, fill `RevisionDates.publicationDate` from
`(await readSourcePublicationDate(packet, revisionId))?.publicationDate ?? null`.
Fill `retrievalDate` only from a separately declared, verified retrieval
observation tied to the cited revision and acquisition. The current Onefile
receipt supplies `capturedAtMs` for capture. Keep that as capture evidence,
and keep `claim.eventDate` as the topic event. This store adds no retrieval
receipt or capture field to the public timeline. A Fenpack fixture with a
documented capture day and no retrieval observation should still render
retrieval as unknown.

## Verification cost

On Linux x86-64 Cloud, seven warm measurements per operation used 96 KiB
raw fixtures and about 32 KiB of extracted text in 128 passages per source.
The medians below are in milliseconds for unfiltered queries before the date
filter. Setup is excluded.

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

Evidence assembly uses the derivative identity and quoted bytes together
with their raw revision provenance for verification and grouping.

```sh
pnpm exec vitest run research-core/test --maxWorkers=1
```
