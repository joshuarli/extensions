# Roadmap

Active work is tracked in `work/tickets/`. Campaign sections are added here when a multi-lane effort starts.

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

## Completed host migration

### Goal

The nine terminal commands and their dispatcher run in XSH without Node,
pnpm or TypeScript. Buildlib runs the build and verification tasks. Vite,
Playwright and Node still support bundling, installation and tests.
Browser code stays in TypeScript. The checked XSH popup model is limited
to label selection and Tansu URL eligibility.

The campaign approved on 2026-12-26 ported Letterboxd, Instagram and Oedo and stopped
there. Shared TypeScript cores, a missing HTML parser and CI without XSH no longer
justify keeping host code in TypeScript.

### Status

**January 1, 2027.** [#153](https://github.com/joshuarli/extensions/pull/153)
concludes the native host migration. [EXT-64](../work/tickets/EXT-64.json)
tracks live qualification independently. The installed browser checks
use local fixtures and disposable profiles.

| Slice | State | Next |
| --- | --- | --- |
| Native `dl`, Buildlib tasks, pinned runtime, native suites and language policy in CI | On `main` | None |
| Letterboxd, Instagram, Oedo, X profile | Native | First live run of the first three is the owner's |
| HTML library ([#1789](https://github.com/laputa-systems/xsh/issues/1789)) | [XSH #1794](https://github.com/laputa-systems/xsh/pull/1794) merged at `511c8aadd` | Pinned. Instagram and X profile use its escaping |
| URL parsing ([#1790](https://github.com/laputa-systems/xsh/issues/1790)) | [XSH #1795](https://github.com/laputa-systems/xsh/pull/1795) merged at `e1017cb0f` with Lean exports and the xld lock check | Pinned [745589464](https://github.com/laputa-systems/xsh/releases/tag/release-7455894643bc47e87b0b9a108772652d0dbc5203) |
| Host scripts | [#99](https://github.com/joshuarli/extensions/pull/99) shipped installation, icons, benchmark selection and workloads | Keep the Vite and Playwright adapters |
| Letterboxd operations | [#101](https://github.com/joshuarli/extensions/pull/101) shipped XSH supervision, watchdog and snapshot commands | Full crawl remains on hold. Drive tests use a loopback service |
| ChatGPT archive | Native listing, time bounds, selection, downloads, checkpoints, legacy import and deduplication | ISO dates and local wall times are compared with Node in UTC and New York. XSH calendar range and non-ISO Date.parse extensions still differ. |
| X bookmarks, likes, lists | Native collection, Helium IndexedDB import, SQLite resume, media, JSON and HTML | Null keys sort after printable keys. A non-ASCII key still leaves the snapshot in insertion order pending [XSH #1791](https://github.com/laputa-systems/xsh/issues/1791). |
| X discovery | Native ledgers, collection, follow and observation | Shadowdriver supplies GET URLs and opt-in POST bodies. Replay covers nested variables, top-level fields and continuation cursors. |
| Onefile | Native save, explode and repack | Both layouts covered by round-trip tests |
| Hacker News | Native ranked HTTP batches, safe HTML, JSON and exclusive publication | Public item 1 smoke-tested |
| YouTube | Native public HTTP and all three output formats; native video, audio and playlist downloads | Downloads were checked live on 2027-01-01, including the TV player with Node. Live checks are not in CI |
| Apple Notes | Native HTML conversion, WebP and Tansu resume | Live Notes access remains untested |
| Browser track | The popup uses checked XSH for right-click labels and Tansu URL eligibility | Keep Chrome APIs and DOM events in the TypeScript adapter until their replacements qualify. |

### Host cutover

[#149](https://github.com/joshuarli/extensions/pull/149) removed the retired
TypeScript hosts. The native CI task discovers the CLI tests through
`cli/xsht-config.ini`. The public-entry test fails if its Node shim is called,
even when the caller hides the exit status. The boundary check rejects every
`pending:` exception.

Shadowdriver owns tab navigation and request observation. Its
[tab protocol](https://github.com/joshuarli/shadowdriver#drive-one-tab-from-another-process)
cannot list or load unpacked extensions or attach to their service workers.
[Helium seeding](../x-archive/seed.xsh) keeps that connection private and
exports only the archive operation and its report. Remove the private
transport once Shadowdriver can perform those operations and passes the
same seeding replay and installed IndexedDB test.

#### Verification

From the repository root with dependencies installed, run the relevant focused
suite after each change. The browser-backed ChatGPT test is excluded here.

```sh
(cd x-archive && xsht test .)
(cd chatgpt && xsht test .)
(cd x-discovery && xsht test .)
(cd extension-suite && xsht test .)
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
Its tests run `main.xsh` against a replayed browser and compare with the reference
outputs recorded when the TypeScript version was retired. `x-profile/` and `instagram/` are finished examples. Then the same change wires
`cli/main.xsh`, updates `host-policy.json` and deletes the TypeScript it replaces.

- **ChatGPT** (`chatgpt/`, extension-shared `chatgpt-archive-core`):
  selection and timeframe, paging that finds changes beyond a covered page, append-only archive with cross-day
  checkpoints and legacy import, media with the size cap. Refuse a changed account before
  any write. Tokens never reach disk, logs or errors.
- **X bookmarks, likes, following, followers** (`x-archive/`, extension-shared
  `x-archive-core`): credential capture, paging, merge, media, HTML and JSON output, legacy
  extension import. Match X status and media addresses strictly and reject any other host.
  To reproduce the remaining ordering gap, use `["ä", "z", "a", "é"]` as
  `sort_index` values in insertion order in the snapshot from
  [the assembly test](../x-archive/tests/assembly.xsh). With
  `defer_unsupported: true`, both native exports retain that order. The old
  descending comparator, `keys.sort((a, b) => b.localeCompare(a, "en"))`,
  produces `["z", "é", "ä", "a"]`. Revisit the explicit collator in
  [XSH #1791](https://github.com/laputa-systems/xsh/issues/1791) before
  changing the runtime. Keep the default machine order unchanged and check
  media plan alignment as well as the two export orders.
- **X discovery** (`x-discovery/`, `docs/x-discover`): the store,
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
archive renderer is the first consumer of construction. XWeb should use this same document and node model.

[blood-html](https://github.com/jamesward/blood-html) checks template fields
and selectors against their types, keeps cleaning policy explicit, and uses
the same template to read back rendered values. Build selectors over XSH node
indices in document order. A typed extractor must distinguish a missing
required field from an absent optional one and preserve repeated matches.
Keep escaped text and attributes separate from policy-approved markup.
Parsing alone does not sanitize event handlers or unsafe URLs. Before adopting
a reversible template, test extraction after serialization and reparsing,
including entities, optional fields, repeated rows and rejected unsafe links.
The first popup model needs only textContent and Boolean visibility.

### Browser boundary

The [checked XSH compiler](https://github.com/laputa-systems/xsh/commit/056ee7b86c47ca36b97040cc1e15febae1dbd6a8)
emits named ES module exports for [the popup](../extension-suite/src/popup_model.xsh).
[Stats Fleet](https://github.com/laputa-systems/xweb/tree/d987d0df) exercises
the same compiler's predicate output, list membership, search and live refresh.
The suite keeps its seven feature fragments, Chrome 120 minimum, permissions
and Manifest V3 security policy. See [development](development.md#popup-model)
for reproduction.

| Surface | Browser responsibilities retained in TypeScript | Acceptance |
| --- | --- | --- |
| Popup | Query the active tab, classify URLs, show feature controls, send typed messages, poll progress, stop an archive, open options and copy text | Preserve no-tab and disabled states. Compare profile completion and stop, transcript copy and unavailable pages |
| Injected scripts | Emit classic scripts, walk the page DOM, access frames, restore event handlers and selection, collect resources | Capture fixtures, right-click restoration and reopening saved pages |
| Worker | Emit ES modules, register Chrome listeners synchronously in the suite alone, decode messages, preserve storage and permissions across suspension | Suite message contracts, worker restart, installed profile and thread tests |
| Dashboard | Handle large lists, focus, clipboard, durable queues and interrupted operations | ChatGPT browser suite with routed fixtures |

For the installed popup comparison, run `pnpm run build` for the X profile
fixtures and `pnpm run dist` for the worker and popup fixtures. Then run
`pnpm run test:browser extension-runtime.spec.ts installed-x-profile.spec.ts`
and `pnpm run test:browser:chatgpt -g 'the popup copies'`. These tests use fresh
profiles and local fixtures. They exercise the compiled labels, worker restart, synthetic IndexedDB seeding,
profile completion and stop, and transcript copy.

### Rules

- The TypeScript version is the reference until the XSH version gives the same result on
  the same recorded inputs, then the same change deletes it.
- Existing archives open unchanged. Flags, output and exit codes stay the same; each
  deliberate difference is written in the tool's README.
- Code needed by both the browser and a CLI may exist twice when both copies pass the
  same fixtures.
- `host-policy.json` names every remaining script outside XSH and its reason. CI rejects
  an unlisted file or a new `pending:` entry.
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
runs are tested only against replayed answers. Both `dl x download HANDLE` and `xsh/run x-profile/main.xsh HANDLE` run natively.

The [fleet scripting port](https://github.com/laputa-systems/stuff/blob/main/docs/roadmap.md#campaign-typescript-scripting-to-xsh)
keeps browser programs with their hosts. [x-profile](../x-profile/README.md) is the
port of the X profile archiver and the first one: `dl x download HANDLE` runs it,
and the TypeScript collector, thread backfill, database and page writers for the
CLI are gone. Extensions owns X requests, validation, storage, media and rendering.
[Shadowdriver](https://github.com/joshuarli/shadowdriver/blob/master/docs/roadmap.md#xsh-browser-callers)
owns generic browser operations. The terminal tools for bookmarks, likes and lists run in XSH.
The extension still renders its own profile page in TypeScript.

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
