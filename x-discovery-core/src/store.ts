import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateSync, inflateSync } from "node:zlib";
import { Schema } from "effect";
import type { PageCommit } from "./collector.ts";
import { FeedSchema, type Feed, type FeedObservation, type ObservationRun } from "./observation.ts";
import { DiscoveredPostSchema, type DiscoveredPost } from "./post.ts";

const LEASE_MS = 10 * 60 * 1000;

function compressJson(value: unknown): Uint8Array {
  return deflateSync(JSON.stringify(value));
}

/** Pack several page JSON strings into one deflated, length-prefixed block. */
export function packPageBlock(pages: readonly string[]): Uint8Array {
  const parts: Buffer[] = [];
  const count = Buffer.alloc(4);
  count.writeUInt32LE(pages.length);
  parts.push(count);
  for (const page of pages) {
    const bytes = Buffer.from(page, "utf8");
    const length = Buffer.alloc(4);
    length.writeUInt32LE(bytes.length);
    parts.push(length, bytes);
  }
  return deflateSync(Buffer.concat(parts));
}

/** Unpack a block produced by {@link packPageBlock}, in page order. */
export function unpackPageBlock(block: Uint8Array): string[] {
  const bytes = Buffer.from(inflateSync(block));
  const count = bytes.readUInt32LE(0);
  const pages: string[] = [];
  let offset = 4;
  for (let index = 0; index < count; index++) {
    if (offset + 4 > bytes.length) throw new Error("Truncated page block");
    const length = bytes.readUInt32LE(offset);
    offset += 4;
    if (offset + length > bytes.length) throw new Error("Truncated page in block");
    pages.push(bytes.subarray(offset, offset + length).toString("utf8"));
    offset += length;
  }
  return pages;
}

export interface PageBlockEntry {
  page: number;
  json: string;
}

/**
 * Pack up to `blockSize` numbered pages into one independently
 * decodable block. The header stores each page number so a block
 * can be unpacked without consulting any other state.
 */
export function packNumberedPageBlock(entries: readonly PageBlockEntry[], blockSize: number): Uint8Array {
  const chunk = entries.slice(0, blockSize);
  const parts: Buffer[] = [];
  const header = Buffer.alloc(4);
  header.writeUInt32LE(chunk.length);
  parts.push(header);
  for (const entry of chunk) {
    const bytes = Buffer.from(entry.json, "utf8");
    const meta = Buffer.alloc(8);
    meta.writeUInt32LE(entry.page, 0);
    meta.writeUInt32LE(bytes.length, 4);
    parts.push(meta, bytes);
  }
  return deflateSync(Buffer.concat(parts));
}

/** Unpack a block produced by {@link packNumberedPageBlock}. */
export function unpackNumberedPageBlock(block: Uint8Array): PageBlockEntry[] {
  const bytes = Buffer.from(inflateSync(block));
  const count = bytes.readUInt32LE(0);
  const entries: PageBlockEntry[] = [];
  let offset = 4;
  for (let index = 0; index < count; index++) {
    if (offset + 8 > bytes.length) throw new Error("Truncated numbered page block");
    const page = bytes.readUInt32LE(offset);
    const length = bytes.readUInt32LE(offset + 4);
    offset += 8;
    if (offset + length > bytes.length) throw new Error("Truncated page in numbered block");
    entries.push({ page, json: bytes.subarray(offset, offset + length).toString("utf8") });
    offset += length;
  }
  return entries;
}

function decompressJson(bytes: Uint8Array): unknown {
  return JSON.parse(inflateSync(bytes).toString("utf8"));
}

export function contentHash(post: DiscoveredPost): string {
  const normalized = JSON.stringify([
    post.author_id,
    post.author_handle,
    post.full_text,
    post.urls.map((link) => link.url),
    post.relationship?.kind ?? "original",
  ]);
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

export interface CommitPageInput extends PageCommit {
  runId: string;
  accountId: string;
  feed: Feed;
}

export class DiscoveryStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = NORMAL");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS runs ("
      + "  run_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, feed TEXT NOT NULL,"
      + "  started_at TEXT NOT NULL, ended_at TEXT, stop_reason TEXT, budget_pages INTEGER NOT NULL"
      + ");"
      + "CREATE TABLE IF NOT EXISTS posts ("
      + "  tweet_id TEXT NOT NULL, hash TEXT NOT NULL, json TEXT NOT NULL, observed_at TEXT NOT NULL,"
      + "  PRIMARY KEY (tweet_id, hash)"
      + ");"
      + "CREATE TABLE IF NOT EXISTS observations ("
      + "  run_id TEXT NOT NULL, page INTEGER NOT NULL, entry_id TEXT NOT NULL, position INTEGER NOT NULL,"
      + "  tweet_id TEXT, author_id TEXT, author_handle TEXT, relationship TEXT NOT NULL, observed_at TEXT NOT NULL,"
      + "  PRIMARY KEY (run_id, page, entry_id)"
      + ");"
      + "CREATE TABLE IF NOT EXISTS checkpoints ("
      + "  run_id TEXT PRIMARY KEY, cursor TEXT"
      + ");"
      +       "CREATE TABLE IF NOT EXISTS raw_pages ("
      + "  run_id TEXT NOT NULL, page INTEGER NOT NULL, json BLOB NOT NULL,"
      + "  PRIMARY KEY (run_id, page)"
      + ");"
      + "CREATE TABLE IF NOT EXISTS page_accounting ("
      + "  run_id TEXT NOT NULL, page INTEGER NOT NULL, json TEXT NOT NULL,"
      + "  PRIMARY KEY (run_id, page)"
      + ");"
      +       "CREATE TABLE IF NOT EXISTS page_failures ("
      + "  run_id TEXT NOT NULL, page INTEGER NOT NULL, detail TEXT NOT NULL, json BLOB NOT NULL,"
      + "  PRIMARY KEY (run_id, page)"
      + ");"
      + "CREATE TABLE IF NOT EXISTS derivations ("
      + "  input_hash TEXT NOT NULL, version TEXT NOT NULL, json TEXT NOT NULL, created_at TEXT NOT NULL,"
      + "  PRIMARY KEY (input_hash, version)"
      + ");"
      + "CREATE TABLE IF NOT EXISTS job_locks ("
      + "  account_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, acquired_at TEXT NOT NULL"
      + ");",
    );
    this.migrateObservations();
    this.migrateRawPages();
  }

  private migrateRawPages(): void {
    const compressed = () => {
      const columns = this.db.prepare("PRAGMA table_info(raw_pages)").all() as Array<{ name: string; type: string }>;
      return columns.some((column) => column.name === "json" && column.type.toUpperCase() === "BLOB");
    };
    if (compressed()) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (compressed()) {
        this.db.exec("COMMIT");
        return;
      }
      const rows = this.db.prepare("SELECT run_id, page, json FROM raw_pages").all() as Array<{ run_id: string; page: number; json: string | Uint8Array }>;
      this.db.exec("ALTER TABLE raw_pages RENAME TO raw_pages_legacy");
      this.db.exec("CREATE TABLE raw_pages (run_id TEXT NOT NULL, page INTEGER NOT NULL, json BLOB NOT NULL, PRIMARY KEY (run_id, page))");
      const insert = this.db.prepare("INSERT INTO raw_pages (run_id, page, json) VALUES (?, ?, ?)");
      for (const row of rows) insert.run(row.run_id, row.page, typeof row.json === "string" ? deflateSync(row.json) : row.json);
      this.db.exec("DROP TABLE raw_pages_legacy");
      this.db.exec("COMMIT");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* primary error wins */ }
      throw error;
    }
  }

  private migrateObservations(): void {
    const columns = this.db.prepare("PRAGMA table_info(observations)").all() as Array<{ name: string }>;
    if (columns.some((column) => column.name === "page")) return;
    this.db.exec("BEGIN");
    try {
      this.db.exec(
        "CREATE TABLE observations_new ("
        + "  run_id TEXT NOT NULL, page INTEGER NOT NULL, entry_id TEXT NOT NULL, position INTEGER NOT NULL,"
        + "  tweet_id TEXT, author_id TEXT, author_handle TEXT, relationship TEXT NOT NULL, observed_at TEXT NOT NULL,"
        + "  PRIMARY KEY (run_id, page, entry_id)"
        + ");"
        + "INSERT INTO observations_new (run_id, page, entry_id, position, tweet_id, author_id, author_handle, relationship, observed_at)"
        + " SELECT run_id, 0, entry_id, position, tweet_id, author_id, author_handle, relationship, observed_at FROM observations;"
        + "DROP TABLE observations;"
        + "ALTER TABLE observations_new RENAME TO observations;",
      );
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* The migration failure is the primary error. */
      }
      throw error;
    }
  }

  private assertLease(accountId: string, runId: string, feed: Feed, at: Date = new Date()): void {
    if (feed !== "home-for-you" && feed !== "home-following") return;
    const row = this.db.prepare("SELECT run_id, acquired_at FROM job_locks WHERE account_id = ?").get(accountId) as
      | { run_id: string; acquired_at: string } | undefined;
    if (!row) return;
    if (row.run_id !== runId) {
      throw new Error("The discovery lease for this account was taken over by another run; stopping this run.");
    }
    const acquired = Date.parse(row.acquired_at);
    if (!Number.isFinite(acquired) || at.getTime() - acquired >= LEASE_MS) {
      throw new Error("The discovery lease expired before this write; stopping this run.");
    }
  }

  renewJobLock(accountId: string, runId: string, at: string = new Date().toISOString()): void {
    const changed = this.db.prepare(
      "UPDATE job_locks SET acquired_at = ? WHERE account_id = ? AND run_id = ?",
    ).run(at, accountId, runId);
    if (changed.changes !== 1) throw new Error("The discovery lease was lost; stopping this run.");
  }

  acquireJobLock(accountId: string, runId: string, at: string = new Date().toISOString()): boolean {
    const now = Date.parse(at);
    if (!Number.isFinite(now)) throw new Error("Invalid lease clock.");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db.prepare(
        "SELECT run_id, acquired_at FROM job_locks WHERE account_id = ?",
      ).get(accountId) as { run_id: string; acquired_at: string } | undefined;
      if (existing && now - Date.parse(existing.acquired_at) < LEASE_MS) {
        this.db.exec("ROLLBACK");
        return false;
      }
      if (existing) {
        const released = this.db.prepare(
          "DELETE FROM job_locks WHERE account_id = ? AND run_id = ?",
        ).run(accountId, existing.run_id);
        if (released.changes !== 1) {
          this.db.exec("ROLLBACK");
          return false;
        }
      }
      const claimed = this.db.prepare(
        "INSERT OR IGNORE INTO job_locks (account_id, run_id, acquired_at) VALUES (?, ?, ?)",
      ).run(accountId, runId, at);
      this.db.exec("COMMIT");
      return claimed.changes === 1;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  releaseJobLock(accountId: string, runId: string): void {
    this.db.prepare("DELETE FROM job_locks WHERE account_id = ? AND run_id = ?").run(accountId, runId);
  }

  beginRun(run: ObservationRun): void {
    Schema.decodeUnknownSync(FeedSchema)(run.feed);
    this.db.exec("BEGIN");
    try {
      this.db.prepare(
        "INSERT INTO runs (run_id, account_id, feed, started_at, ended_at, stop_reason, budget_pages)"
        + " VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(run.runId, run.accountId, run.feed, run.startedAt, run.endedAt, run.stopReason, run.budgetPages);
      this.db.prepare("INSERT OR IGNORE INTO checkpoints (run_id, cursor) VALUES (?, NULL)").run(run.runId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  finishRun(runId: string, stopReason: string, at: string = new Date().toISOString()): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const run = this.db.prepare("SELECT account_id, feed FROM runs WHERE run_id = ?").get(runId) as
        | { account_id: string; feed: Feed } | undefined;
      if (run) this.assertLease(run["account_id"], runId, run["feed"]);
      this.db.prepare("UPDATE runs SET ended_at = ?, stop_reason = ? WHERE run_id = ?").run(at, stopReason, runId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  commitPage(input: CommitPageInput): void {
    const insertPost = this.db.prepare(
      "INSERT OR IGNORE INTO posts (tweet_id, hash, json, observed_at) VALUES (?, ?, ?, ?)",
    );
    const insertObservation = this.db.prepare(
      "INSERT OR IGNORE INTO observations (run_id, page, entry_id, position, tweet_id, author_id, author_handle, relationship, observed_at)"
      + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const run = this.db.prepare("SELECT account_id, feed FROM runs WHERE run_id = ?").get(input.runId) as
        | { account_id: string; feed: Feed } | undefined;
      const feed = run?.feed ?? input.feed;
      this.assertLease(run?.account_id ?? input.accountId, input.runId, feed);
      this.db.prepare("INSERT OR REPLACE INTO raw_pages (run_id, page, json) VALUES (?, ?, ?)")
        .run(input.runId, input.page, compressJson(input.data));
      this.db.prepare("INSERT OR REPLACE INTO page_accounting (run_id, page, json) VALUES (?, ?, ?)")
        .run(input.runId, input.page, JSON.stringify(input.accounting));
      input.posts.forEach((post, index) => {
        insertPost.run(post.tweet_id, contentHash(post), JSON.stringify({ ...post, feed }), post.observed_at);
        insertObservation.run(
          input.runId,
          input.page,
          post.entry_id ?? "tweet-" + post.tweet_id,
          index,
          post.tweet_id,
          post.author_id,
          post.author_handle,
          post.relationship?.kind ?? "original",
          post.observed_at,
        );
      });
      this.db.prepare("UPDATE checkpoints SET cursor = ? WHERE run_id = ?").run(input.cursor, input.runId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  saveFailure(runId: string, page: number, data: unknown, detail: string): void {
    const json = compressJson(data);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const run = this.db.prepare("SELECT account_id, feed FROM runs WHERE run_id = ?").get(runId) as
        | { account_id: string; feed: Feed } | undefined;
      if (run) this.assertLease(run["account_id"], runId, run["feed"]);
      this.db.prepare("INSERT OR REPLACE INTO raw_pages (run_id, page, json) VALUES (?, ?, ?)")
        .run(runId, page, json);
      this.db.prepare("INSERT OR REPLACE INTO page_failures (run_id, page, detail, json) VALUES (?, ?, ?, ?)")
        .run(runId, page, detail, json);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  failures(runId: string): Array<{ page: number; detail: string }> {
    const rows = this.db.prepare("SELECT page, detail FROM page_failures WHERE run_id = ? ORDER BY page")
      .all(runId) as Array<Record<string, unknown>>;
    return rows.map((row) => ({ page: Number(row["page"]), detail: String(row["detail"]) }));
  }

  readCheckpoint(runId: string): string | null {
    const row = this.db.prepare("SELECT cursor FROM checkpoints WHERE run_id = ?").get(runId) as
      | { cursor: string | null } | undefined;
    return row?.cursor ?? null;
  }

  *iterPosts(): Generator<DiscoveredPost> {
    const seen = new Set<string>();
    for (const row of this.db.prepare("SELECT json FROM posts ORDER BY observed_at DESC").iterate() as Iterable<{ json: string }>) {
      const post = Schema.decodeUnknownSync(DiscoveredPostSchema)(JSON.parse(row.json));
      if (seen.has(post.tweet_id)) continue;
      seen.add(post.tweet_id);
      yield post;
    }
  }

  allPosts(): DiscoveredPost[] {
    return [...this.iterPosts()];
  }

  *iterObservations(runId: string): Generator<FeedObservation> {
    for (const row of this.db.prepare(
      "SELECT run_id, page, entry_id, position, tweet_id, author_id, author_handle, relationship, observed_at"
      + " FROM observations WHERE run_id = ? ORDER BY page, position",
    ).iterate(runId) as Iterable<Record<string, unknown>>) {
      yield {
        runId: String(row["run_id"]),
        page: Number(row["page"]),
        entryId: String(row["entry_id"]),
        position: Number(row["position"]),
        tweetId: row["tweet_id"] === null ? null : String(row["tweet_id"]),
        authorId: row["author_id"] === null ? null : String(row["author_id"]),
        authorHandle: row["author_handle"] === null ? null : String(row["author_handle"]),
        relationship: String(row["relationship"]),
        observedAt: String(row["observed_at"]),
      };
    }
  }

  observations(runId: string): FeedObservation[] {
    return [...this.iterObservations(runId)];
  }

  runs(accountId?: string): ObservationRun[] {
    const rows = accountId === undefined
      ? this.db.prepare("SELECT * FROM runs ORDER BY started_at DESC").all()
      : this.db.prepare("SELECT * FROM runs WHERE account_id = ? ORDER BY started_at DESC").all(accountId);
    return (rows as Array<Record<string, unknown>>).map((row) => ({
      runId: String(row["run_id"]),
      accountId: String(row["account_id"]),
      feed: Schema.decodeUnknownSync(FeedSchema)(row["feed"]),
      startedAt: String(row["started_at"]),
      endedAt: row["ended_at"] === null || row["ended_at"] === undefined ? null : String(row["ended_at"]),
      stopReason: row["stop_reason"] === null || row["stop_reason"] === undefined ? null : String(row["stop_reason"]),
      budgetPages: Number(row["budget_pages"]),
    }));
  }

  accounting(runId: string, page: number): unknown {
    const row = this.db.prepare("SELECT json FROM page_accounting WHERE run_id = ? AND page = ?")
      .get(runId, page) as { json: string } | undefined;
    return row ? JSON.parse(row.json) : null;
  }

  rawPage(runId: string, page: number): unknown {
    const row = this.db.prepare("SELECT json FROM raw_pages WHERE run_id = ? AND page = ?")
      .get(runId, page) as { json: Uint8Array } | undefined;
    if (row) {
      try {
        return decompressJson(row.json);
      } catch {
        return JSON.parse(row.json as unknown as string);
      }
    }
    return this.compactedPage(runId, page);
  }

  /**
   * Pack a completed run's pages into bounded, independently decodable
   * blocks (32 pages each) carrying page numbers. Every block is
   * verified by unpacking it back before anything is committed; only
   * then, in the same transaction, are the per-page `raw_pages` rows
   * dropped. Returns the number of pages compacted (0 when empty).
   */
  compactRunPages(runId: string, blockSize = 32): number {
    const rows = this.db.prepare("SELECT page, json FROM raw_pages WHERE run_id = ? ORDER BY page").all(runId) as Array<{ page: number; json: Uint8Array }>;
    if (rows.length === 0) return 0;
    const entries: PageBlockEntry[] = rows.map((row) => ({ page: row.page, json: inflateSync(row.json).toString("utf8") }));
    const blocks: Uint8Array[] = [];
    for (let offset = 0; offset < entries.length; offset += blockSize) {
      const block = packNumberedPageBlock(entries.slice(offset, offset + blockSize), blockSize);
      const roundTrip = unpackNumberedPageBlock(block);
      if (roundTrip.length !== entries.slice(offset, offset + blockSize).length
        || roundTrip.some((entry, index) => entry.page !== entries[offset + index]!.page || entry.json !== entries[offset + index]!.json)) {
        throw new Error("Page block round-trip verification failed for run " + runId);
      }
      blocks.push(block);
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec("CREATE TABLE IF NOT EXISTS raw_page_blocks ("
        + "run_id TEXT NOT NULL, block_index INTEGER NOT NULL, pages BLOB NOT NULL,"
        + "page_count INTEGER NOT NULL, PRIMARY KEY (run_id, block_index)"
        + ")");
      const insert = this.db.prepare("INSERT OR REPLACE INTO raw_page_blocks (run_id, block_index, pages, page_count) VALUES (?, ?, ?, ?)");
      blocks.forEach((block, index) => insert.run(runId, index, block, Math.min(blockSize, entries.length - index * blockSize)));
      this.db.prepare("DELETE FROM raw_pages WHERE run_id = ?").run(runId);
      this.db.exec("COMMIT");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* primary error wins */ }
      throw error;
    }
    return rows.length;
  }

  /** Read a compacted page by number from its bounded block, or null. */
  compactedPage(runId: string, page: number): unknown {
    const rows = this.db.prepare("SELECT block_index, pages FROM raw_page_blocks WHERE run_id = ? ORDER BY block_index").all(runId) as Array<{ block_index: number; pages: Uint8Array }>;
    for (const row of rows) {
      for (const entry of unpackNumberedPageBlock(row.pages)) {
        if (entry.page === page) return JSON.parse(entry.json);
      }
    }
    return null;
  }

  saveDerivation(inputHash: string, version: string, result: unknown, at: string = new Date().toISOString()): void {
    this.db.prepare(
      "INSERT OR REPLACE INTO derivations (input_hash, version, json, created_at) VALUES (?, ?, ?, ?)",
    ).run(inputHash, version, JSON.stringify(result), at);
  }

  derivation(inputHash: string, version: string): unknown {
    const row = this.db.prepare(
      "SELECT json FROM derivations WHERE input_hash = ? AND version = ?",
    ).get(inputHash, version) as { json: string } | undefined;
    return row ? JSON.parse(row.json) : null;
  }

  close(): void {
    this.db.close();
  }
}
