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

**December 28, 2026.** The native host foundation and handoff are on `main` (#94 and
#95). The foundation passed standards review against `29c48c4`. The shared runtime now includes HTML and
in-memory compression. The next pin adds URL parsing.

| Slice | State | Next |
| --- | --- | --- |
| Native `dl`, Buildlib tasks, pinned runtime, native suites and language policy in CI | On `main` | None |
| Letterboxd, Instagram, Oedo, X profile | Native | First live run of the first three is the owner's |
| HTML library ([#1789](https://github.com/laputa-systems/xsh/issues/1789)) | [XSH #1794](https://github.com/laputa-systems/xsh/pull/1794) merged at `511c8aadd` | Pinned. Instagram and X profile use its escaping |
| URL parsing ([#1790](https://github.com/laputa-systems/xsh/issues/1790)) | [XSH #1795](https://github.com/laputa-systems/xsh/pull/1795) merged at `e1017cb0f` with Lean exports and the xld lock check | Pin a descendant release |
| Host scripts | [#99](https://github.com/joshuarli/extensions/pull/99) shipped installation, icons, benchmark selection and workloads | Keep the Vite and Playwright adapters |
| Letterboxd operations | [#101](https://github.com/joshuarli/extensions/pull/101) shipped XSH supervision, watchdog and snapshot commands | Full crawl remains on hold. Drive tests use a loopback service |
| ChatGPT archive | Offline `dl chatgpt dedup` shipped in #99. The integration branch also tests selection, legacy import, append-only refreshes, checkpoints, media planning and bounded publication | Connect the remaining download workflow, including paging and interruption, before switching the launcher |
| X bookmarks, likes, lists | The integration branch reads SQLite snapshots and compares merges and cumulative bookmark and like JSON with TypeScript | Collection, social lists, legacy import, media files, HTML and launcher |
| X discovery | `bootstrap`, `derive`, `track` and `report` on `port/native-public` support existing ledgers and compressed pages | Collect, enrich, follow and observe still use TypeScript |
| Onefile | Native save, explode and repack on `port/native-public` | Verify the released runtime and both archive layouts |
| Hacker News | Native ranked HTTP batches, safe HTML, JSON and exclusive publication on `port/native-public` | Verify the released runtime |
| YouTube | Native public HTTP and all three output formats on `port/native-public` | Verify the released runtime with fixtures |
| Apple Notes | Native HTML conversion, WebP and Tansu resume on `port/native-public` | Verify the released runtime with fixtures. Live Notes access remains untested |
| Browser track | Capability inventory below and installed-suite baseline | Popup once XWeb has a browser compiler |

The launcher dispatches each qualified subcommand independently. The main branch
has 98 pending host exceptions and the integration branch has 72. Count them with
`jaq '[.[] | select(startswith("pending:"))] | length' host-policy.json`.

### Resume here

1. **Work before release** on [`port/native-public`](https://github.com/joshuarli/extensions/tree/port/native-public).
   Build XSH and xsht from the same source at or after `e1017cb0f`. Set `DL_XSH`
   and `XSHT` to those absolute executable paths and clear `XSH_MODULE_PATH`.
   Run the following from the Extensions root with dependencies installed.
   The normal Buildlib native task always selects the published products.

   ```sh
   export DL_XSH XSHT XSH_MODULE_PATH=""
   xsh/run scripts/boundary.xsh
   git ls-files '*/xsht-config.ini' | while IFS= read -r config; do
     (cd "${config%/*}" && "$XSHT" test .) || exit 1
   done
   bootstrap/buildlib-tasks scripts/tasks.xsh run test --maxWorkers=1
   ```

   The verified source build used XSH `8d5fa4f3b`, which has the same Git tree as
   the merged `e1017cb0f`. Set `SHADOWDRIVER_CHROMIUM_BINARY` to include Chromium. Test Notes on macOS
   with `cwebp`. See the requirements below for the remaining ChatGPT and X paths.
2. **Publish the commands** after an XSH release includes URL parsing.
   [The first follow-up build](https://github.com/laputa-systems/xsh/actions/runs/52428674466)
   failed an arm64 Linux lslocks test. Use a published descendant, since queued
   builds can be superseded. Set `RELEASE_SHA` to the full hash from the release
   tag and `XSH_REPO` to an up-to-date XSH checkout. On the integration branch
   merged with main, run the following checks before opening the command PR.

   ```sh
   unset DL_XSH XSHT
   git -C "$XSH_REPO" merge-base --is-ancestor e1017cb0fb0a5de22b277884d3f37835256b8e20 "$RELEASE_SHA" &&
     xsh/run scripts/pin-xsh.xsh "$RELEASE_SHA" &&
     xsh/run scripts/boundary.xsh &&
     bootstrap/buildlib-tasks scripts/tasks.xsh run native &&
     bootstrap/buildlib-tasks scripts/tasks.xsh run test --maxWorkers=1
   ```

   The pin script checks all six release assets before updating the two products
   and Buildlib's runtime rows. The module archive stays pinned. Keep origin and
   credential policy in each caller. See [XSH #1795](https://github.com/laputa-systems/xsh/pull/1795)
   for URL conformance gaps and local gate limits.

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
  converter in `apple-notes-cli/reference/` on the integration branch. Use the simulated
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
