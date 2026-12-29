import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import type { RawBookmark } from "../../x-archive-core/src/parser.ts";
import { normalizedFields, restoreRawTweet, serializeRawTweet } from "../../x-archive-core/src/raw.ts";
import { mergeBookmark } from "../../x-archive-core/src/merge.ts";
import {
  ScanStateSchema,
  LikesScanStateSchema,
  type ScanState,
  type LikesScanState,
} from "../../x-archive-core/src/storage.ts";
import type {
  BookmarksStore,
  LikesStore,
} from "../../x-archive-core/src/collector.ts";
import { storeDir, withStoreLock } from "./state.ts";

const checkout = join(import.meta.dirname, "../..");

export function collectionDbPath(userId: string, kind: "bookmarks" | "likes"): string {
  return join(storeDir(userId), kind + ".db");
}

interface PreparedStatements {
  readonly get: ReturnType<DatabaseSync["prepare"]>;
  readonly upsert: ReturnType<DatabaseSync["prepare"]>;
  readonly all: ReturnType<DatabaseSync["prepare"]>;
  readonly folders: ReturnType<DatabaseSync["prepare"]>;
  readonly foldersAll: ReturnType<DatabaseSync["prepare"]>;
  readonly stateGet: ReturnType<DatabaseSync["prepare"]>;
  readonly stateSet: ReturnType<DatabaseSync["prepare"]>;
}

class SqliteCollectionStore {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  readonly statements: PreparedStatements;

  constructor(userId: string, kind: "bookmarks" | "likes") {
    this.dbPath = collectionDbPath(userId, kind);
    const init = spawnSync(join(checkout, "xsh/run"), [
      join(checkout, "x-archive/initialize.xsh"), dirname(this.dbPath), kind,
    ], { encoding: "utf8" });
    if (init.error) throw init.error;
    if (init.status !== 0) throw new Error(init.stderr.trim() || "Could not initialize " + kind + " archive.");
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA synchronous = NORMAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.statements = {
      get: this.db.prepare("SELECT json, raw_tweet FROM posts WHERE tweet_id = ?"),
      upsert: this.db.prepare(
        "INSERT INTO posts (tweet_id, json, raw_tweet, inserted) VALUES (?, ?, ?, ?)"
        + " ON CONFLICT(tweet_id) DO UPDATE SET json = excluded.json, raw_tweet = excluded.raw_tweet, inserted = posts.inserted",
      ),
      all: this.db.prepare("SELECT json, raw_tweet FROM posts ORDER BY inserted"),
      folders: this.db.prepare(
        "INSERT INTO folders (id, name, inserted) VALUES (?, ?, ?)"
        + " ON CONFLICT(id) DO UPDATE SET name = excluded.name, inserted = folders.inserted",
      ),
      foldersAll: this.db.prepare("SELECT id, name FROM folders ORDER BY inserted"),
      stateGet: this.db.prepare("SELECT json FROM scan_state WHERE key = 'scan'"),
      stateSet: this.db.prepare(
        "INSERT INTO scan_state (key, json) VALUES ('scan', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json",
      ),
    };
  }

  savePage(items: RawBookmark[], folderId?: string): void {
    if (items.length === 0) return;
    const nextInsert = this.db.prepare("SELECT COALESCE(MAX(inserted), -1) + 1 AS next FROM posts").get() as { next: number };
    let cursor = nextInsert.next;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const item of items) {
        const existingRow = this.statements.get.get(item.tweet_id) as { json: string; raw_tweet: string | null } | undefined;
        const existing = existingRow ? restoreRawTweet(JSON.parse(existingRow.json), existingRow.raw_tweet) : undefined;
        const merged = mergeBookmark(existing, item, folderId);
        this.statements.upsert.run(merged.tweet_id, JSON.stringify(normalizedFields(merged)), serializeRawTweet(merged), existingRow === undefined ? cursor++ : -1);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* primary error wins */ }
      throw error;
    }
  }

  saveFolders(folders: ReadonlyArray<{ id: string; name: string }>): void {
    if (folders.length === 0) return;
    const nextInsert = this.db.prepare("SELECT COALESCE(MAX(inserted), -1) + 1 AS next FROM folders").get() as { next: number };
    let cursor = nextInsert.next;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const folder of folders) {
        const existing = this.db.prepare("SELECT 1 AS present FROM folders WHERE id = ?").get(folder.id);
        this.statements.folders.run(folder.id, folder.name, existing === undefined ? cursor++ : -1);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* primary error wins */ }
      throw error;
    }
  }

  allRecords(): unknown[] {
    const rows = this.statements.all.all() as Array<{ json: string; raw_tweet: string | null }>;
    return rows.map((row) => restoreRawTweet(JSON.parse(row.json), row.raw_tweet));
  }

  allFolders(): Array<{ id: string; name: string }> {
    const rows = this.statements.foldersAll.all() as Array<{ id: string; name: string }>;
    return rows.map((row) => ({ id: row.id, name: row.name }));
  }

  close(): void {
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    this.db.close();
  }
}

export class FsBookmarksStore implements BookmarksStore {
  private readonly inner: SqliteCollectionStore;
  private readonly lockPath: string;

  constructor(userId: string) {
    this.inner = new SqliteCollectionStore(userId, "bookmarks");
    this.lockPath = join(dirname(this.inner.dbPath), "bookmarks.db.lock");
  }

  async savePage(items: RawBookmark[], folderId?: string): Promise<void> {
    if (items.length === 0) return;
    await withStoreLock(this.lockPath, async () => { this.inner.savePage(items, folderId); });
  }

  async saveFolders(folders: ReadonlyArray<{ id: string; name: string }>): Promise<void> {
    await withStoreLock(this.lockPath, async () => { this.inner.saveFolders(folders); });
  }

  async loadState(): Promise<ScanState | null> {
    const row = this.inner.statements.stateGet.get() as { json: string } | undefined;
    if (!row) return null;
    try {
      return Schema.decodeUnknownSync(ScanStateSchema)(JSON.parse(row.json));
    } catch {
      return null;
    }
  }

  async saveState(state: ScanState): Promise<void> {
    await withStoreLock(this.lockPath, async () => {
      this.inner.statements.stateSet.run(JSON.stringify(Schema.decodeUnknownSync(ScanStateSchema)(state)));
    });
  }

  async allRecords(): Promise<unknown[]> {
    return this.inner.allRecords();
  }

  async allFolders(): Promise<unknown[]> {
    return this.inner.allFolders();
  }

  close(): void {
    this.inner.close();
  }
}

export class FsLikesStore implements LikesStore {
  private readonly inner: SqliteCollectionStore;
  private readonly lockPath: string;

  constructor(userId: string) {
    this.inner = new SqliteCollectionStore(userId, "likes");
    this.lockPath = join(dirname(this.inner.dbPath), "likes.db.lock");
  }

  async savePage(items: RawBookmark[]): Promise<void> {
    if (items.length === 0) return;
    await withStoreLock(this.lockPath, async () => { this.inner.savePage(items); });
  }

  async loadState(): Promise<LikesScanState | null> {
    const row = this.inner.statements.stateGet.get() as { json: string } | undefined;
    if (!row) return null;
    try {
      return Schema.decodeUnknownSync(LikesScanStateSchema)(JSON.parse(row.json));
    } catch {
      return null;
    }
  }

  async saveState(state: LikesScanState): Promise<void> {
    await withStoreLock(this.lockPath, async () => {
      this.inner.statements.stateSet.run(JSON.stringify(Schema.decodeUnknownSync(LikesScanStateSchema)(state)));
    });
  }

  async allRecords(): Promise<unknown[]> {
    return this.inner.allRecords();
  }

  close(): void {
    this.inner.close();
  }
}
