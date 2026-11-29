import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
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

const VERSION = 1;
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

export function lockArchive(root: string): () => void {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const lock = openPrivateDatabase(join(root, ".archive-lock"));
  try {
    lock.exec("BEGIN IMMEDIATE");
  } catch (cause) {
    lock.close();
    throw new Error("Cannot lock the Instagram archive at " + root, { cause });
  }
  return () => lock.close();
}

export class ArchiveDb {
  readonly #db: DatabaseSync;

  constructor(path: string, legacy?: { fs: ArchiveFs; root: string }) {
    this.#db = openPrivateDatabase(path);
    try {
      this.#transaction(() => {
        const version = this.#db.prepare("PRAGMA user_version").get()?.["user_version"];
        const applicationId = this.#db.prepare("PRAGMA application_id").get()?.["application_id"];
        if (applicationId === APPLICATION_ID && version === VERSION) return;
        if (applicationId !== 0 || version !== 0 || this.#db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) {
          throw new Error("Unrecognized Instagram archive.db format or schema version: " + String(version));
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
        for (const { state, posts } of legacy ? readLegacyCollections(legacy.fs, legacy.root) : []) {
          this.#saveCheckpoint(state);
          const insert = this.#postInsert();
          const known = new Map<string, string>();
          for (const post of posts) {
            const encoded = JSON.stringify(post);
            const previous = known.get(post.shortcode);
            if (previous !== undefined && previous !== encoded) {
              throw new Error("Conflicting legacy records for " + post.shortcode + " in @" + state.key);
            }
            known.set(post.shortcode, encoded);
            insert.run(state.key, post.shortcode, post.username, post.postType, post.caption, JSON.stringify(post.media));
          }
          const membership = this.#membershipInsert();
          for (const record of Object.values(state.membership)) {
            membership.run(state.key, record.shortcode, record.username, record.postType, record.capturedAt, Number(record.complete));
          }
        }
        this.#db.exec(`PRAGMA application_id = ${APPLICATION_ID}; PRAGMA user_version = ${VERSION}`);
      });
    } catch (error) {
      this.#db.close();
      throw error;
    }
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
    const row = this.#db.prepare("SELECT kind, cursor, complete FROM collections WHERE key = ?").get(key);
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
    return this.#db.prepare("SELECT key FROM collections ORDER BY key").all().map(({ key }) => {
      if (typeof key !== "string") throw new Error("Invalid collection key");
      return key;
    });
  }

  posts(key: string): Post[] {
    const rows = this.#db.prepare("SELECT shortcode, username, post_type, caption, media_json FROM posts WHERE collection = ? ORDER BY id").all(key);
    return rows.map((row) => decodePost({
      shortcode: row["shortcode"],
      username: row["username"],
      postType: row["post_type"],
      caption: row["caption"],
      media: decodeMedia(row["media_json"]),
    }));
  }

  postShortcodes(key: string): string[] {
    return this.#db.prepare("SELECT shortcode FROM posts WHERE collection = ?").all(key).map(({ shortcode }) => {
      if (typeof shortcode !== "string") throw new Error("Invalid post shortcode: " + key);
      return shortcode;
    });
  }

  postCount(key: string): number {
    const count = this.#db.prepare("SELECT count(*) AS count FROM posts WHERE collection = ?").get(key)?.["count"];
    if (typeof count !== "number") throw new Error("Invalid post count: " + key);
    return count;
  }

  #saveCheckpoint(state: Checkpoint): void {
    this.requireKind(state.key, state.kind);
    this.#db.prepare(`
      INSERT INTO collections (key, kind, cursor, complete) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET cursor = excluded.cursor, complete = excluded.complete
    `).run(state.key, state.kind, state.cursor, Number(state.complete));
  }

  #postInsert() {
    return this.#db.prepare(`
      INSERT INTO posts (collection, shortcode, username, post_type, caption, media_json)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(collection, shortcode) DO NOTHING
    `);
  }

  #membershipInsert() {
    return this.#db.prepare(`
      INSERT INTO membership (collection, shortcode, username, post_type, captured_at, complete)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(collection, shortcode) DO NOTHING
    `);
  }

  commitScan(state: Checkpoint, posts: readonly Post[], capturedAt: MembershipRecord["capturedAt"]): void {
    this.#transaction(() => {
      this.#saveCheckpoint(state);
      const insert = this.#postInsert();
      const membership = this.#membershipInsert();
      for (const post of posts) {
        insert.run(state.key, post.shortcode, post.username, post.postType, post.caption, JSON.stringify(post.media));
        membership.run(state.key, post.shortcode, post.username, post.postType, capturedAt, 0);
      }
    });
  }

  reconcileCompletion(key: string, results: readonly { shortcode: string; complete: boolean }[]): void {
    this.#transaction(() => {
      const update = this.#db.prepare("UPDATE membership SET complete = ? WHERE collection = ? AND shortcode = ? AND complete <> ?");
      for (const { shortcode, complete } of results) update.run(Number(complete), key, shortcode, Number(complete));
    });
  }

  savePost(key: string, post: Post, complete: boolean): void {
    this.#transaction(() => {
      const result = this.#db.prepare("UPDATE posts SET username = ?, post_type = ?, caption = ?, media_json = ? WHERE collection = ? AND shortcode = ?")
        .run(post.username, post.postType, post.caption, JSON.stringify(post.media), key, post.shortcode);
      if (result.changes === 0) throw new Error("Post is absent from collection: " + post.shortcode);
      this.#db.prepare("UPDATE membership SET complete = ? WHERE collection = ? AND shortcode = ?")
        .run(Number(complete), key, post.shortcode);
    });
  }

  cachedDigest(path: string, fingerprint: string): string | undefined {
    const digest = this.#db.prepare("SELECT digest FROM media_files WHERE path = ? AND fingerprint = ?").get(path, fingerprint)?.["digest"];
    return typeof digest === "string" ? digest : undefined;
  }

  *mediaMatches(digest: string, except: string): Iterable<{ path: string; fingerprint: string }> {
    for (const row of this.#db.prepare("SELECT path, fingerprint FROM media_files WHERE digest = ? AND path <> ?").iterate(digest, except)) {
      if (typeof row["path"] !== "string" || typeof row["fingerprint"] !== "string") throw new Error("Invalid Instagram media index row");
      yield { path: row["path"], fingerprint: row["fingerprint"] };
    }
  }

  indexMedia(path: string, digest: string, fingerprint: string): void {
    this.#db.prepare(`
      INSERT INTO media_files (path, digest, fingerprint) VALUES (?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET digest = excluded.digest, fingerprint = excluded.fingerprint
    `).run(path, digest, fingerprint);
  }
}

export function openArchiveDb(fs: ArchiveFs, root: string): ArchiveDb {
  return new ArchiveDb(join(root, "archive.db"), { fs, root });
}
