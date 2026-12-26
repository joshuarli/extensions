import { closeSync, lstatSync, mkdirSync, openSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import { lockArchiveFile } from "../../lib/archive-lock.ts";
import {
  decodeCollection,
  MediaRefSchema,
  PostSchema,
  type CollectionKind,
  type CollectionState,
  type MembershipRecord,
  type Post,
} from "../../instagram-archive-core/src/index.ts";
import type { ArchiveFs } from "./fs.ts";
import { collectionDir } from "./store.ts";

type Checkpoint = Pick<CollectionState, "key" | "kind" | "cursor" | "complete">;

const LEGACY_VERSION = 1;
const OWNED_VERSION = 2;
const APPLICATION_ID = 0x444c4947;
const decodeLegacyPost = Schema.decodeUnknownSync(Schema.fromJsonString(PostSchema));
const decodePost = Schema.decodeUnknownSync(PostSchema);
const decodeMedia = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(MediaRefSchema)));

function readLegacyCollections(fs: ArchiveFs, root: string): { state: CollectionState; posts: Post[] }[] {
  const result: { state: CollectionState; posts: Post[] }[] = [];
  for (const dir of fs.listDirs(root)) {
    if (!dir.startsWith("@")) continue;
    const key = dir.slice(1);
    const collection = collectionDir(root, key);
    const statePath = join(collection, "state.json");
    const recordsPath = join(collection, "records.jsonl");
    const stateText = fs.readText(statePath);
    const recordText = fs.readText(recordsPath);
    if (stateText === null && recordText === null) continue;
    const state = stateText === null ? null : decodeCollection(stateText);
    if (state === null || state.key !== key) throw new Error("Invalid or missing collection state: " + statePath);
    const posts: Post[] = [];
    for (const [index, line] of (recordText ?? "").split("\n").entries()) {
      if (line.trim() === "") continue;
      try {
        posts.push(decodeLegacyPost(line));
      } catch (cause) {
        throw new Error(`Invalid post in ${recordsPath} at line ${index + 1}`, { cause });
      }
    }
    result.push({ state, posts });
  }
  return result;
}

function openPrivateDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") closeSync(openSync(path, "a", 0o600));
  return new DatabaseSync(path);
}

function archiveVersion(db: DatabaseSync): 0 | typeof LEGACY_VERSION | typeof OWNED_VERSION {
  const version = db.prepare("PRAGMA user_version").get()?.["user_version"],
    applicationId = db.prepare("PRAGMA application_id").get()?.["application_id"];
  if (applicationId === APPLICATION_ID && (version === LEGACY_VERSION || version === OWNED_VERSION)) return version;
  if (applicationId === 0 && version === 0 && !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) return 0;
  throw new Error("Unrecognized Instagram archive.db format or schema version: " + String(version));
}

function archiveAccountId(db: DatabaseSync, version: 0 | typeof LEGACY_VERSION | typeof OWNED_VERSION): string | undefined {
  if (version !== OWNED_VERSION) return undefined;
  const id = db.prepare("SELECT account_id FROM archive_identity WHERE singleton = 1").get()?.["account_id"];
  if (typeof id !== "string" || id === "") throw new Error("Invalid Instagram archive account identity.");
  return id;
}

function hasLegacyEntries(root: string, missingDatabase: boolean): boolean {
  // Read names, not Dirent types or their targets. Even an orphaned or symlinked
  // collection marker makes an unowned root ambiguous.
  const names = lstatSync(root, { throwIfNoEntry: false }) ? readdirSync(root) : [];
  if (missingDatabase && names.includes("archive.db")) throw new Error("Instagram archive.db changed during admission: " + root);
  return names.some((name) => name.startsWith("@") || name.startsWith("ig-") || name === "collections" || name === "job.json");
}

/** Read admission state without creating, importing, migrating or writing the archive. */
export function inspectArchiveIdentity(root: string): { accountId: string | undefined; historical: boolean } {
  const path = join(root, "archive.db"),
    leaf = lstatSync(path, { throwIfNoEntry: false });
  if (!leaf) return { accountId: undefined, historical: hasLegacyEntries(root, true) };
  if (!leaf.isFile()) throw new Error("Instagram archive.db must be a regular file: " + path);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const version = archiveVersion(db),
      accountId = archiveAccountId(db, version);
    if (accountId !== undefined) return { accountId, historical: true };
    const hasRows = version !== 0 && Boolean(db.prepare(`
      SELECT 1 FROM collections
      UNION ALL SELECT 1 FROM posts
      UNION ALL SELECT 1 FROM membership
      UNION ALL SELECT 1 FROM media_files
      LIMIT 1
    `).get());
    return { accountId, historical: hasRows || hasLegacyEntries(root, false) };
  } finally {
    db.close();
  }
}

export function lockArchive(root: string): () => void {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  try {
    return lockArchiveFile(join(root, ".archive-lock"));
  } catch (cause) {
    throw new Error("Cannot lock the Instagram archive at " + root, { cause });
  }
}

export class ArchiveDb {
  readonly #db: DatabaseSync;
  #collection!: ReturnType<DatabaseSync["prepare"]>;
  #listCollections!: ReturnType<DatabaseSync["prepare"]>;
  #posts!: ReturnType<DatabaseSync["prepare"]>;
  #postShortcodes!: ReturnType<DatabaseSync["prepare"]>;
  #postCount!: ReturnType<DatabaseSync["prepare"]>;
  #upsertCheckpoint!: ReturnType<DatabaseSync["prepare"]>;
  #postInsert!: ReturnType<DatabaseSync["prepare"]>;
  #membershipInsert!: ReturnType<DatabaseSync["prepare"]>;
  #reconcile!: ReturnType<DatabaseSync["prepare"]>;
  #savePostUpdate!: ReturnType<DatabaseSync["prepare"]>;
  #savePostMembership!: ReturnType<DatabaseSync["prepare"]>;
  #cachedDigest!: ReturnType<DatabaseSync["prepare"]>;
  #mediaMatches!: ReturnType<DatabaseSync["prepare"]>;
  #indexMedia!: ReturnType<DatabaseSync["prepare"]>;

  constructor(path: string, legacy?: { fs: ArchiveFs; root: string }) {
    this.#db = openPrivateDatabase(path);
    try {
      this.#transaction(() => {
        const version = archiveVersion(this.#db);
        if (version !== 0) {
          archiveAccountId(this.#db, version);
          return;
        }
        this.#db.exec(`
          CREATE TABLE collections (
            key TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('profile', 'saved', 'tagged')),
            cursor TEXT, complete INTEGER NOT NULL CHECK (complete IN (0, 1))
          ) STRICT;
          CREATE TABLE posts (
            id INTEGER PRIMARY KEY, collection TEXT NOT NULL REFERENCES collections(key),
            shortcode TEXT NOT NULL, username TEXT,
            post_type TEXT NOT NULL CHECK (post_type IN ('image', 'video', 'carousel')),
            caption TEXT, media_json TEXT NOT NULL CHECK (json_valid(media_json)),
            UNIQUE (collection, shortcode)
          ) STRICT;
          CREATE INDEX posts_by_collection ON posts(collection, id);
          CREATE TABLE membership (
            collection TEXT NOT NULL REFERENCES collections(key),
            shortcode TEXT NOT NULL, username TEXT,
            post_type TEXT NOT NULL CHECK (post_type IN ('image', 'video', 'carousel')),
            captured_at TEXT NOT NULL, complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
            PRIMARY KEY (collection, shortcode)
          ) STRICT;
          CREATE TABLE media_files (
            path TEXT PRIMARY KEY, digest TEXT NOT NULL, fingerprint TEXT NOT NULL
          ) STRICT;
          CREATE INDEX media_by_digest ON media_files(digest);
        `);
        this.#prepareStatements();
        for (const { state, posts } of legacy ? readLegacyCollections(legacy.fs, legacy.root) : []) {
          this.#saveCheckpoint(state);
          const known = new Map<string, string>();
          for (const post of posts) {
            const encoded = JSON.stringify(post);
            const previous = known.get(post.shortcode);
            if (previous !== undefined && previous !== encoded) {
              throw new Error("Conflicting legacy records for " + post.shortcode + " in @" + state.key);
            }
            known.set(post.shortcode, encoded);
            this.#postInsert.run(state.key, post.shortcode, post.username, post.postType, post.caption, JSON.stringify(post.media));
          }
          for (const record of Object.values(state.membership)) {
            this.#membershipInsert.run(state.key, record.shortcode, record.username, record.postType, record.capturedAt, Number(record.complete));
          }
        }
        this.#db.exec(`PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = ${LEGACY_VERSION}`);
      });
    } catch (error) {
      this.#db.close();
      throw error;
    }
    this.#prepareStatements();
  }

  #prepareStatements(): void {
    this.#collection = this.#db.prepare("SELECT kind, cursor, complete FROM collections WHERE key = ?");
    this.#listCollections = this.#db.prepare("SELECT key FROM collections ORDER BY key");
    this.#posts = this.#db.prepare("SELECT shortcode, username, post_type, caption, media_json FROM posts WHERE collection = ? ORDER BY id");
    this.#postShortcodes = this.#db.prepare("SELECT shortcode FROM posts WHERE collection = ?");
    this.#postCount = this.#db.prepare("SELECT count(*) AS count FROM posts WHERE collection = ?");
    this.#upsertCheckpoint = this.#db.prepare(`
      INSERT INTO collections (key, kind, cursor, complete) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET cursor = excluded.cursor, complete = excluded.complete
    `);
    this.#postInsert = this.#db.prepare(`
      INSERT INTO posts (collection, shortcode, username, post_type, caption, media_json)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(collection, shortcode) DO NOTHING
    `);
    this.#membershipInsert = this.#db.prepare(`
      INSERT INTO membership (collection, shortcode, username, post_type, captured_at, complete)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(collection, shortcode) DO NOTHING
    `);
    this.#reconcile = this.#db.prepare("UPDATE membership SET complete = ? WHERE collection = ? AND shortcode = ? AND complete <> ?");
    this.#savePostUpdate = this.#db.prepare("UPDATE posts SET username = ?, post_type = ?, caption = ?, media_json = ? WHERE collection = ? AND shortcode = ?");
    this.#savePostMembership = this.#db.prepare("UPDATE membership SET complete = ? WHERE collection = ? AND shortcode = ?");
    this.#cachedDigest = this.#db.prepare("SELECT digest FROM media_files WHERE path = ? AND fingerprint = ?");
    this.#mediaMatches = this.#db.prepare("SELECT path, fingerprint FROM media_files WHERE digest = ? AND path <> ?");
    this.#indexMedia = this.#db.prepare(`
      INSERT INTO media_files (path, digest, fingerprint) VALUES (?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET digest = excluded.digest, fingerprint = excluded.fingerprint
    `);
  }

  /** Call under the archive lock after verifying the actual account and legacy admission. */
  bindAccount(accountId: string): void {
    if (accountId === "") throw new Error("Missing Instagram account identity.");
    this.#transaction(() => {
      const version = archiveVersion(this.#db),
        current = archiveAccountId(this.#db, version);
      if (current !== undefined) {
        if (current !== accountId) throw new Error("Instagram archive account identity changed before binding.");
        return;
      }
      if (version !== LEGACY_VERSION) throw new Error("Invalid Instagram archive schema for account binding.");
      this.#db.exec(`
        CREATE TABLE archive_identity (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          account_id TEXT NOT NULL CHECK (length(account_id) > 0)
        ) STRICT
      `);
      this.#db.prepare("INSERT INTO archive_identity (singleton, account_id) VALUES (1, ?)").run(accountId);
      this.#db.exec(`PRAGMA user_version = ${OWNED_VERSION}`);
    });
  }

  close(): void {
    this.#db.close();
  }

  #transaction<T>(run: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = run();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  collection(key: string): Checkpoint | undefined {
    const row = this.#collection.get(key);
    if (row === undefined) return undefined;
    const { kind, cursor, complete } = row;
    if ((kind !== "profile" && kind !== "saved" && kind !== "tagged")
      || (cursor !== null && typeof cursor !== "string") || (complete !== 0 && complete !== 1)) {
      throw new Error("Invalid collection checkpoint: " + key);
    }
    return { key, kind, cursor, complete: complete === 1 };
  }

  requireKind(key: string, kind: CollectionKind): Checkpoint | undefined {
    const state = this.collection(key);
    if (state !== undefined && state.kind !== kind) throw new Error("Collection kind mismatch: " + key);
    return state;
  }

  listCollections(): string[] {
    return this.#listCollections.all().map(({ key }) => {
      if (typeof key !== "string") throw new Error("Invalid collection key");
      return key;
    });
  }

  posts(key: string): Post[] {
    const rows = this.#posts.all(key);
    return rows.map((row) => decodePost({
      shortcode: row["shortcode"],
      username: row["username"],
      postType: row["post_type"],
      caption: row["caption"],
      media: decodeMedia(row["media_json"]),
    }));
  }

  postShortcodes(key: string): string[] {
    return this.#postShortcodes.all(key).map(({ shortcode }) => {
      if (typeof shortcode !== "string") throw new Error("Invalid post shortcode: " + key);
      return shortcode;
    });
  }

  postCount(key: string): number {
    const count = this.#postCount.get(key)?.["count"];
    if (typeof count !== "number") throw new Error("Invalid post count: " + key);
    return count;
  }

  #saveCheckpoint(state: Checkpoint): void {
    this.requireKind(state.key, state.kind);
    this.#upsertCheckpoint.run(state.key, state.kind, state.cursor, Number(state.complete));
  }

  commitScan(state: Checkpoint, posts: readonly Post[], capturedAt: MembershipRecord["capturedAt"]): void {
    this.#transaction(() => {
      this.#saveCheckpoint(state);
      for (const post of posts) {
        this.#postInsert.run(state.key, post.shortcode, post.username, post.postType, post.caption, JSON.stringify(post.media));
        this.#membershipInsert.run(state.key, post.shortcode, post.username, post.postType, capturedAt, 0);
      }
    });
  }

  reconcileCompletion(key: string, results: readonly { shortcode: string; complete: boolean }[]): void {
    this.#transaction(() => {
      for (const { shortcode, complete } of results) this.#reconcile.run(Number(complete), key, shortcode, Number(complete));
    });
  }

  savePost(key: string, post: Post, complete: boolean): void {
    this.#transaction(() => {
      const result = this.#savePostUpdate.run(post.username, post.postType, post.caption, JSON.stringify(post.media), key, post.shortcode);
      if (result.changes === 0) throw new Error("Post is absent from collection: " + post.shortcode);
      this.#savePostMembership.run(Number(complete), key, post.shortcode);
    });
  }

  cachedDigest(path: string, fingerprint: string): string | undefined {
    const digest = this.#cachedDigest.get(path, fingerprint)?.["digest"];
    return typeof digest === "string" ? digest : undefined;
  }

  *mediaMatches(digest: string, except: string): Iterable<{ path: string; fingerprint: string }> {
    for (const row of this.#mediaMatches.iterate(digest, except) as Iterable<Record<string, unknown>>) {
      if (typeof row["path"] !== "string" || typeof row["fingerprint"] !== "string") throw new Error("Invalid Instagram media index row");
      yield { path: row["path"], fingerprint: row["fingerprint"] };
    }
  }

  indexMedia(path: string, digest: string, fingerprint: string): void {
    this.#indexMedia.run(path, digest, fingerprint);
  }
}

export function openArchiveDb(fs: ArchiveFs, root: string): ArchiveDb {
  return new ArchiveDb(join(root, "archive.db"), { fs, root });
}
