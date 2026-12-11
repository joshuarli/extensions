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
third argument applies publication-date bounds. Missing and stale indexes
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
Complete dated results carry `publicationCoverage` with scope
`known-publication-dates` and `undatedMatchingRevisionsExcluded`. This count
is the number of distinct undated raw revisions with a text match under the
other filters, before the result limit. Empty passages mean no known dated
match in the requested bounds. Unfiltered queries retain their usual shape
and can return the undated passages.

Existing packets and SQLite indexes open without migration. Adding a date
leaves the raw revision, derivative and passage locators intact. The public
passage result shape stays stable. Both the CLI and stdio MCP expose
`record-publication-date` with `{directory, revisionId, publicationDate, evidence}`.
Use the locator from a matching `query` or `read` result to supply
`evidence: {derivativeId, startByte, endByte}`. For CLI calls with nested
fields, pass the object using `--input-json`. The public `query` accepts the
optional `publication: {from?, through?}` object from the same schema.

Export rechecks the publication assertion. Timeline rows show the
source-asserted `publication` day, Onefile `capture` instant, separately
verified `retrieval` day and the claim's topic `event` day. The current
Onefile route renders retrieval as unknown. It checks the capture receipt
against the timestamp in the verified derivative.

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
with their raw revision provenance for verification and grouping. Validated
full-prose witnesses can group mirrors across different archive wrappers.
`verify` reports whether all cited derivatives have such witnesses, and each
exported citation shows its witness status. Group counts measure mechanical
copies. Editorial independence requires separate review. Damaged capture
or copy receipts return `content-copy-indeterminate` without group counts.

```sh
pnpm exec vitest run research-core/test --maxWorkers=1
```
