# Roadmap

Active work is tracked in [TODO.md](../TODO.md). Campaign sections are added here when a multi-lane effort starts.

## Planned campaign: Universal music metadata catalog (owner-triggered)

**Status: planned, not active (2026-12-18).** This is a separate personal media
initiative, outside the current fleet concentration. Do not start it as part
of routine fleet work or change existing TODO priorities. Resume only on
explicit owner direction. No catalog acquisition or implementation has begun.

### Objective and ownership

Build the broadest practical, local-first catalog of known music metadata
(including obscure physical, regional and classical releases), not an audio
archive or streaming-service clone. Extensions owns acquisition, source
provenance, reconciliation and publication of a versioned local catalog.
Reuse the Letterboxd archive's normalized storage, idempotent batching,
durable scan checkpoints, restart/restore behavior and omission of redundant
fields. Bulk import comes first; browser collection is optional, not the
critical path.

Consumers live in Toolbox or the actual music command owner after Toolbox's
music transplantation (see [Toolbox roadmap](https://github.com/joshuarli/toolbox/blob/main/docs/roadmap.md)).
Shadowdriver owns generic browser transport only; see its
[roadmap](https://github.com/joshuarli/shadowdriver/blob/master/docs/roadmap.md).

### Decisions and boundaries

- Source-first, metadata-only; no bulk audio, lyrics or artwork downloads.
  Retain artwork references and fetch individual images on demand subject to
  rights. No credentials, personal histories or source dumps in Git.
- Prefer official bulk dumps, published exports and permitted APIs. Maintain
  a source manifest with exact URLs, revision/date, hashes, license and
  field-level use/redistribution restrictions. Never equate public access
  with permission to crawl or republish. Gate unofficial streaming-catalog
  datasets (including the reported 2025 Spotify archive and derived Parquet
  datasets) on documented provenance and authorization; exclude if unresolved.
  Respect service terms, quotas, access denials and deletion obligations.
- Use local stable IDs; distinguish work, recording, artist/credit, release
  group, release/edition, track position, external identity and dated source
  observations. Borrow MusicBrainz semantics without requiring an MBID.
- Keep original compressed snapshots immutable; prefer Zstd Parquet for
  normalized source data and SQLite/FTS5 for the read-only serving catalog,
  with DuckDB only if useful for offline batch analytics. Benchmark before
  fixing formats and index design; no new server/cluster/graph/vector service.
  Fingerprint payloads optional and separate. Publish atomic, versioned
  snapshots, schema/version manifest and documented consumer contract under
  `$DL_ROOT/music` (with explicit path override).
- Preserve source assertions, timestamps, confidence and merge evidence.
  Match explicit mappings first, then ISRC/fingerprints with corroboration,
  edition identifiers and track positions, then conservative normalized
  artist/title/duration matching. Never force ambiguous identities together;
  merges must be reversible. Distinguish source disappearance from deletion
  of a canonical identity; comply with applicable removal requirements.

### Execution slices (after owner activation)

- **M0 — contract and pilot.** Inspect existing CLI/storage helpers, Letterboxd
  lessons and current consumer repo; pin source revisions and document
  license/coverage/storage estimates. Define fixture schema, import/checkpoint
  and atomic read-only publication contract. Measure throughput, RSS, disk
  usage, indexing and query latency on a real subset. Exit: reproducible
  fixture import, versioned schema and consumer fixture; parallel adapters
  can begin without further coordination.
- **M1 — bulk corpus (parallel independent adapters).** MusicBrainz core dump
  and Discogs official dump first, with source-specific licensing; independently
  import AcoustID mappings and evaluate fingerprint dump, ListenBrainz,
  historical AcousticBrainz, Wikidata, Cover Art Archive references and
  Open Opus. Each adapter owns its source tables/checkpoint and pinned
  fixtures; report unsupported fields and dropped rows. Retain raw provenance,
  hashes, counts, validation errors, and snapshot dates. Exit: complete
  reproducible MusicBrainz and Discogs imports, no unaccounted records,
  interrupted import resumes, clean restore yields equivalent logical data.
- **M2 — identity and search.** Build deterministic evidence-backed
  reconciliation over M1; publish indexed catalog with exact external-ID,
  artist/title, discography, edition and recording-version queries.
  Test covers, live/remastered variants, classical performances, transliteration,
  compilations and conflicting ISRCs. Report labeled false-merge/false-split
  rates, source overlap and unresolved candidates; do not claim universal
  completeness from a track count. Exit: reversible merges, deterministic
  repeat import, measured query latency, read-only consumer fixture.
- **M3 — consumer qualification (parallel after M0, integrated after M2).**
  Coordinate read-only local search, identification, tag suggestions,
  discographies, edition selection and exact-release artwork with the current
  music CLI owner. Measure against the owner's library (without committing
  personal data); preserve offline dry runs and explicit tag-write policy.
  Use authorized enrichment only when local evidence is missing.
- **M4 — coverage and enrichment.** Add independently justified sources for
  regional/physical and classical coverage, genre/scene/geography, credits,
  popularity/ratings and technical features (tempo/key/loudness). Later
  evaluate sample/cover/influence relationships, musical structure and
  semantic features only with rights and measurable utility. Do not require
  browser automation: authorized API/export first; a browser adapter needs
  explicit source approval and a demonstrated gap. Domain parsers stay here;
  generic transport defects go to Shadowdriver with fixture evidence.
- **M5 — preservation.** Incremental updates or versioned replacement per
  source, bounded backoff, source health, explicit stale/missing/removed
  observations, integrity checks, backup/restore, and compact/atomic
  publication. Test cancellation, disk exhaustion, corrupted input, schema
  migration and reader continuity. Compare coverage and performance per
  snapshot; no unbounded recurring acquisition until approved and qualified.

Proposed CLI: `dl music sources|sync [source|--all]|reconcile|verify|stats|compact`.
The first implementation is a CLI, not a new browser extension. If a browser
feature is later justified, it must compose into the existing extension suite.
Report distinct works, recordings, tracks, releases, artists, per-source
incremental yield/overlap, completeness, unresolved matches, throughput,
storage and lookup latency. Set concrete performance budgets from M0 rather
than fabricating baseline numbers. No fleet-wide migration, new repository,
or CI priority changes are implied by this campaign.

## Campaign: XSH-first host and browser migration (reopened 2026-12-28)

### Goal

Everything that runs outside the browser is XSH: command dispatch, archivers, HTTP,
storage, builds, installation, benchmarks and releases. Native commands run without
Node, pnpm or TypeScript. The browser extension moves to XSH through
[XWeb](https://github.com/laputa-systems/xweb) as its compiler gains support. Until a
replacement qualifies, the TypeScript version is the reference.

The campaign approved on 2026-12-26 ported Letterboxd, Instagram and Oedo and stopped
there. Shared TypeScript cores, a missing HTML parser and CI without XSH no longer
justify keeping host code in TypeScript.

### Status

**December 29, 2026.** The native host foundation and handoff are on `main` (#94 and
#95). The foundation passed standards review against `29c48c4`. The shared runtime includes HTML,
in-memory compression and URL parsing.

| Slice | State | Next |
| --- | --- | --- |
| Native `dl`, Buildlib tasks, pinned runtime, native suites and language policy in CI | On `main` | None |
| Letterboxd, Instagram, Oedo, X profile | Native | First live run of the first three is the owner's |
| HTML library ([#1789](https://github.com/laputa-systems/xsh/issues/1789)) | [XSH #1794](https://github.com/laputa-systems/xsh/pull/1794) merged at `511c8aadd` | Pinned. Instagram and X profile use its escaping |
| URL parsing ([#1790](https://github.com/laputa-systems/xsh/issues/1790)) | [XSH #1795](https://github.com/laputa-systems/xsh/pull/1795) merged at `e1017cb0f` with Lean exports and the xld lock check | Pinned [745589464](https://github.com/laputa-systems/xsh/releases/tag/release-7455894643bc47e87b0b9a108772652d0dbc5203) |
| Host scripts | [#99](https://github.com/joshuarli/extensions/pull/99) shipped installation, icons, benchmark selection and workloads | Keep the Vite and Playwright adapters |
| Letterboxd operations | [#101](https://github.com/joshuarli/extensions/pull/101) shipped XSH supervision, watchdog and snapshot commands | Full crawl remains on hold. Drive tests use a loopback service |
| ChatGPT archive | XSH dispatches commands, parses flags, converts calendar dates, zoned timestamps and safe decimal limits, selects archive roots, runs `dl chatgpt dedup`, discovers saved accounts, prepares the account directory, imports legacy records, decodes listing rows and computes page offsets, selects conversations, schedules record requests, encodes and appends versions, counts confirmed writes and refreshes, plans attachment jobs, schedules up to four transfers, publishes files and tallies outcomes, publishes the manifest and checkpoint and formats the final progress and terminal summaries | TypeScript handles local wall times and other dates or numbers outside native conversion (including timestamp forms only Date.parse accepts) and supplies the home directory fallback when HOME is missing or empty. The TypeScript host remains as reference until Node-free verification |
| X bookmarks, likes, lists | XSH owns command dispatch, flag validation, mixed-target grouping and progress labels, mixed-batch execution and terminal summaries, a native Shadowdriver browser client for X GraphQL requests, dated export folders, legacy folder migration, SQLite initialization, flat-file import, page and folder transactions, scan state persistence, cumulative export assembly, bookmark, like, folder and social list page decoding, streaming JSON publication for collections and social lists, media planning, resume checks, worker assignments, transfer accounting, public media transfers, publication, deduplication, media manifests, HTML rendering, native media batch coordination and debug reports | The TypeScript host remains as reference until Node-free verification. Helium extension seeding is not yet available natively (fail-soft with a recorded failure, local store continues). Node still orders exports with null or non-ASCII sort keys |
| X discovery | XSH dispatches all commands, parses flags, generates help, decodes home timelines and profile samples, reads and updates local follow status and owns the SQLite schema, legacy migrations, run leases, page and failure transactions and checkpoints. `bootstrap`, `derive`, `track` and `report` support existing ledgers and compressed pages | Collect, enrich, follow and observe run natively over a Shadowdriver tab. The SDK handles home pages, profile pages and follow-state records outside XSH JSON limits; observe reads GET variables from captured URLs, so POST-body variables would be missed. The TypeScript host remains as reference until Node-free verification |
| Onefile | Native save, explode and repack | Both layouts covered by round-trip tests |
| Hacker News | Native ranked HTTP batches, safe HTML, JSON and exclusive publication | Public item 1 smoke-tested |
| YouTube | Native public HTTP and all three output formats | Live endpoints remain unqualified |
| Apple Notes | Native HTML conversion, WebP and Tansu resume | Live Notes access remains untested |
| Browser track | Capability inventory below and installed-suite baseline | Popup once XWeb has a browser compiler |

The launcher dispatches each qualified subcommand independently. Count the
remaining host exceptions with
`jaq '[.[] | select(startswith("pending:"))] | length' host-policy.json`.

### Resume here

**Paused 2026-12-29.** Start from `main` at or after `01056a0`. The old
`port/native-*` branches predate the work in the table above. The HTML and URL
changes are already pinned. No runtime release is needed to resume. The current
goal covers the ChatGPT and X commands. Keep the extension and XWeb work separate.

The last two merges were [#138](https://github.com/joshuarli/extensions/pull/138)
for local discovery follow status and [#139](https://github.com/joshuarli/extensions/pull/139)
for ChatGPT record scheduling. The latter folded selection into `chatgpt/append.xsh`.
The last focused checks passed 110 Node and 13 native tests for X discovery
and 115 Node and 20 native tests for ChatGPT. These were fixture runs. Live
behavior and a fully Node-free download remain unverified.

#### Remaining command work, in order

1. **X collection and list output.** Start with the terminal summaries in
   `x-archive-cli/src/run.ts` and `main.ts`, then move mixed-batch execution
   from `main.ts` to `x-archive/main.xsh`. Use the batches already produced by
   `x-archive/command.xsh`. Compare stdout, stderr, failure aggregation, profile
   exit status and Ctrl-C against the current host with stub children. Keep the
   direct profile route in `cli/main.xsh`. Then cover collection paging,
   resume, store locking, social lists and extension import with synthetic data.
   Preserve the Node ordering fallback in `x-archive-cli/src/fs-store.ts` until
   null and non-ASCII keys match the reference, including media job order.
2. **ChatGPT download.** Follow the host handoff in `chatgpt/main.xsh` through
   `chatgpt-archive-cli/src/{main,download,storage,media}.ts`. Move scope paging,
   progress, stop handling and orchestration around the existing native stages.
   Preserve account checks before writes, active and archived coverage, and
   the distinction between a zero-length stop frame and a truncated body.
   Compare records, manifest and checkpoint bytes after an interrupted refresh
   and resume. Cover local wall times, unusual numeric inputs and unset or
   empty `HOME` before removing the remaining option fallbacks.
3. **X discovery.** Follow the Node dispatch in `x-discovery/main.xsh` into
   `x-discovery-cli/src/{run,enrich,follow,observe}.ts`. Move the remaining
   orchestration around the existing native decoders, store and ledger. Test
   lease loss, cursor resume, compressed pages, lock contention, dry runs and
   failure exit codes using mock clients. Preserve SDK diagnostics and records
   outside native JSON limits until equivalent handling is verified.
4. **Finish the host cutover.** Both media pipelines still use
   `lib/xsh-tool.ts` for process supervision. Prove that a stalled transfer
   can be interrupted, simultaneous completions cannot interleave frames and
   the size cap survives retries before replacing it. Exercise each command
   through `./dl` with Node unavailable and compare against the reference
   before removing its host code and corresponding `host-policy.json` entries.
   The count above was 71 pending entries across the repository at this handoff.

Use synthetic archives, loopback services and mocked clients. Do not use
browser credential capture, exported cookies or session replay. Live paths
that depend on them need a supported client or input contract before cutover.
Do not exercise real follows or production archives. In particular,
`dl x download self --export-only` can still fetch media and social lists.
For offline rendering use the [saved archive instructions](../x-archive-cli/README.md#render-saved-bookmarks-or-likes-offline)
on a fixture copy.

#### Verification

From the repository root with dependencies installed, run the relevant focused
suite after each change. The browser-backed ChatGPT test is excluded here.

```sh
pnpm run vitest run --maxWorkers=1 x-archive-cli/test x-archive-core/test cli/test/x-routing-process.test.ts
pnpm run vitest run --maxWorkers=1 chatgpt-archive-cli/test chatgpt-archive-core/test --exclude '**/cdp-live.test.ts'
pnpm run vitest run --maxWorkers=1 x-discovery-cli/test x-discovery-core/test cli/test/x-routing-process.test.ts
bootstrap/buildlib-tasks scripts/tasks.xsh run lint
```

For the full local gates, the native task resolves both pinned XSH tools.
Set `SHADOWDRIVER_CHROMIUM_BINARY` to include Chromium and use macOS with
`cwebp` for Notes.

```sh
unset DL_XSH XSHT
xsh/run scripts/boundary.xsh &&
  bootstrap/buildlib-tasks scripts/tasks.xsh run native &&
  bootstrap/buildlib-tasks scripts/tasks.xsh run test --maxWorkers=1
```

For future updates, `xsh/run scripts/pin-xsh.xsh "$RELEASE_SHA"` verifies the
six published assets before updating both product locks and the Buildlib runtime
rows. Keep origin and credential policy in each caller. See
[XSH #1795](https://github.com/laputa-systems/xsh/pull/1795) for URL conformance gaps.

### Port requirements

Each port ends as `xsh/run TOOL/main.xsh ARGS` doing everything the TypeScript command
does: flags, defaults, environment variables, output, exit codes, files, resume and Ctrl-C.
Its tests run `main.xsh` against a replayed browser and compare with the TypeScript
output. `x-profile/` and `instagram/` are finished examples. Then the same change wires
`cli/main.xsh`, updates `host-policy.json` and deletes the TypeScript it replaces.

- **ChatGPT** (reference `chatgpt-archive-cli`, `chatgpt-archive-core`, `chatgpt-client-core`):
  selection and timeframe, paging that finds changes beyond a covered page, append-only archive with cross-day
  checkpoints and legacy import, media with the size cap. Refuse a changed account before
  any write. Tokens never reach disk, logs or errors.
- **X bookmarks, likes, following, followers** (`x-archive-cli`, `x-archive-core`,
  `x-client-core`): credential capture, paging, merge, media, HTML and JSON output, legacy
  extension import. Match X status and media addresses strictly and reject any other host.
- **X discovery** (`x-discovery-cli`, `x-discovery-core`, `docs/x-discover`): the store,
  including deflated page blocks in old databases, every subcommand, ledger locks and resume.
  Use `collation.compare` for printable ASCII ties. Its tests compare all 9,025 pairs
  with English `localeCompare` and cover mixed-case prefixes. General Unicode collation
  remains open in [XSH #1791](https://github.com/laputa-systems/xsh/issues/1791).
- **Onefile** uses the embedded capture script, a Shadowdriver tab and in-memory
  raw DEFLATE. Each reader must open the other's archives. The native README
  covers navigation and resource restrictions.
- **Apple Notes** uses the HTML library for conversion. Compare against the TypeScript
  converter in `apple-notes-cli/reference/`. Use the simulated
  Notes and Tansu services in `apple-notes/tests/` for import and resume checks.
- **Scripts** keep the Buildlib task names. `scripts/bench.test.ts` verifies workload
  selection, interruption, paired budgets and the 500-record export. Installation
  retains the Playwright adapter for Chromium's unpacked-extension API.

For release checks, use the pinned `xsht` from `bootstrap/xsht-runtime.lock`. In a
test, `use NAME` finds `tests/NAME.xsh` before the source module, so give them different names.

### HTML library

HTML is a data format, so it belongs to XSH and must not depend on XWeb, a browser or
JavaScript. `stdlib/html.xsh` parses whole documents and fragments, reads text and
attributes, serializes and escapes. Apple Notes is the first consumer of parsing; the X
archive renderer is the first consumer of construction. Typed templates and selectors, for
which [blood-html](https://github.com/jamesward/blood-html) (MIT) is the donor, are not
written: add them when a consumer needs them. Agree the document representation with
[XWeb](https://github.com/laputa-systems/xweb) before replacing its own escaping; that
conversation has not started. The owner asked on #1789 whether the library belongs in XWeb;
#1794 answers that command-line programs need it without a browser.

### Browser track

[XWeb at 8f64f3b](https://github.com/laputa-systems/xweb/tree/8f64f3bda20f65de62585fc297d265d1a20616fe)
renders Stats with a handwritten JavaScript adapter. It has no compiler for
browser modules yet. Keep the existing DOM, TypeScript and CSS until it can
produce CSP-compatible bundles for the suite. Keep one Manifest V3 extension,
its seven feature fragments, permissions and Chrome 120 minimum.

| Order | Capabilities the replacement needs | Acceptance |
| --- | --- | --- |
| Popup | Query the active tab, classify URLs, show feature controls, send typed messages, poll progress, stop an archive, open options and copy text | Preserve no-tab and disabled states. Compare profile completion and stop, transcript copy and unavailable pages |
| Injected scripts | Emit classic scripts, walk the page DOM, access frames, restore event handlers and selection, collect resources | Capture fixtures, right-click restoration and reopening saved pages |
| Worker | Emit ES modules, register Chrome listeners synchronously in the suite alone, decode messages, preserve storage and permissions across suspension | Suite message contracts, worker restart, installed profile and thread tests |
| Dashboard | Handle large lists, focus, clipboard, durable queues and interrupted operations | ChatGPT browser suite with routed fixtures |

For the first popup comparison, build with `pnpm run dist`, then run
`pnpm run test:browser extension-runtime.spec.ts installed-x-profile.spec.ts`
and `pnpm run test:browser:chatgpt -g 'the popup copies'`. These tests use fresh
profiles and local fixtures. They exercise the current implementation and can
be reused for the compiled candidate.

### Rules

- The TypeScript version is the reference until the XSH version gives the same result on
  the same recorded inputs, then the same change deletes it.
- Existing archives open unchanged. Flags, output and exit codes stay the same; each
  deliberate difference is written in the tool's README.
- Code needed by both the browser and a CLI may exist twice when both copies pass the
  same fixtures.
- `host-policy.json` names every remaining script outside XSH and its reason. CI rejects
  an unlisted one. `pending` entries must reach zero.
- Generic browser operations go to Shadowdriver, generic parsing to XSH; site logic stays here.
- File missing XSH features upstream with a small reproduction and continue other slices.
- No signed-in scraping or change to a production archive without the owner's approval.

The campaign is complete when no `pending` entry remains, CI is green, each port has
compatibility evidence, and every remaining TypeScript or JavaScript file has a reason.

## XSH profile archive

**December 27, 2026.** The private archive is at
`~/.local/share/dl/x/geoffreyhuntley`. Keep the pre-run database copy
`~/.local/share/dl/geoffreyhuntley-archive-20261227.db` until the owner accepts
the archive. Neither file belongs in Git.

The three feeds ended with 15,890 posts and 11,032 context posts. No parent
lookups remain. X no longer returns 682 parents. The last completed media pass
reported 7 unavailable files (HTTP 403 or 503) and 212 over the 16 MB limit.

The database records 50 ended search periods out of 55, with 3,364 matches
and one addition. April and July 2018, February 2022, and January and February
2023 returned an empty page without an end marker. Keep them open under the
[completeness criteria](../x-profile/README.md#is-an-archive-complete).

The owner's original account met a bot check and was blocked. The browser
cross-check used only the test account on port 9222. Before each search its
X account ID matched `viewer_user_id` in the archive. Searches used the Latest
tab with `from:geoffreyhuntley since:YYYY-MM-DD until:YYYY-MM-DD`, exclusive
end dates and at least a minute between searches. May–December 2008 and each
calendar year from 2009 through 2017 showed no results. One final check of
each of the five open months also showed no results, even though the archive
contains one January 2023 post. Leave those five months open without further
retries. No bot check appeared. These visible searches did not run the
collector or add end markers to `search_windows`.

Chromium opened both exports with networking disabled and registered no HTTP
or HTTPS requests. The folder page contained 26,922 articles. The single file
contained 26,702. Grouping saved posts by reply root as in `page.xsh` explains
the difference. The single file omits 220 articles in 130 conversations containing
only context posts. Scrolling non-avatar images into view and awaiting `img.decode()`
succeeded for 124 folder images and 152 single-file pictures with embedded data.
Of 4,442 non-avatar picture elements counted in the single file, 3,342 had
matching embedded data. The others cannot be recovered from that file alone.

Live runs have shown incremental updates, threads, media, search, and Ctrl-C with
export. Expired cursors, rate limits, account changes, malformed answers and concurrent
runs are tested only against replayed answers. `dl x download` starts through the
TypeScript `dl` command; `xsh/run x-profile/main.xsh` runs the same program without
Node.js.

The [fleet scripting port](https://github.com/laputa-systems/stuff/blob/main/docs/roadmap.md#campaign-typescript-scripting-to-xsh)
keeps browser programs with their hosts. [x-profile](../x-profile/README.md) is the
port of the X profile archiver and the first one: `dl x download HANDLE` runs it,
and the TypeScript collector, thread backfill, database and page writers for the
CLI are gone. Extensions owns X requests, validation, storage, media and rendering.
[Shadowdriver](https://github.com/joshuarli/shadowdriver/blob/master/docs/roadmap.md#xsh-browser-callers)
owns generic browser operations. Bookmarks, likes and lists stay in TypeScript, as
does the extension's own profile page.

Evidence for the cutover, December 26, 2026:

- Both decoders read 93 saved timeline pages (2,031 posts) to identical records.
  They now share one synthetic response set and one expected result in the tests.
- Both renderers drew the same 9,402-post archive. The single-file pages were byte
  identical. `archive.html` differed in ten avatar initials where TypeScript cut an
  emoji in half; that is fixed in the shared bookmark and like renderer.
- `posts.json` differs on purpose: compact, ordered by post ID, media dimensions,
  and collection evidence. [The guide](../x-profile/README.md#differences-from-the-typescript-archiver-it-replaced)
  lists every difference.
- Chromium opened both page kinds from disk for a 5-post and a 9,402-post archive:
  every sampled picture decoded, the lightbox and thread viewer worked, and the
  pages made no network request.
- Not exercised: a live profile run on a bctl appliance, and Linux.
