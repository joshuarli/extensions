import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";
import type { MediaExportResult } from "../../x-archive-core/src/export-types.ts";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { Schema } from "effect";
import { BookmarkSchema, type ListedUser, type RawBookmark } from "../../x-archive-core/src/parser.ts";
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
const identity = {
  tweet_id: Schema.String, index: count, url: Schema.String,
  filename: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+_[0-9]+\.(jpg|png|gif|webp|mp4)$/u)),
};
const job = Schema.Struct({ ...identity, kind: Schema.Literals(["photo", "video"]) });
export type MediaJob = typeof job.Type;
const plan = Schema.Struct({ jobs: Schema.Array(job), missing: count });
export type MediaPlan = typeof plan.Type;
const decodeRow = Schema.decodeUnknownSync(Schema.Struct({ post: Schema.Unknown, plan }));
const decodeEntry = Schema.decodeUnknownSync(Schema.Union([
  Schema.Struct({ ...identity, status: Schema.Literal("downloaded"), bytes: count, sha256: Schema.String }),
  Schema.Struct({ ...identity, status: Schema.Literal("skipped"), bytes: count }),
  Schema.Struct({ ...identity, status: Schema.Literal("failed"), error: Schema.String }),
  Schema.Struct({ ...identity, status: Schema.Literal("present") }),
]));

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

function layout(args: string[]): unknown {
  const result = spawnSync(join(checkout, "xsh/run"), [join(checkout, "x-archive/folders.xsh"), ...args], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || "Archive folder operation failed.");
  return JSON.parse(result.stdout);
}

export function migrateFlatSelfFolders(root: string, handle: string): number {
  return Schema.decodeUnknownSync(count)(layout([root, handle, "migrate"]));
}

const decodeFolderPath = Schema.decodeUnknownSync(Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9_]+\/(bookmarks|likes|social)-\d{4}-\d{2}-\d{2}$/u),
));

export function archiveFolder(root: string, handle: string, kind: Kind | "social"): string {
  const path = decodeFolderPath(layout([root, handle, kind, String(Date.now())]));
  if (!path.startsWith(handle + "/" + kind + "-")) throw new Error("Unexpected archive folder.");
  return path;
}

export function collectionDbPath(userId: string, kind: Kind): string {
  return join(storeDir(userId), kind + ".db");
}

async function* stream(args: string[], action: string, input?: string): AsyncGenerator<unknown> {
  const child = spawn(join(checkout, "xsh/run"), args, { stdio: ["pipe", "pipe", "inherit"] });
  const closed = once(child, "close").then(([code]) => code, (error: unknown) => error);
  const sent = pipeline(input === undefined ? [] : [input], child.stdin).catch((error: unknown) => error);
  try {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      yield JSON.parse(line) as unknown;
    }
    const status: unknown = await closed;
    if (status instanceof Error) throw status;
    if (status !== 0) throw new Error("Could not read archive " + action);
    const error = await sent;
    if (error !== undefined) throw error;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.all([closed, sent]);
  }
}

export async function buildMediaManifest(jobs: readonly MediaJob[], result: MediaExportResult) {
  const entries = [];
  const args = [join(checkout, "x-archive/manifest.xsh")];
  for await (const row of stream(args, "manifest", JSON.stringify({ jobs, result }))) {
    const entry = decodeEntry(row);
    const source = jobs[entries.length];
    if (!source || source.filename !== entry.filename || source.index !== entry.index ||
      source.tweet_id !== entry.tweet_id || source.url !== entry.url) throw new Error("Unexpected media manifest entry.");
    entries.push(entry);
  }
  if (entries.length !== jobs.length) throw new Error("Incomplete media manifest.");
  return entries;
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

  protected async rows(action: "posts" | "folders", decode: (row: unknown) => unknown): Promise<unknown[]> {
    const rows: unknown[] = [];
    for await (const row of stream(this.args(action), action)) rows.push(decode(row));
    return rows;
  }

  protected async assemble<Header extends { export_metadata: { user_id: string } }, Post extends RawBookmark>(
    decodeHeader: (value: unknown) => Header, decodePost: (value: unknown) => Post,
  ) {
    let header: Header | undefined;
    const rows: { post: Post; plan: MediaPlan }[] = [];
    for await (const row of stream(this.args("export"), "export")) {
      if (!header) header = decodeHeader(row);
      else {
        const data = decodeRow(row);
        rows.push({ post: decodePost(data.post), plan: data.plan });
      }
    }
    if (!header || header.export_metadata.user_id !== this.userId) throw new Error("Invalid archive header.");
    // XSH defers the entire ordering for keys outside printable ASCII (xsh#1791).
    if (rows.some(({ post }) => post.sort_index === null || /[^ -~]/u.test(post.sort_index))) {
      rows.sort(({ post: a }, { post: b }) => b.sort_index?.localeCompare(a.sort_index ?? "") ?? -1);
    }
    const media = {
      jobs: rows.flatMap(row => row.plan.jobs),
      missing: rows.reduce((sum, row) => sum + row.plan.missing, 0),
    };
    return { header, posts: rows.map(row => row.post), media };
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
    const { header, posts, media } = await this.assemble(decodeBookmarks, decodeWithFolders);
    const stats = header.export_metadata.stats;
    if (stats.total_bookmarks !== posts.length || stats.total_folders !== header.folders.length) {
      throw new Error("Incomplete bookmarks export.");
    }
    return { archive: { ...header, bookmarks: posts }, media };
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
    const { header, posts, media } = await this.assemble(decodeLikes, decodeBookmark);
    if (header.export_metadata.stats.total_likes !== posts.length) throw new Error("Incomplete likes export.");
    const stats = header.export_metadata.stats;
    if (stats.media_items !== media.jobs.length || stats.media_missing !== media.missing) {
      throw new Error("Inconsistent likes media counts.");
    }
    return { archive: { ...header, likes: posts }, media };
  }
}

export type CollectionArchive = Awaited<ReturnType<FsBookmarksStore["archive"] | FsLikesStore["archive"]>>["archive"];
type Manifest = Awaited<ReturnType<typeof buildMediaManifest>>;

function frame(value: object | string, indent: string): string {
  const json = JSON.stringify(value, null, 2).replaceAll("\n", "\n" + indent);
  return Buffer.byteLength(json) + "\n" + json;
}

function* rows(values: readonly object[]) {
  yield values.length + "\n";
  for (const value of values) yield frame(value, "    ");
}

function* archiveFrames(archive: CollectionArchive, manifest?: Manifest) {
  yield frame(archive.export_metadata, "  ");
  if ("bookmarks" in archive) {
    yield* rows(archive.folders);
    yield* rows(archive.bookmarks);
  } else {
    yield* rows(archive.likes);
  }
  if (manifest) yield* rows(manifest);
}

function* socialFrames(accountId: string, capturedAt: string, users: readonly ListedUser[]) {
  yield frame(accountId, "");
  yield frame(capturedAt, "");
  yield* rows(users);
}

function* complete(frames: Iterable<string>) {
  yield* frames;
  yield "commit\n";
}

export async function publishSocialList(
  dir: string, kind: "following" | "followers", accountId: string, capturedAt: string, users: readonly ListedUser[],
): Promise<void> {
  await publish(dir, kind, "initial", socialFrames(accountId, capturedAt, users));
}

export async function publishArchive(dir: string, archive: CollectionArchive, manifest?: Manifest): Promise<string> {
  const kind = "bookmarks" in archive ? "bookmarks" : "likes";
  return publish(dir, kind, manifest ? "final" : "initial", archiveFrames(archive, manifest));
}

async function publish(
  dir: string, kind: Kind | "following" | "followers", phase: "initial" | "final", frames: Iterable<string>,
): Promise<string> {
  const args = [join(checkout, "x-archive/publish.xsh"), dir, kind, phase];
  // Finish the pending snapshot on cooperative Ctrl-C. A forced exit closes the pipe.
  const child = spawn(join(checkout, "xsh/run"), args, { detached: true, stdio: ["pipe", "ignore", "inherit"] });
  const [closed, sent] = await Promise.allSettled([
    once(child, "close"),
    pipeline(complete(frames), child.stdin),
  ]);
  if (closed.status === "rejected") throw closed.reason;
  if (sent.status === "rejected") throw sent.reason;
  if (closed.value[0] !== 0) throw new Error("Could not publish " + kind + ".json.");
  return kind + ".json";
}
