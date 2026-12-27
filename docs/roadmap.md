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

## Campaign: terminal tools to XSH (approved 2026-12-26)

### Goal and state

Move the tools that only run in a terminal from TypeScript to XSH, with
[Shadowdriver](https://github.com/joshuarli/shadowdriver/blob/master/docs/roadmap.md#campaign-retire-python)
as their browser. All slices are done. T1 to T3 have not run against
their live sites: the first live run of each is the owner's.

Apple Notes stays in TypeScript, decided 2026-12-26. It sends notes through
`tansu-core`, which the extension also uses, it needs an HTML parser that XSH does
not have, and a person runs it once. A port would add a second copy of the Tansu
client and Markdown rules.

The browser extension stays in TypeScript, because Chromium runs JavaScript. So do
the cores it shares with a CLI (X, ChatGPT, Onefile, YouTube, Tansu, Hacker News):
porting one of those CLIs would leave two copies of the site logic to maintain.
X discovery stays for the same reason, since `x-client-core` imports its parser.

The repository scripts stay too. `bench-budget`, `bench-process` and `rebuild-queue`
are imported by TypeScript scripts that need Vite or Playwright, and `generate-assets`
is one step of the Node build, which runs in CI without XSH.

### Slices

| Slice | Scope | State |
| --- | --- | --- |
| T1 | Letterboxd: [letterboxd/](../letterboxd/README.md) | Done |
| T2 | Instagram: [instagram/](../instagram/README.md) | Done |
| T3 | Oedo: [oedo-researcher/](../oedo-researcher/README.md), which imports the Instagram archiver's modules | Done |

### Rules

- One tool per slice. The TypeScript version is the reference until the XSH version
  gives the same result on the same saved inputs, then the same change deletes it.
- Existing archives open unchanged. Flags, output and exit codes stay the same; each
  deliberate difference is written in the tool's README.
- `pnpm dl` stays the entry point and starts the XSH program, as it does for X.
- Generic browser operations go to Shadowdriver; site logic stays here.
- Shared XSH code moves to a common module when the second tool needs it.

## XSH profile archive

**Handoff, December 27, 2026. Next: finish the historical search below.** The code is
cut over and pushed. The first month searches ran on the owner's own account and were
followed by X's bot check and an account block, so live X work uses only the test account
the owner signed in to the browser on CDP port 9222.

Before each live run, check without loading a page that the browser is still on the test
account: the `twid` cookie for x.com (CDP `Storage.getCookies`) must match
`viewer_user_id` in the `meta` table of the archive's `archive.db`. That row holds the
last account used, which is the test account. If they differ, stop and ask the owner.
Keep both IDs out of Git. If X shows a bot check, stop and tell the owner; do not work
around it.

The archive is `~/.local/share/dl/x/geoffreyhuntley`, private and outside Git. A copy of
its database from before the live runs is
`~/.local/share/dl/geoffreyhuntley-archive-20261227.db`; delete it when the archive is
accepted. State after the last run, which was stopped with one Ctrl-C, exported and
exited 130:

- 15,890 posts and 11,032 context posts. All three feeds were read to their end, and no
  reply lookup is outstanding: 682 parents are gone from X.
- 50 of 55 searched periods ended. They matched 3,364 posts, of which the feeds had
  missed one. Nothing before 2021 was new.
- X returns one empty page without an end marker for 2018-04, 2018-07, 2022-02, 2023-01
  and 2023-02. The two 2023 months did so in every run, on both accounts. January 2023
  has one saved post that the search does not return.
- In the last run that finished its media, 7 files were unavailable (HTTP 403 or 503)
  and 212 were over the 16 MB default limit.

To finish:

1. Search 2008-05 to 2017-12, from the repository root:
   `xsh/run x-profile/main.xsh geoffreyhuntley --history 2008-05..2017-12 --single-file`.
   It waits a minute before each search and takes each quiet year as one search. A year
   that X cuts short falls back to its months, which took over 30 minutes for 2018. A
   run stops after six hours; repeat the command to continue.
2. Retry the five open periods once more at most, then record them as a limit of X's
   search. The [completeness table](../x-profile/README.md#is-an-archive-complete)
   expects `ended` to equal `periods`, so state the exception there.
3. Open `archive.html` and `geoffreyhuntley.html` in Chromium with the
   [Shadowdriver example](https://github.com/joshuarli/shadowdriver/blob/master/examples/evaluate.xsh).
   The export made before the live runs had about 26,900 posts on each page, no broken
   picture and no outside request, but only 10 to 13 pictures were sampled. Sample the
   `img` elements themselves on the final files.
4. Replace this handoff with the result.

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
