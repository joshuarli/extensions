# Research search (R5)

`src/search.ts` exposes two private, in-process entry points. Both take decoded
JSON values and return ordered candidates with a versioned query history value
for the packet owner. The search module does not open or persist a packet.

## Import host search results

Use the current host agent's authorized public web search. Pass its observed
URLs and titles to `importHostSearch({ query, importId, results })` as
`{ url, title, snippet? }` rows in their original order. Use an empty array for
a completed search with no results. Use a distinct `importId` for each host
batch. Preserve the host's provenance rather than manufacturing snippets,
citation ranges, or results for a failed search.

When the host has [Responses API web-search annotations](https://developers.openai.com/api/docs/guides/tools-web-search#output-and-citations),
pass `url_citation` rows directly with their original `url`, `title`,
`start_index`, and `end_index`. Import one annotated text block per batch so
the `importId` identifies the coordinate space of those offsets. The importer
preserves the offsets and does not resolve them against source text. It also
accepts plain URL/title rows when the host exposes links without offsets. A
batch holds at most 100 rows.

On Codex Cloud, a bounded public host search for the bzip2 1.0.8 manual returned
the [Sourceware manual](https://sourceware.org/bzip2/manual/manual.html). A
manual projection of that result into one URL/title row passed the in-process
import smoke check. This path uses host search and does not need a provider SDK
or API secret in the checkout. Automatic host wiring and the live bzip pilot
remain open.

## Inject a provider

`runSearch({ query, ...limits }, provider, clock?)` calls the provider with a
query, optional opaque cursor, and page size. The provider returns a page or
classifies the response as `rate-limited`, `transient`, `denied`, or
`unavailable`. Retryable replies may pass a nonnegative `retryAfterMs` that
the provider decoded from its transport. Providers own transport deadlines
and response parsing. Thrown provider errors become `provider-error` without
including the exception text.

| Per-query limit | Default | Maximum |
| --- | ---: | ---: |
| Calls, including retries | 40 | 40 |
| Pages | 10 | 20 |
| Rows requested per page | 20 | 25 |
| Retries per page | 2 | 4 |
| Total retry delay | 10,000 ms | 60,000 ms |

Retries keep the same cursor and wait at least 250 ms, doubling per retry, or
longer if the provider requested it. Reaching a bound keeps accepted pages and
returns the stop reason. An exhausted search with no rows returns
`no-results`. Invalid replies and cursor cycles also keep only previously
accepted pages. Neither cursors nor provider exceptions appear in the history.
The packet owner can enforce a shared campaign budget across queries.

## Candidate and history contract

Candidates group by the parsed HTTP(S) URL without the fragment, keeping first
discovery order. Every sighting retains the supplied URL, title, page and
rank, along with any snippet or citation fields. Different origins, schemes
and query sequences remain distinct. A duplicate across hosts may still be a
mirror of the same evidence, which later source review must establish.

Only absolute HTTP(S) URLs with an unambiguous ASCII DNS host and a default
port are accepted. IP literals, reserved local suffixes, userinfo, and common
token or signature URL parameters are rejected. Invalid links reject their
entire batch or page. This is a syntactic screen for leads. The acquisition
step must separately validate DNS and redirects. Only submit public text and
URLs to the importer.

Once validated, the query history records source identity, normalized query,
counts, retry delay, terminal outcome and ordered candidate URLs. The call
count covers requests issued by R5. A host import issues zero requests, so the
host owns accounting for searches it already ran. Persist the history through
the R4/R6 packet APIs when wiring the R1 operation. The scoped fixture gate is
runnable before that integration:

```sh
pnpm exec vitest run --config research-search/vitest.config.ts research-search/test/search.test.ts --maxWorkers=1
pnpm exec tsrs --project research-search/tsconfig.json --noEmit
pnpm exec oxlint --type-aware --threads=1 --tsconfig research-search/tsconfig.json research-search
```
