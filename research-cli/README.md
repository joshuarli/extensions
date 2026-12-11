# Research packets

`dl research` and the research MCP server operate on the same local packet directories. Each resolves relative paths from its own working directory. Use an absolute packet path when switching between hosts with different working directories.

```sh
pnpm dl research init --directory ./packet --question "How did bzip2's file format evolve?"
pnpm dl research status --directory ./packet
pnpm dl research schema
```

`init` requires an existing parent and creates a new packet. `status` reopens it read-only. Each command accepts field options or an object passed through `--input-json`. Help and schema discovery work offline. For machine consumers, invoke `node cli/src/cli.ts research …` directly to omit the package-manager banner.

The operation schemas count directory and question lengths in Unicode code points. The host filesystem still applies its own limits to the resolved path and its components. A path rejected by the filesystem is an execution error. The CLI also applies a byte limit to the raw `--input-json` argument.

An operation writes one JSON line to stdout, including on failure. Success contains `ok: true` and `result`. Failure contains `ok: false` and `error` with `kind`, `code`, and `message`. Diagnostics go to stderr.

| Exit | Meaning | Next action |
| --- | --- | --- |
| 0 | Success | Use the returned result. |
| 2 | Usage error | Check command help or `schema`, correct the input, then retry. |
| 1 | Execution error | Use `error.code` and `error.message` to resolve the error before retrying. |

Launch MCP with `node /absolute/path/to/extensions/research-mcp/src/stdio.ts` directly from the MCP host. Configure its working directory or pass absolute packet paths. It exposes `init` and `status` and returns the same object in `structuredContent`. An unknown tool returns a JSON-RPC error with the normalized outcome in error data. Both entry points need the pinned repository dependencies installed. Packet operations require no browser, credentials, or network.

## Offline evidence workflow

Use the qualified Linux Defuddle and Pandoc executables in the
[Onefile evidence replay](../research-acquire/README.md). Configure their
absolute paths (`RESEARCH_DEFUDDLE`, `RESEARCH_PANDOC`) and corresponding
operator-approved lowercase SHA-256 digests (`RESEARCH_DEFUDDLE_SHA256`,
`RESEARCH_PANDOC_SHA256`) in the CLI and MCP server environment.
An absent or mismatched pin makes Onefile ingestion unavailable.
The environment is the authority for these pins. Use this workflow with
trusted local archives.

| Operation | What it does |
| --- | --- |
| `import-search`, `read-search` | Save or reopen an ordered host-result batch by `importId`. A host batch records zero provider calls. |
| `ingest-onefile` | Preserve original local appended Onefile bytes and record a separate inert UTF-8 derivative. |
| `reindex`, `query` | Rebuild the disposable index and query it. With publication bounds, empty passages mean no known dated match. See `publicationCoverage.undatedMatchingRevisionsExcluded` for matching undated revisions excluded. Rebuild for `index-missing` or `index-stale`. |
| `read` | Resolve a derivative ID and UTF-8 byte range to the exact canonical passage. |
| `claim`, `verify` | Save or recheck a claim with exact supporting and opposing passage references. |
| `export` | Return text for one verified claim ID, or explicitly refresh both packet views from all verified claims. |
| `search`, `fetch` | Return a typed capability error on this deployment. Live provider execution, browser capture and public PDF extraction require separate qualification. |

```sh
node cli/src/cli.ts research import-search --input-json '{"directory":"packet","importId":"seed","query":"bzip history","results":[{"url":"https://example.com/bzip","title":"An archival lead"}]}'
node cli/src/cli.ts research ingest-onefile --directory packet --archive source.u.zip.html
node cli/src/cli.ts research reindex --directory packet
node cli/src/cli.ts research query --directory packet --text bzip
node cli/src/cli.ts research claim --help
```

Build a claim's JSON `references` from query or read results. Copy
`sourceId`, `revisionId`, `derivativeId`, `rawSha256`, `sha256`,
`startByte`, `endByte` and `passage`, and add `relation` as
`supports` or `opposes`. The raw SHA identifies the original archive,
and the byte range and second SHA refer to the derivative. Use `eventDate:
null` when the date is unknown. Both supported and opposed claims still
require semantic review. A copy group is a conservative grouping heuristic.

The same input can be replayed safely under its existing import or claim ID.
Use a new ID to record a changed batch or claim. The packet retains immutable
records under `sources/host-imports`, `sources/captures`, and
`sources/claims`. The initial `claims.jsonl` remains reserved.

`dl research export --directory packet --id history` returns the selected
claim's report and timeline without writing files. To regenerate packet-wide
views, use `dl research export --directory packet --write-views` or pass
`{"directory":"packet","writeViews":true}` to MCP. With writes enabled, the
operation verifies all published claims and renders both outputs before
replacing either file. An optional claim ID must exist and does not filter a
view refresh. The returned report and timeline are the bytes written to
`report.md` and `timeline.md`. A refresh exclusively holds the packet's
`.packet-views.lock` from the first claim read through both replacements.
Concurrent CLI or MCP refreshes receive `views-busy`. Return-only exports do
not require the guard.

Both destinations must be missing, original packet templates, or previously
generated verified views. A symlink or unrelated content is refused. If
evidence fails verification, export leaves the existing views and canonical
records intact. File replacements are atomic individually. An interruption
between replacements can leave views from different refreshes. If the second
replacement fails, export reports `views-partial`. Regenerate both views
from the canonical packet after resolving the destination issue. If a writer
was interrupted and left its guard, first confirm no refresh is active.
Then remove the abandoned `.packet-views.lock` and run the refresh again.
The guard coordinates research export writers. Keep manual moves and edits
outside an active refresh.

Capture completeness remains unknown. An unrecorded unresolved-resource
count is `null`; a recorded empty list is zero. This registry path preserves
media in the original archive and records deferred media. The canonical
derivative is text-only. URL provenance passes through
`research-search/src/url.ts` before it is recorded or rendered, with
credential-shaped URL parameters rejected. That boundary does not authorize
any network request.

Replay through the real CLI and official stdio server with:

```sh
# Also set R6_ONEFILE_FIXTURE to the pinned fixture documented by research-acquire.
pnpm exec vitest run research-cli/test/offline-journey.test.ts --maxWorkers=1
```
