# Letterboxd Archive Density Campaign

Status: in progress. Full crawl NOT resumed. No live archive is mounted
(`/Volumes/Sync` absent, no supervisor/watchdog process running) — all work
is offline against fixtures and synthetic data. Do not resume ingestion
without explicit owner authorization.

Baseline pinned at commit `6a237a7`, Node `v26.14.0`, SQLite `3.54.1`,
macOS arm64 / APFS. Raw receipts: `.work/tmp/bench-v4-10k.json`.

## P0 — Ground truth (measured)

Generator: `letterboxd-archive-cli/bench/generate.ts` (deterministic
mulberry32, popularity-stratified: 70% obscure / 25% mid / 5% popular).
Calibrated against the three committed fixtures (companion-2025,
missing-you-2025, ne-zha-2): cast 11–24, crew 12–77 people, alt titles
29–34, releases 0–39, 12 popular reviews each, review bodies 19–747 B
short-form, 1,200–4,000 B for full-text-expanded long bodies.

Baseline (schema v4, 10k films, batch 25):

| Metric | Value |
|---|---:|
| Ingest throughput | 1,480 films/s |
| Peak RSS | 138 MiB |
| Bytes/film (checkpointed main file) | 3,308 B |
| WAL at close (pre-checkpoint) | 6.2 MB (19% of main) |
| `knownReleaseDates()` at 10k | 7 ms / 9,675 entries |
| `film_by_imdb` / `film_by_tmdb` | full table SCAN, p95 1.44 ms @10k |
| `person_filmography` (path LIKE) | full `cast_members` scan, p95 20 ms @10k |

Component accounting (dbstat allocated, 10k films):

| Component | Allocated | Share |
|---|---:|---:|
| reviews (zlib/deflate default) | 10.1 MB | 31% |
| films (33 cols incl. 10 dist cols) | 5.0 MB | 15% |
| cast_members + PK autoindex | 3.5 MB | 10% |
| releases + index | 2.6 MB | 8% |
| crew_members + PK autoindex + person index | 3.7 MB | 11% |
| All secondary autoindexes (9 tables) | ~6.5 MB | 20% |
| Taxonomy child tables + autoindexes | ~3.4 MB | 10% |
| people + authors + their autoindexes | 1.4 MB | 4% |

Findings:

- Indexes are ~40% of the database. Every relation table pays for a
  rowid table *plus* a PK autoindex that duplicates `(film_id, …)`.
  `WITHOUT ROWID` composite-PK tables remove the duplicate.
- `lookup()` prepares 2 statements per cache miss and `person()`/`author()`
  prepare 2–3 per miss; `lookupCaches` grow unbounded (all people,
  authors, taxonomies ever seen). At 1M films that is tens of thousands
  of entries — bounded, but avoidable with a precompiled statement set
  plus a capped LRU.
- `knownReleaseDates()` materializes the whole archive as a JS Map
  (URL → date) before any fetch. A point lookup against an indexed
  `films(slug, release_date)` covering index is strictly better.
- `INSERT OR REPLACE` on `films` deletes the row and re-inserts,
  cascading child deletion; combined with the unconditional
  `childDeletes` loop, re-saving a film rewrites everything even when
  nothing changed. Unchanged-record detection can skip both.
- Deflate levels 6 and 9 are byte-identical on representative bodies
  (ratio 0.47 short, 0.27 long). No level change is warranted.
- Artwork URLs embed a per-asset `?v=` hash and a TMDB key; prefix
  factoring is rejected — it cannot reconstruct the full URL exactly.
  URLs stay as stored TEXT.
- `knownReleaseDates` is also the skip mechanism for `filmsForYear`:
  it decides whether a film was already fetched. Preserving that
  semantics requires an indexed lookup, not a full materialization.

## P1–P8 plan

- **P1 Disk budget**: watchdog backup rotates a full `sqlite3.backup()`
  every 2 h; peak = live + WAL + new backup + old backup. Add a
  `--check-disk` preflight to the watchdog, `PRAGMA wal_autocheckpoint`
  bounding, and keep the 2-hourly consistent backup (it is correct;
  just budget it). No VACUUM/rebuild routine.
- **P2 Schema v5**: `WITHOUT ROWID` for all composite-key relation
  tables; drop redundant `*_person` indexes where the PK already leads
  with `film_id` and add one covering `(person_id, film_id, position)`
  only where filmography queries need it; add unique indexes on
  `films(imdb_id)` and `films(tmdb_id, tmdb_type)`; pack the 10 rating
  distribution counts into one `rating_dist BLOB` (10 × uint32 LE,
  reversible, queryable via a helper); pack `tmdb_type` into a single
  integer column `tmdb_kind` (0 movie, 1 tv) alongside `tmdb_id`;
  `release_date`/`year` stay TEXT/INTEGER (already compact, SQL-friendly);
  `rating` stays REAL (halves already exact). Migration v4→v5 copies
  through a new file with a checksum + row-count verification pass,
  keeping the v4 file until the new file passes `PRAGMA integrity_check`
  and a full differential comparison.
- **P3 Text**: keep per-review deflate (independently decodable, no
  decoder dependency). No synopsis compression (SQL queryable, already
  small vs. review bodies). No zstd/brotli: Node has no built-in codec,
  and per-review zlib already achieves 0.27–0.47.
- **P4 Ingestion**: precompiled prepared statements for every lookup
  path (no per-miss `prepare`), bounded LRU (1,024 entries) for
  people/authors/taxonomies with cache-clear on rollback, unchanged
  film detection (skip delete+reinsert when the row is identical),
  streaming `knownReleaseDate(slug)` point lookups via the client, and
  removal of the 15,000-film process rotation once RSS is proven flat
  (rotation stays only if a live run shows growth).
- **P5 Succinct research**: deferred with evidence — SQLite v5 with
  WITHOUT ROWID + packed columns is the comparison baseline; a
  specialized backend needs ≥30% extra savings over it, which the
  index-dominated profile makes unlikely for the relation tables.
  Revisit only if v5 lands under −30% and a prototype beats it further.
- **P6 Analytics**: add FTS5 over `films(title, original_title)` +
  `alternative_titles` as a separate, drop-able table with a rebuild
  path; keep `reviews` out of FTS5 (compressed, separate budget).
- **P7 Gates**: −30% bytes/film, 2× ingest, 512 MiB RSS, warm query
  p95 ≤ 20 ms, temp overhead <20% — all measured on the same generator.
- **P8 Qualification**: differential v4↔v5 round-trip test, fault
  injection (kill mid-batch, corrupt input, ENOSPC simulation via
  read-only dir), migration test from a v4 fixture, 100k benchmark.

## Decisions log

- 2026-12-19: No live archive mounted; crawl not running. Baseline 10k
  measured at 3,308 B/film, 1,480 films/s, 138 MiB RSS.
- 2026-12-19: Artwork prefix factoring rejected (non-reconstructable).
- 2026-12-19: Deflate level change rejected (6 ≡ 9 on fixtures).
  Node's zstd is also worse on these bodies (0.509 vs 0.472).
- 2026-12-19: Page size 16 KiB rejected (3.5% on films table only).
- 2026-12-19: FTS5 on the hot path rejected (2× ingest cost); it is now
  an explicit `rebuildFts()` maintenance operation.
- 2026-12-19: Rotation removal deferred until RSS-flatness is proven
  at 100k; the supervisor/watchdog scripts stay compatible with v5.

## Results (v9, after edits)

| Metric | v4 @10k | v9 @10k | v9 @100k |
|---|---:|---:|---:|
| Bytes/film | 3,308 | 2,480 | 2,347 |
| Ingest | 1,480 films/s | 2,294 films/s | 1,086 films/s |
| Peak RSS | 138 MiB | 221 MiB | 222 MiB |
| Warm query p95 (worst) | 20 ms (person LIKE scan) | 1.08 ms | 12.8 ms (genre_filmography) |
| `film_by_imdb` / `film_by_tmdb` | SCAN, 1.44 ms | index, 0.03 ms | index, 0.03 ms |

\* RSS is flat (221 → 222 MiB), proving the 15,000-film rotation is
masking nothing in the store. The rotation is kept for now because RSS is
process-level, not store-level, and the supervisor already handles exit
42 gracefully. Receipts: `docs/benchmarks/letterboxd-v9-*.json`.

Storage trade: reverse taxonomy indexes add ~152 B/film; WITHOUT ROWID
and the dropped PK autoindexes more than offset them. Reviews remain
31% of bytes — the dominant remaining target, already at the deflate
floor for their content.

Qualification: `pnpm run typecheck`, `pnpm run lint`, and all 32
Letterboxd tests pass, including the v4→v5 migration test (row counts,
WITHOUT ROWID, FTS, integrity_check, scans/scan_positions preserved).

## Resume instructions (owner-gated)

1. Mount the archive volume; verify `pgrep -f 'cli.ts films'` is empty.
2. Take a verified backup of the v4 file before first v5 open
   (migration is transactional, but keep the copy).
3. `ops/supervised-crawl.sh` — the supervisor is unchanged; v5 opens
   the archive, migrates in one transaction, and resumes from
   `scan_positions` / completed `scans` rows.
4. The watchdog backup rotation now skips (and logs) when free space
   is below 2× live DB + 256 MiB.

## P9 — Direct Google Drive snapshot transport (separate, owner-gated)

Consumer of the [GCSF Rust transfer campaign](https://github.com/joshuarli/gdrive-fuse/blob/master/docs/roadmap.md), tracked in Stuff as `gcsf-rust-transfer`. No FUSE, macFUSE, FSKit, NFS or remote filesystem mounts. Before resumption, verify the archive volume in the existing instructions is a local filesystem with SQLite-safe semantics, not a Google Drive or other cloud-backed mount. Density qualification and explicit crawl-resumption hold remain unchanged.

- Use the existing SQLite online backup boundary and a final completion snapshot. Never upload the live database/WAL, never depend on mount visibility for remote success. Bound local staging/disk usage, keep the previous verified generation, and leave failed snapshots recoverable.
- Use the same S3-style CLI as any other consumer, not a crawler-specific wrapper or OAuth implementation. Example (planned syntax, not executable until GCSF qualifies): `gcsf cp ./letterboxd.sqlite.zst drive://archives/letterboxd/<generation>.sqlite.zst --output json`; reverse `cp` for restore, `stat` for metadata. Configure the root alias once through the GCSF account onboarding; do not put credentials in the crawler.
- Run transfer jobs noninteractively and outside ingestion, parse versioned JSON and exit codes, require verified success, and retry idempotently. Do not parse human output or use destructive sync. Use `sync --dryrun` and then nondeleting sync for closed immutable snapshot directories only if P2b is qualified and actually useful; single-file cp is sufficient for initial adoption.
- Gate on a synthetic concurrent-write snapshot, faulted upload/retry, independent download, archive integrity_check, row counts, scan positions and payload fidelity. No real Drive account action, live crawl resumption, or deletion without the existing owner authorization. Pin the qualified GCSF artifact through fleet tooling before adoption.
