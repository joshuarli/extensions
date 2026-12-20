# Letterboxd pre-crawl readiness report

Status: **awaiting explicit owner authorization**. No crawl has been
resumed and no production archive has been modified. All numbers
below come from the deterministic offline generator
(`letterboxd-archive-cli/bench/generate.ts`, seed 42), not from a
live Letterboxd crawl.

## Storage density (matched generator, seed 42)

| Scale | v4 | v9 | Delta |
|---|---:|---:|---:|
| 10k films | 3,308 B/film | 2,480 B/film | −25.0% |
| 100k films | — | 2,347 B/film | −29.0% |
| 1M films | — | 2,335 B/film | −29.4% vs v4 |

Receipts: `docs/benchmarks/letterboxd-v9-10k.json`,
`docs/benchmarks/letterboxd-v9-100k.json`,
`docs/benchmarks/letterboxd-v9-1m.json`.

The −30% initial gate is **not met** at 100k (−29.0%). The remaining
levers were measured and rejected with numbers recorded in
`letterboxd-archive-cli/CAMPAIGN.md`: rating-distribution BLOB
packing (−19.7 B/film), alt-title dictionary (−7.0 B/film),
synopsis deflate (sacrifices SQL queryability), deflate level 1
(+7% review bytes). Extrapolating 2,347 B/film to a hypothetical
2M-film archive gives ~4.37 GiB, before backups, FTS indexes, and
working storage.

## Ingestion and memory

| Scale | Films/s | Peak RSS |
|---|---:|---:|
| 10k | 2,294 | 221 MiB |
| 100k | 1,048 | 222 MiB |
| 1M | 593 | 223 MiB |

RSS is flat from 10k to 1M (bounded LRU caches, point lookups).
Throughput degrades with index growth (2,294 → 593 films/s); the
crawl is rate-limited by the network policy, not the store.

## Query latency (warm, 100k)

Worst measured warm query p95: 12.8 ms at 100k (within the 20 ms
initial target). At 1M, indexed lookups stay sub-millisecond, but
`genre_filmography` rises to 130 ms p95 — a sort over ~250k
matching rows. This is a query-shape cost at scale, not an index
miss; denormalizing `rating` into `film_genres` was measured to
eliminate the sort at +71 B/film and rejected. FTS5 is built by
an explicit maintenance call (`rebuildFts()`), never on the
ingestion hot path.

## Schema and migration

Schema v9. Migrations v4→v5→v6→v7→v8→v9:

- Every migration stamps **its own** destination version inside its
  transaction.
- Dispatch is shape-driven: `schemaInvariantsHold()` verifies
  destination shapes on every open, so a database incorrectly
  stamped as the latest version is repaired, not trusted.
- v6→v7 (review blocks), v7→v8 (dictionary encoding), and v8→v9
  (release-note dictionary) stream in bounded batches; dictionaries
  are populated set-based inside SQLite.
- `reviews` metadata rows are canonicalized by `(rank, viewing_id)`;
  review bodies live in length-prefixed per-film blocks.
- Read APIs (`filmReviews`, `filmArtwork`, `filmReleases`,
  `filmCast`) reconstruct dictionary-encoded and factored fields.
- `VACUUM INTO` backup restores at 0.948× with `integrity_check` ok
  (measured on a 10k archive).

## Disk and backup budget

- Watchdog rotates a consistent online backup every two hours,
  skipping when free space is below 2× live DB + 256 MiB.
- `ops/drive-snapshot.sh` publishes immutable generations with
  SHA-256 manifests through `gdrive`; restore stages next to the
  destination, validates hash + integrity + film count, then
  publishes atomically. `test/drive-snapshot.test.ts` covers
  concurrent writes, interruption, compression, tampering and
  retention against a loopback Drive.
- The archive must live on a local filesystem with SQLite-safe
  semantics, never a cloud mount.

## Residual risks

1. The 1M-scale result is a single synthetic run; entity reuse and
   review availability in the real catalog differ from the generator.
2. Migration has been qualified against hand-built v4 fixtures and
   false-stamp simulations, not against the owner's real v4 archive.
   Take a verified backup before first v9 open.
3. Ingestion throughput (~1,000 films/s at 100k) is local-write
   throughput; the crawl is rate-limited by the network policy, not
   the store.

## Resume instructions (owner-gated)

1. Mount the archive volume locally; verify no crawl process runs.
2. Take a verified backup (`VACUUM INTO` or the watchdog backup).
3. Run `ops/supervised-crawl.sh` — v9 migration applies in one
   transaction and ingestion resumes from `scan_positions`.
4. Monitor `ops/crawl-watchdog.sh` events; it exits on stall,
   crash-loop, or completion.

Do not resume without explicit authorization.
