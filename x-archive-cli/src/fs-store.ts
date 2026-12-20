import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import type { RawBookmark } from "../../x-archive-core/src/parser.ts";
import { decodeBookmark, normalizedFields, restoreRawTweet, serializeRawTweet } from "../../x-archive-core/src/raw.ts";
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
import { stateDir, storeDir, withStoreLock } from "./state.ts";

const SCHEMA_VERSION = "1";

export function collectionDbPath(userId: string, kind: "bookmarks" | "likes"): string {
  return join(storeDir(userId), kind + ".db");
}

function parseLegacyRecords(path: string): unknown[] {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const text = bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? bytes.subarray(3) : bytes;
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(text));
  } catch (error) {
    throw new Error(`Cannot parse archive ${path}`, { cause: error });
  }
  if (!Array.isArray(value)) throw new TypeError(`Archive ${path} must contain a JSON array`);
  return value;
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
  readonly userId: string;
  readonly kind: "bookmarks" | "likes";
  readonly dbPath: string;
  readonly statePath: string;
  readonly legacyPath: string;
  readonly legacyFoldersPath: string;
  readonly statements: PreparedStatements;

  constructor(userId: string, kind: "bookmarks" | "likes") {
    this.userId = userId;
    this.kind = kind;
    this.dbPath = collectionDbPath(userId, kind);
    this.statePath = join(stateDir(userId), kind === "bookmarks" ? "bookmarks-state.json" : "likes-state.json");
    this.legacyPath = join(storeDir(userId), kind + ".json");
    this.legacyFoldersPath = kind === "bookmarks" ? join(storeDir(userId), "folders.json") : "";
    mkdirSync(dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA synchronous = NORMAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS posts (
        tweet_id TEXT PRIMARY KEY,
        json TEXT NOT NULL,
        raw_tweet TEXT,
        inserted INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        inserted INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS scan_state (
        key TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );
    `);
    const version = this.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
    if (version !== undefined && version.value !== SCHEMA_VERSION) {
      this.db.close();
      throw new Error("Unsupported " + kind + " archive schema version: " + version.value);
    }
    // Import first, then mark the schema in the same transaction. A crash
    // before commit leaves no marker and no partial import; a crash after
    // commit but before the legacy files are renamed leaves them in place,
    // and the next open re-imports idempotently before renaming.
    if (this.hasLegacyFiles()) this.migrateLegacy();
    if (version === undefined) {
      this.db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(SCHEMA_VERSION);
    }
    const columns = this.db.prepare("PRAGMA table_info(posts)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "inserted")) {
      this.db.exec("ALTER TABLE posts ADD COLUMN inserted INTEGER NOT NULL DEFAULT 0");
    }
    const folderColumns = this.db.prepare("PRAGMA table_info(folders)").all() as Array<{ name: string }>;
    if (!folderColumns.some((column) => column.name === "inserted")) {
      this.db.exec("ALTER TABLE folders ADD COLUMN inserted INTEGER NOT NULL DEFAULT 0");
    }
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

  private hasLegacyFiles(): boolean {
    return existsSync(this.legacyPath)
      || (this.legacyFoldersPath !== "" && existsSync(this.legacyFoldersPath));
  }

  private migrateLegacy(): void {
    const legacyExists = existsSync(this.legacyPath);
    const foldersExist = this.legacyFoldersPath !== "" && existsSync(this.legacyFoldersPath);
    if (!legacyExists && !foldersExist) return;
    // Parse before opening the transaction: a corrupt legacy file must
    // leave the database completely untouched.
    const records = legacyExists ? parseLegacyRecords(this.legacyPath).map((record) => decodeBookmark(record)) : [];
    const folders = foldersExist
      ? parseLegacyRecords(this.legacyFoldersPath).filter(
          (record): record is { id: string; name: string } =>
            typeof (record as { id?: unknown }).id === "string"
            && typeof (record as { name?: unknown }).name === "string",
        )
      : [];
    const upsert = this.db.prepare(
      "INSERT INTO posts (tweet_id, json, raw_tweet, inserted) VALUES (?, ?, ?, ?)"
      + " ON CONFLICT(tweet_id) DO UPDATE SET json = excluded.json, raw_tweet = excluded.raw_tweet, inserted = posts.inserted",
    );
    const folderUpsert = this.db.prepare(
      "INSERT INTO folders (id, name, inserted) VALUES (?, ?, ?)"
      + " ON CONFLICT(id) DO UPDATE SET name = excluded.name, inserted = folders.inserted",
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      records.forEach((decoded, index) => {
        upsert.run(decoded.tweet_id, JSON.stringify(normalizedFields(decoded)), serializeRawTweet(decoded), index);
      });
      folders.forEach((folder, index) => folderUpsert.run(folder.id, folder.name, index));
      this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('legacy_migrated', '1')").run();
      this.db.exec("COMMIT");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch { /* primary error wins */ }
      throw error;
    }
    // Only after the import is committed do we move the legacy files aside.
    // A crash between commit and rename is safe: the next open sees the
    // legacy files, re-imports idempotently, and renames them again.
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch { /* checkpoint is best-effort; the data is committed */ }
    if (legacyExists) renameSync(this.legacyPath, this.legacyPath + ".migrated");
    if (foldersExist) renameSync(this.legacyFoldersPath, this.legacyFoldersPath + ".migrated");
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
