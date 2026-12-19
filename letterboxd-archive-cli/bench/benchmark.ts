import { execSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import type { FilmMetadata } from "../../letterboxd-archive-core/src/model.ts";
import { openArchiveStore, archiveDatabasePath } from "../src/sqlite-store.ts";
import { generateFilms } from "./generate.ts";

function rssMiB(): number {
  return process.memoryUsage().rss / 1048576;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

interface SizeRow {
  readonly name: string;
  readonly allocated: number;
  readonly logical: number;
  readonly rows: number;
}

function dbstat(path: string): SizeRow[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    interface DbstatRow { name: string; allocated: number; logical: number; pages: number }
    const rows = db.prepare(
      `SELECT name, SUM(pgsize) AS allocated, SUM(payload) AS logical, COUNT(*) AS pages
       FROM dbstat GROUP BY name ORDER BY allocated DESC`,
    ).all() as DbstatRow[];
    const counts = new Map<string, number>();
    for (const table of ["films", "people", "roles", "genres", "themes", "studios", "countries", "languages", "release_types", "authors", "film_genres", "film_themes", "film_studios", "film_countries", "film_languages", "alternative_titles", "cast_members", "crew_members", "releases", "reviews", "scans", "scan_positions"]) {
      try {
        const row = db.prepare("SELECT count(*) AS n FROM " + table).get() as { n: number } | undefined;
        if (row !== undefined) counts.set(table, row.n);
      } catch { /* missing */ }
    }
    return rows.map((row) => ({ name: row.name, allocated: row.allocated, logical: row.logical, rows: counts.get(row.name) ?? 0 }));
  } finally { db.close(); }
}

export function runBenchmark(count: number, seed = 42): Record<string, unknown> {
  const root = mkdtempSync(join(tmpdir(), "letterboxd-bench-"));
  const path = archiveDatabasePath(root);
  const t0 = performance.now();
  const store = openArchiveStore(path);
  const batch: FilmMetadata[] = [];
  let peakRss = rssMiB();
  let saved = 0;
  for (const film of generateFilms({ count, seed })) {
    batch.push(film);
    if (batch.length >= 500) {
      store.saveFilms(batch);
      batch.length = 0;
      saved += 500;
    }
    peakRss = Math.max(peakRss, rssMiB());
  }
  if (batch.length > 0) { store.saveFilms(batch); saved += batch.length; }
  const elapsedMs = performance.now() - t0;
  peakRss = Math.max(peakRss, rssMiB());
  const dbSize = statSync(path).size;
  const walPath = path + "-wal";
  const walSize = existsSync(walPath) ? statSync(walPath).size : 0;
  const stats = dbstat(path);
  const totalAllocated = stats.reduce((sum, row) => sum + row.allocated, 0);
  const storeQueries = [
    { name: "film_by_id", sql: "SELECT * FROM films WHERE id = ?", args: [100_001] },
    { name: "film_by_slug", sql: "SELECT * FROM films WHERE slug = ?", args: ["silent-song-1999"] },
    { name: "film_by_imdb", sql: "SELECT * FROM films WHERE imdb_id = ?", args: ["tt0010001"] },
    { name: "film_by_tmdb", sql: "SELECT * FROM films WHERE tmdb_id = ?", args: [300_007] },
    { name: "genre_filmography", sql: "SELECT f.id, f.title FROM film_genres fg JOIN films f ON f.id = fg.film_id JOIN genres g ON g.id = fg.genre_id WHERE g.name = ? ORDER BY f.rating DESC LIMIT 20", args: ["Drama"] },
    { name: "person_filmography", sql: "SELECT f.id, f.title FROM cast_members c JOIN films f ON f.id = c.film_id JOIN people p ON p.id = c.person_id WHERE p.path = ? ORDER BY c.position LIMIT 20", args: ["/actor/ava-okafor/"] },
    { name: "year_genre_rating", sql: "SELECT f.id FROM films f JOIN film_genres fg ON fg.film_id = f.id JOIN genres g ON g.id = fg.genre_id WHERE f.year = ? AND g.name = ? AND f.rating >= ? LIMIT 20", args: [2000, "Drama", 4] },
    { name: "review_by_film", sql: "SELECT rank, author_id, rating_halves, like_count FROM reviews WHERE film_id = ? ORDER BY rank", args: [100_001] },
    { name: "count_by_genre", sql: "SELECT count(*) AS n FROM film_genres fg JOIN genres g ON g.id = fg.genre_id WHERE g.name = ?", args: ["Drama"] },
  ];
  const queryTimings: Record<string, { p50: number; p95: number; p99: number; plan: string }> = {};
  const db = new DatabaseSync(path, { readOnly: true });
  for (const query of storeQueries) {
    const times: number[] = [];
    for (let i = 0; i < 30; i++) {
      const start = performance.now();
      db.prepare(query.sql).all(...query.args);
      times.push(performance.now() - start);
    }
    const plan = db.prepare("EXPLAIN QUERY PLAN " + query.sql).all(...query.args)
      .map((row) => { const detail = (row as { detail?: unknown }).detail; return typeof detail === "string" ? detail : ""; })
      .join(" | ");
    queryTimings[query.name] = { p50: percentile(times, 50), p95: percentile(times, 95), p99: percentile(times, 99), plan };
  }
  const knownStart = performance.now();
  const known = store.knownReleaseDateByHref("https://letterboxd.com/film/silent-song-1999/");
  const knownMs = performance.now() - knownStart;
  store.close();
  db.close();
  const mainSize = statSync(path).size;
  const result: Record<string, unknown> = {
    films: saved,
    seed,
    revision: (() => { try { return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim(); } catch { return "unknown"; } })(),
    node: process.version,
    sqlite: (() => { const d = new DatabaseSync(":memory:"); const v = (d.prepare("SELECT sqlite_version() AS v").get() as { v: string }).v; d.close(); return v; })(),
    host: `${process.arch}/${process.platform}`,
    ingestMs: Math.round(elapsedMs),
    filmsPerSec: Math.round(saved / (elapsedMs / 1000)),
    peakRssMiB: Math.round(peakRss),
    mainBytes: mainSize,
    dbFileBytesBeforeCheckpoint: dbSize,
    walBytesBeforeCheckpoint: walSize,
    bytesPerFilm: Math.round(mainSize / Math.max(saved, 1)),
    knownReleaseDateMs: Math.round(knownMs),
    knownReleaseDateSample: known,
    components: stats,
    totalAllocated,
    queries: queryTimings,
  };
  rmSync(root, { recursive: true, force: true });
  return result;
}

if (process.argv[1]?.endsWith("benchmark.ts")) {
  const count = Number(process.argv[2] ?? "1000");
  const seed = Number(process.argv[3] ?? "42");
  console.log(JSON.stringify(runBenchmark(count, seed), null, 2));
}
