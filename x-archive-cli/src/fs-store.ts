import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { Schema } from "effect";
import { BookmarkSchema, type RawBookmark } from "../../x-archive-core/src/parser.ts";
import { decodeBookmark } from "../../x-archive-core/src/raw.ts";
import {
  ScanStateSchema,
  LikesScanStateSchema,
  type ScanState,
  type LikesScanState,
} from "../../x-archive-core/src/storage.ts";
import type { BookmarksStore, LikesStore } from "../../x-archive-core/src/collector.ts";
import { storeDir, withStoreLock } from "./state.ts";

const checkout = join(import.meta.dirname, "../..");
const folder = Schema.Struct({ id: Schema.String, name: Schema.String });
const decodeFolder = Schema.decodeUnknownSync(folder);
const coverage = Schema.Literals(["complete", "partial", "not_checked"]);
const count = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const metadata = {
  schema_version: Schema.Literal(3),
  kind: Schema.Literal("cumulative"),
  exported_at: Schema.String,
  user_id: Schema.String,
};
const decodeBookmarks = Schema.decodeUnknownSync(Schema.Struct({
  export_metadata: Schema.Struct({
    ...metadata, tool: Schema.Literal("x-bookmarks"),
    collection: Schema.Struct({ bookmarks: coverage, folders: coverage, reason: Schema.String }),
    stats: Schema.Struct({
      total_bookmarks: count, available_bookmarks: count, unavailable_bookmarks: count, total_folders: count,
    }),
  }),
  folders: Schema.Array(folder),
}));
const decodeLikes = Schema.decodeUnknownSync(Schema.Struct({
  export_metadata: Schema.Struct({
    ...metadata, tool: Schema.Literal("x-likes"),
    collection: Schema.Struct({ likes: coverage, reason: Schema.String }),
    stats: Schema.Struct({
      total_likes: count, available_likes: count, unavailable_likes: count, media_items: count, media_missing: count,
    }),
  }),
}));
const decodeWithFolders = Schema.decodeUnknownSync(Schema.Struct({
  ...BookmarkSchema.fields, raw_tweet: Schema.optional(Schema.Unknown), folders: Schema.Array(Schema.String),
}));
type Kind = "bookmarks" | "likes";
type Action = "init" | "state" | "save-page" | "save-folders" | "save-state";

export function collectionDbPath(userId: string, kind: Kind): string {
  return join(storeDir(userId), kind + ".db");
}

class Collection<State> {
  private readonly userId: string;
  private readonly dbPath: string;
  private readonly kind: Kind;
  private readonly decode: (value: unknown) => State;
  private closed = false;

  constructor(userId: string, kind: Kind, decode: (value: unknown) => State) {
    this.userId = userId;
    this.dbPath = collectionDbPath(userId, kind);
    this.kind = kind;
    this.decode = decode;
    this.run("init");
  }

  private args(action: Action | "posts" | "folders" | "export"): string[] {
    if (this.closed) throw new Error("Archive store is closed.");
    if (action === "export") {
      return [join(checkout, "x-archive/export.xsh"), this.dbPath, this.kind, this.userId, new Date().toISOString()];
    }
    return [join(checkout, "x-archive/collection.xsh"), dirname(this.dbPath), this.kind, action];
  }

  private run(action: Action, input?: unknown): string {
    const result = spawnSync(join(checkout, "xsh/run"), this.args(action), {
      encoding: "utf8", input: JSON.stringify(input), maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr.trim() || "Archive store failed: " + action);
    return result.stdout;
  }

  private async *stream(action: "posts" | "folders" | "export"): AsyncGenerator<unknown> {
    const child = spawn(join(checkout, "xsh/run"), this.args(action), { stdio: ["ignore", "pipe", "inherit"] });
    const closed = once(child, "close").then(([code]) => code, (error: unknown) => error);
    try {
      for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
        yield JSON.parse(line) as unknown;
      }
      const status: unknown = await closed;
      if (status instanceof Error) throw status;
      if (status !== 0) throw new Error("Could not read archive " + action);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed;
    }
  }

  protected async rows(action: "posts" | "folders", decode: (row: unknown) => unknown): Promise<unknown[]> {
    const rows: unknown[] = [];
    for await (const row of this.stream(action)) rows.push(decode(row));
    return rows;
  }

  protected async assemble<Header extends { export_metadata: { user_id: string } }, Post extends RawBookmark>(
    decodeHeader: (value: unknown) => Header, decodePost: (value: unknown) => Post,
  ) {
    let header: Header | undefined;
    const posts: Post[] = [];
    for await (const row of this.stream("export")) {
      if (!header) header = decodeHeader(row);
      else posts.push(decodePost(row));
    }
    if (!header || header.export_metadata.user_id !== this.userId) throw new Error("Invalid archive header.");
    // XSH defers the entire ordering for keys outside printable ASCII (xsh#1791).
    if (posts.some(post => post.sort_index === null || /[^ -~]/u.test(post.sort_index))) {
      posts.sort((a, b) => b.sort_index?.localeCompare(a.sort_index ?? "") ?? -1);
    }
    return { header, posts };
  }

  protected async write(action: "save-page" | "save-folders" | "save-state", input: unknown): Promise<void> {
    await withStoreLock(this.dbPath + ".lock", async () => { this.run(action, input); });
  }

  async savePage(items: RawBookmark[], folderId?: string): Promise<void> {
    if (items.length > 0) await this.write("save-page", { items, folder: folderId ?? null });
  }

  async allRecords(): Promise<unknown[]> {
    return this.rows("posts", decodeBookmark);
  }

  async loadState(): Promise<State | null> {
    const raw = this.run("state");
    if (!raw) return null;
    try {
      return this.decode(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async saveState(state: State): Promise<void> {
    await this.write("save-state", this.decode(state));
  }

  close(): void {
    this.closed = true;
  }
}

export class FsBookmarksStore extends Collection<ScanState> implements BookmarksStore {
  constructor(userId: string) {
    super(userId, "bookmarks", Schema.decodeUnknownSync(ScanStateSchema));
  }

  async archive() {
    const { header, posts } = await this.assemble(decodeBookmarks, decodeWithFolders);
    const stats = header.export_metadata.stats;
    if (stats.total_bookmarks !== posts.length || stats.total_folders !== header.folders.length) {
      throw new Error("Incomplete bookmarks export.");
    }
    return { ...header, bookmarks: posts };
  }

  async saveFolders(folders: ReadonlyArray<{ id: string; name: string }>): Promise<void> {
    if (folders.length > 0) await this.write("save-folders", folders);
  }

  async allFolders(): Promise<unknown[]> {
    return this.rows("folders", decodeFolder);
  }
}

export class FsLikesStore extends Collection<LikesScanState> implements LikesStore {
  constructor(userId: string) {
    super(userId, "likes", Schema.decodeUnknownSync(LikesScanStateSchema));
  }

  async archive() {
    const { header, posts } = await this.assemble(decodeLikes, decodeBookmark);
    if (header.export_metadata.stats.total_likes !== posts.length) throw new Error("Incomplete likes export.");
    return { ...header, likes: posts };
  }
}
