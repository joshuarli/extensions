import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { Schema } from "effect";
import type { RawBookmark } from "../../x-archive-core/src/parser.ts";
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
const decodeFolder = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String, name: Schema.String }));
type Kind = "bookmarks" | "likes";
type Action = "init" | "state" | "save-page" | "save-folders" | "save-state";

export function collectionDbPath(userId: string, kind: Kind): string {
  return join(storeDir(userId), kind + ".db");
}

class Collection<State> {
  private readonly dbPath: string;
  private readonly kind: Kind;
  private readonly decode: (value: unknown) => State;
  private closed = false;

  constructor(userId: string, kind: Kind, decode: (value: unknown) => State) {
    this.dbPath = collectionDbPath(userId, kind);
    this.kind = kind;
    this.decode = decode;
    this.run("init");
  }

  private args(action: Action | "posts" | "folders"): string[] {
    if (this.closed) throw new Error("Archive store is closed.");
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

  protected async rows(action: "posts" | "folders", decode: (row: unknown) => unknown): Promise<unknown[]> {
    const child = spawn(join(checkout, "xsh/run"), this.args(action), { stdio: ["ignore", "pipe", "inherit"] });
    const closed = once(child, "close").then(([code]) => code, (error: unknown) => error);
    const rows: unknown[] = [];
    try {
      for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
        rows.push(decode(JSON.parse(line)));
      }
      const status: unknown = await closed;
      if (status instanceof Error) throw status;
      if (status !== 0) throw new Error("Could not read archive " + action);
      return rows;
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed;
    }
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
}
