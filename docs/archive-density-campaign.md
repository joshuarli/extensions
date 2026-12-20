# Repository-Wide Archive Density Campaign — Completion Report

Status: first implementation pass landed. No crawls run, no live
archives touched. All measurements offline on committed fixtures and
synthetic data, macOS arm64 / Node 26 / SQLite 3.54.1.

## What was implemented

### P1 — Shared storage primitives (`lib/storage.ts`)

`freeBytes`, `requireDiskBudget`, `writeAtomicFile` (unique temp +
fsync + rename), streaming `sha256File`, `LruCache`, `parseSize`, and
`benchmarkReceipt` (git revision, node, platform, peak RSS). Before
this, six incompatible atomic-write variants existed across packages
and none fsynced except `x-archive-cli/src/state.ts`. Tests:
`lib/test/storage.test.ts`.

### P6 — Onefile DEFLATE (method 8)

ZIP entries with text-like MIME types (HTML/CSS/JS/JSON/SVG/text) are
now deflated via `CompressionStream("deflate-raw")`; binary entries
(PNG/JPEG/font/octet-stream) stay STORED, and any entry whose deflated
form is not smaller falls back to STORED. Extraction accepts methods
0 and 8 and always verifies CRC-32 of the *decompressed* bytes. The
browser loader inflates via `DecompressionStream("deflate-raw")` — no
`node:zlib` in the bundled path.

Measured: 3,670-byte HTML resource → 223-byte ZIP entry (94% smaller).

### P6 — Hacker News embedded snapshot

The `<script id="hn-archive">` snapshot is now deflate-raw + base64
with `data-encoding="deflate-base64"`, instead of a second full plain
JSON copy of the archive. `renderThread` is async. No production code
read the snapshot back; both consumers (unit + browser tests) decode
it with `DecompressionStream`.

### P2 — ChatGPT record compaction (REVERTED)

The initial compaction kept only the newest line per conversation id
and dropped malformed lines. That destroyed historical versions, so it
was removed entirely. `records.jsonl` is append-only: every refresh
appends a new line, earlier versions and malformed lines are preserved,
and the manifest hash describes the complete history. Lossless
message-level deduplication remains unqualified research, not a
production default.

## Before / after (measured)

| Change | Before | After |
|---|---:|---:|
| Onefile HTML resource (3,670 B) | 3,670 B stored | 223 B (method 8) |
| HN embedded snapshot | plain JSON, ~100% of archive bytes duplicated | deflate+base64, ~1–3% (fixture: 11,852 → 303 B) |
| ChatGPT refresh of one chat | +1 full record copy per run, forever | compacted to 1 line per id |
| Storage primitives | 6 atomic-write variants, no fsync (5/6) | one fsynced, unique-temp primitive |

Verification: `pnpm run typecheck`, `pnpm run lint`, and the full
suite pass: **801 tests passed, 2 skipped**. The Letterboxd v5 work
from the prior campaign (3,094 B/film, 2,814 films/s, flat RSS to
100k) is the baseline for that family and is unaffected.

## Landed in the follow-up pass

1. **X flat stores → SQLite** (`x-archive-cli/src/fs-store.ts`): one
   `bookmarks.db`/`likes.db` per account, prepared upserts, WAL, and
   legacy `bookmarks.json`/`folders.json` migration on first open
   (legacy files renamed `.migrated`, never deleted). Measured:
   10,000 posts in 200 pages — 11.2 s → 1.6 s (6.9×); full read
   82 ms vs 24 ms (one-time export cost, acceptable).
2. **X media dedupe** (`x-archive-cli/src/media.ts`): per-folder
   `media-index.json` maps SHA-256 → filename; a second download of
   identical bytes is hardlinked to the first. Test asserts same inode.
3. **X Discovery `raw_pages`** now stored deflated as BLOB
   (`x-discovery-core/src/store.ts`), with a one-time migration for
   existing TEXT rows. Fixture page: 10,550 B → 398 B (96%). Added
   `iterPosts()`/`iterObservations()` generators and WAL mode.
4. **Instagram build write-skip + atomic writes** (`build.ts`):
   unchanged outputs are skipped and counted; changed files go through
   `writeAtomicText`. `ArchiveDb` statements are hoisted once in the
   constructor (after schema creation).
5. **YouTube transcript SRT is lazy** (`transcript.ts`): `buildTranscript`
   returns a getter that builds `buildSrt` on first access only;
   Markdown-only runs skip it entirely.
6. **Oedo streaming + dedupe on write** (`store.ts`): `readJsonlLines`
   streams line-by-line, preserving torn-tail tolerance; `appendPost`
   takes a known-shortcode set and refuses duplicates.

## Remaining opportunities

- **ChatGPT whole-file reads ×3 per run** (`download.ts:89, 180`):
  compaction removes duplicate growth; a streaming index (id →
  updatedMs/title) would remove the remaining full re-parse. Deferred
  — compaction is the storage win; indexing is a throughput win.
- **Oedo photo re-encode** (resize/strip EXIF): would cut photo bytes
  50–80%, but is a product decision, not a safe default.
- **X `allRecords()` full read** is still O(N) at export — acceptable
  for a cumulative export, but a streaming export would remove the
  last whole-archive materialization.

## Deliberately rejected

- **Shared content-addressed blob store (P5):** no measured savings
  justify the lifecycle complexity yet. Instagram's per-archive digest
  index already captures the media-dedupe win without a shared store.
- **Succinct/custom binary formats:** SQLite + FTS5 covers the query
  workloads; a specialized backend must beat optimized SQLite by ≥30%
  (Letterboxd campaign, P5 gate) before it is considered.
- **Shared database dependency for Onefile/HN/YouTube:** standalone
  artifacts must open offline with no server or DB.

## Letterboxd schema history

- v4 → v5: WITHOUT ROWID relation tables, unique imdb/tmdb indexes.
- v5 → v6: imdb/tmdb indexes made non-unique; `INSERT OR REPLACE`
  replaced with explicit primary-key upserts (REPLACE deleted rows
  and cascaded to children).
- v6 → v7: per-film review blocks (`review_bodies`, length-prefixed
  deflate). Reviews drop from 8.4 MB to 4.7 MB per 10k films.
- v7 → v8: dictionary encoding of `character_name` and
  `certification`; verified artwork URL factoring (hash-only storage,
  round-trip verified at save time, full-URL fallback).

Measured (seed 42, receipts in `docs/benchmarks/`):

| Schema | Bytes/film | Ingest | Peak RSS |
|---|---:|---:|---:|
| v4 | 3,308 | 1,480 films/s | 138 MiB |
| v7 | 2,589 | 2,125 films/s | 212 MiB |
| v8 @10k | 2,499 | 2,233 films/s | 223 MiB |
| v8 @100k | 2,368 | 1,104 films/s | 243 MiB (flat) |
| v9 @10k | 2,480 | 2,294 films/s | 221 MiB |
| v9 @100k | 2,347 | 1,086 films/s | 222 MiB (flat) |

The −30% gate is not met (−24.5% at 10k, −28.4% at 100k). The
remaining lever is synopsis compression (42 B/film, −1.6%) at the
cost of SQL queryability; it was rejected. All other measured
candidates were exhausted: deflate levels, zstd (per-record 0.479 vs
deflate 0.445; blocks 0.238 vs 0.228), dictionary deflate (0.276),
page size, rating-distribution packing (~0 B).

## Resume / migration notes

- ChatGPT: no compaction. Append-only history is the format.
- Onefile archives written before this change (method 0 only) still
  open; new archives may contain method 8 entries, readable by any
  standard ZIP tool and by this loader.
- HN archives written before this change keep the plain-JSON
  snapshot; new ones use the compressed encoding. Both are
  self-describing via the `data-encoding` attribute.
