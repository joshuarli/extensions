# Synthetic Fenpack offline acceptance

The [synthetic Fenpack corpus](fixtures/README.md) is the exact fixture from
`ba8761ba55f9eeeec0bffcc96b3d395b8192eebb`; it is fictional and offline.
Its smoke test checks corpus hashes, byte ranges and oracle consistency only:

```sh
node --test research-eval/fixtures/smoke.test.mjs
```

Use Node 24, the repository's frozen pnpm install, and the qualified local
Defuddle and Pandoc executables from the
[Onefile evidence replay](../research-acquire/README.md):

```sh
export RESEARCH_DEFUDDLE=/absolute/path/to/defuddle
export RESEARCH_PANDOC=/absolute/path/to/pandoc
export RESEARCH_DEFUDDLE_SHA256="YOUR_APPROVED_DEFUDDLE_SHA256"
export RESEARCH_PANDOC_SHA256="YOUR_APPROVED_PANDOC_SHA256"
# For the required identity control, also set the alternate pair below.
node research-eval/journey.mjs
```

The driver starts the shipped `dl` entry point and the MCP SDK stdio server
as separate processes in disposable directories under `.work/`. The Onefile
builder wraps the unchanged fixture prose in local appended archives. The
author and mirror use separate synthetic hostnames. Both routes resolve exact
canonical bytes for the planted quotes. The driver checks the rendered claims,
then moves the packet after removing the initial acquisition inputs. Fresh
processes reopen it, import only the expansion lead, and check that old
citations and exports survive index rebuild. An initial identical-ingest replay
is a separate control before the move.

Exit 0 qualifies this synthetic journey, exit 2 lists unmet acceptance
criteria, and exit 1 records an execution failure, missing tool configuration,
or failed assertion. The driver uses the R6 public date and mirror stack at
`83516ba428302bf187fe526f133cd4ec858df5dc`. It discovers each full labeled
publication line through the public query and read operations, records the
source-asserted day through both routes, and checks inclusive publication
bounds. The timeline keeps the publication day, the capture instant, and the
claim event separate. Retrieval stays unknown because the fixture supplies
no separate retrieval observation.

The author and mirror have identical source prose and distinct original
archives and URLs. Required evidence includes a verified full-prose copy
witness and one supporting group for both sources. Opposition resolves to the
chronicle's URL and exact quoted range. The driver checks that guarded view
refresh writes both packet files, that the original files survive relocation,
and that a busy writer or damaged publication record leaves existing views
intact. The JSON result records actual citation URLs, byte locators,
publication receipts, and view hashes.

The replay qualified on the exact R6 stack in two Cloud runs with
byte-identical verdicts. The fixture covers five sources, three stored
claims, eight rendered citations, and four source-asserted publication
days. A separate same-revision control covers two derivative identities.
The traced run recorded four initial Defuddle invocations plus one dedup
replay, one expansion invocation after the packet move, and two producer
invocations before the separate identity move. It recorded sixteen Pandoc
invocations and zero IPv4/IPv6 syscalls. These counts cover the fixed fixture
and its controls. Live bzip and larger corpora have separate qualification.

## Offline acceptance rubric

A missing command, missing tool, stale index, zero comparisons, matching
errors, unavailable dependency, or unexecuted control prevents qualification.
For index checks use the integrated R4 verification and a known-positive
query before interpreting empty results.

1. **Initial journey.** With isolated scratch storage and no network, execute
   the integrated operations using the first four named fixtures. Assert
   actual calls and returned identities, not only expected JSON. `release-date`
   retains author support and chronicle opposition; author and identical mirror
   count as one origin, not two. `undated` has a known capture timestamp and
   unknown publication and retrieval dates. Resolve every citation against its exact
   source, raw revision, derivative, digest, half-open byte range and text;
   independently review whether each passage actually supports or opposes the
   claim. Verify the safe output does not execute or embed archived content.
2. **Resume and derivatives.** Checkpoint, reopen in a fresh process, then
   add the independent decoder note for checksum support. Record acquisition
   calls: unchanged initial sources must not be downloaded again. Original
   citation identities and bytes remain identical. Preserve each
   `(revisionId, derivativeId, startByte, endByte)` locator across resume and
   reject a swapped derivative, stale digest or modified passage. The same
   raw revision control below checks two verified derivative identities
   across a separate packet move.
3. **Index and failures.** Rebuild from canonical records and repeat nonempty
   known-positive queries with unchanged locators and results. A deliberately
   stale or falsified index and a forced false-empty result must fail or report
   an explicit blocked/stale state, never pass as a legitimate empty result.
   Also exercise missing command, unknown source, tampered bytes, missing
   derivative and unlinked claim; each must fail closed or remain explicitly
   unverified. An ordinary positive control must pass through the same path.
4. **Review and handoff.** Check safe report and timeline preserve support and
   opposition, original-versus-mirror identity, separation of publication,
   capture, retrieval, and claim-event dates, and
   unresolved semantics. Repeat identical inputs for byte-identical output.
   A blind reviewer checks claims against passages without the bzip scout's
   conclusions. Report capability gaps and actual counts, not a successful
   live pilot.

## Same raw revision control

The acceptance journey runs this identity control using its own disposable
packet. To run the control alone:

```sh
node research-eval/journey.mjs --same-revision
```

The control first uses the primary `RESEARCH_DEFUDDLE` and `RESEARCH_PANDOC`
pair. Supply a second attributable pair as
`R7_ALTERNATE_DEFUDDLE` and `R7_ALTERNATE_PANDOC` with both paths absolute.
Set `R7_ALTERNATE_DEFUDDLE_SHA256` and `R7_ALTERNATE_PANDOC_SHA256` to the
independently approved digests for that pair; the harness does not approve
executables by hashing them. These pins are passed only to that producer.
Set `R7_ALTERNATE_PROVENANCE` to the documented source revision or release
and build information for that pair. One executable may be shared. The driver
hashes the actual images independently and compares their combined digest
with the producer fingerprint returned by each public ingestion call.

Both producers receive the same local Onefile bytes and the same requested
and saved URL. The claim keeps both distinct derivative byte-range locators
and must verify as one supporting group. The unmodified source blob and
both locators are checked again after removing the input archive and moving
the packet. These checks use fresh CLI and MCP processes with extractor
configuration removed. The report also records whether extracted prose
differs after disregarding whitespace, as an optional diagnostic.

Exit 0 from `--same-revision` qualifies this identity control only. Missing
alternate artifacts or identical executable images leave it unqualified.
Equivalent prose is valid when the distinct derivative identities and both
locator replays have been verified.

The current Cloud lane has the qualified Defuddle source tree at
`9c2bfcd63c99773afa6aa25a595cabf4c854bd80` and Pandoc 3.1.11.1. The cached
pre-sidecar Defuddle build at `20c925702085702fc21a143831e49b08b2933d22`
was used as a text-only historical diagnostic. Both builds returned the same
extracted-text SHA-256
`489df7e02e43994fffe57d9afb06aa293b850c76c0c4cc0e1bd16c509f22b4d8`
and distinct derivative IDs. Both IDs survived a move and resolved as one
supporting group. This text-only result qualifies identity and locator replay.

## A6/R8 local measurements

`node research-eval/measure-packet.mjs` measures the public read path without
extractor tooling. The script wraps all five Fenpack texts in Onefile archives
and seeds their known canonical text through the store. It checks the original
bytes, rebuilds the index via both transports, and verifies an exact locator
through each. It times 21 successful one-passage queries per route, alternating
which route goes first in each pair and checking every result against the same
positive control. CLI samples include a new Node process. MCP query samples
reuse one initialized connection. Setup measures the first CLI schema result
and the first MCP initialize-and-list sequence, then nine repeats with fresh
processes and nine list calls over one open MCP connection. No cache is flushed.
Percentiles use nearest rank. Packet size is the total logical file length,
including SQLite. Response size is UTF-8 result JSON before transport framing.
The workload can run in a network namespace with only loopback enabled.

Production base `4a8a1d10843f23009ad8db339ae4d38102c0b302`, with the
`research-eval/` replay from `76e3247f672c583caa63052b29c0ce996f7bb6dc`.
The recorded run used measurement code at
`f3ac2e3a04c2d063707545bb8db22732c7ebbd0d`. Use Node 24.22.3 and frozen pnpm
11.0.2. The fixture is the owned appended
Onefile archive in the pinned Defuddle checkout. Its SHA-256 is
`720fbe11974ff2036a8de9f4f1c9d0adfd257a828b1093d45dbf699ea053bdd4`.
The local Defuddle binary was built from the source tree at
`9c2bfcd63c99773afa6aa25a595cabf4c854bd80` and hashed
`3b23e8b1aadc1af3f15668956ad33c4d2378d24cbd2a582ad3f83187689c4244`.
Pandoc 3.1.11.1 hashed
`0336f5db0c5db91d3b7e29e3adc226bebd76d074bf28a907e50fc148bded3e8b`.

```sh
export RESEARCH_DEFUDDLE=/absolute/path/to/defuddle
export RESEARCH_PANDOC=/absolute/path/to/pandoc
export RESEARCH_DEFUDDLE_SHA256="YOUR_APPROVED_DEFUDDLE_SHA256"
export RESEARCH_PANDOC_SHA256="YOUR_APPROVED_PANDOC_SHA256"
export R8_ONEFILE_FIXTURE=/absolute/path/to/onefile-images.u.zip.html
node research-eval/journey.mjs --measure
```

The workload ingests that archive through the CLI, indexes its derivative,
and saves one verified citation. It moves the packet and ingests only the
local Fenpack expansion through a fresh stdio MCP host. The same
derivative-filtered query has a one-passage limit on both sides of the move.
After expansion it also verifies and exports the same one-citation claim. A
positive read after the move exercises the original locator.

Public-operation timings are wall time. Each CLI sample starts a new Node
process. The MCP samples reuse one connected stdio host per phase. First
startup is the first process of each transport in this workload, with no
system page-cache flush. The repeat-fresh MCP startup measurement opens and
initializes a new host and lists tools. Percentiles use nearest rank, so p95
is the maximum for the nine-sample operation sets. Result bytes mean
UTF-8 JSON of the normalized result without the transport envelope.

The SQL control times a prepared, read-only FTS match on the same disposable
index and checks that it selects the same passage. The public query includes
SQLite integrity checks, canonical coverage and verification of raw and
derivative blobs. The SQL control starts with an open database and times
only prepared statement execution.

### Observed results

One Linux x86-64 Cloud run on Xeon Platinum 8573C with a four-CPU cgroup
quota and Node SQLite 3.54.1. Linking frozen dependencies from a populated
offline pnpm store in a new directory took 1.601 s. Repeating there took
0.886 s. Each setup time is a single observation.

| Startup workload | n | p50 ms | p95 ms |
| --- | ---: | ---: | ---: |
| First CLI schema process | 1 | 2066.4 | 2066.4 |
| Repeat fresh CLI schema processes | 9 | 1238.7 | 1415.2 |
| First MCP connect and list | 1 | 952.1 | 952.1 |
| Repeat fresh MCP connect and list | 3 | 649.0 | 678.3 |
| List on an existing MCP connection | 9 | 62.0 | 118.3 |

| Public operation | n per route | CLI p50 / p95 ms | MCP p50 / p95 ms | Result bytes |
| --- | ---: | ---: | ---: | ---: |
| Bounded query, one derivative and 16 passages | 9 | 1181.4 / 1721.9 | 8.90 / 13.57 | 1030 |
| Same query after resume, two derivatives and 24 passages | 9 | 1090.5 / 1274.5 | 11.06 / 16.55 | 1030 |
| Verify one citation after resume | 9 | 1328.7 / 2305.8 | 4.44 / 6.91 | 157 |
| Export report and timeline after resume | 9 | 1228.5 / 1445.9 | 4.29 / 5.95 | 2341 |

The FTS-only control took 0.015 / 0.110 ms p50/p95 before resume and
0.016 / 0.053 ms afterward, with 101 samples each. CLI samples include
process startup. The connected MCP public query also includes dispatch,
full-corpus validation, and serialization. The syscall trace provides
separate evidence of the full-corpus work.

| Local input | Ingest route, single call | Wall ms | Raw bytes | Derivative bytes | Packet bytes added |
| --- | --- | ---: | ---: | ---: | ---: |
| Owned Onefile fixture | Fresh CLI | 3435.6 | 2652 | 1095 | 4801 |
| Fenpack expansion | Connected MCP | 783.5 | 923 | 344 | 2319 |

Packet additions are logical file bytes added by ingest before reindex,
including source and capture records. The resumed packet held 49,346 bytes,
of which 40,960 were the shared disposable index. Both ingests used local
archive inputs and include the actual Defuddle and Pandoc subprocess work.
The fixtures and process lifetime differ between ingest rows.

For an independent process and file-access trace, reduce sampling and keep
its timings out of the latency table:

```sh
mkdir -p .work/r8
R8_TRACE=1 strace -ff -qq -s 512 \
  -e trace=network,execve,openat,clone,clone3,rename,renameat,renameat2 \
  -o .work/r8/observed.trace node research-eval/journey.mjs --measure
```

The trace saw one Defuddle invocation for the original CLI ingest and one
for the resumed MCP ingest of the expansion, with zero old-source
reacquisitions and zero IPv4/IPv6 syscalls. The moved packet reopened its old
citation. After the expansion the retained index reported `index-stale` until
reindex. Complete repeated CLI hits and the deliberate miss at that point
reopened both raw archives and both derivatives. The traced CLI `read`,
`verify`, and `export` opened only the cited raw archive and derivative.
File opens show validation work. OS page-cache hits and physical disk reads
remain unmeasured.

Live browser startup and capture, public search and network latency,
real-corpus storage and resume behavior, and tokenizer-backed footprint
remain open. The tables report bytes at the small fixture scale.

This run covers the synthetic offline pilot. The real browser and capture,
live bzip research, and full R7 gate remain open. The
[Cambridge PDF](https://www.cl.cam.ac.uk/teaching/0102/DSAlgs/SRC-124.pdf)
is a future live input.
