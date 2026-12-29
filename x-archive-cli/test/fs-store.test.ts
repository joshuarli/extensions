import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { BookmarkSchema } from "../../x-archive-core/src/parser.ts";
import { collectTimeline } from "../../x-archive-core/src/collector.ts";
import { FsBookmarksStore, FsLikesStore } from "../src/fs-store.ts";
import { readJsonFile, writeJsonFile } from "../src/state.ts";

const savedHome = process.env["X_ARCHIVE_STATE"];
let root: string | null = null;

function useTempStateRoot(): string {
  root = mkdtempSync(join(tmpdir(), "x-archive-test-"));
  process.env["X_ARCHIVE_STATE"] = root;
  return root;
}

afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true });
    root = null;
  }
  if (savedHome === undefined) delete process.env["X_ARCHIVE_STATE"];
  else process.env["X_ARCHIVE_STATE"] = savedHome;
});

const post = (id: string, full_text: string, status = "available") => ({
  tweet_id: id,
  sort_index: id,
  status,
  created_at: "Sun Nov 16 12:00:00 +0000 2026",
  full_text,
  lang: "en",
  source: null,
  conversation_id: id,
  in_reply_to_tweet_id: null,
  in_reply_to_user_id: null,
  author: { user_id: "1", screen_name: "someone", name: "Some One", profile_image_url: null, verified: false, followers_count: 1 },
  metrics: { likes: 0, retweets: 0, replies: 0, bookmarks: 0, views: 0 },
  entities: { urls: [], hashtags: [], mentions: [] },
  media: [],
  quoted_tweet: null,
  card: null,
  folder_ids: [],
  observed_at: "2026-11-16T00:00:00.000Z",
});

describe("sqlite collection stores", () => {
  it("rolls back a failed page, then preserves order and folder membership on retry", async () => {
    const dir = useTempStateRoot();
    const store = new FsBookmarksStore("123");
    const decode = Schema.decodeUnknownSync(BookmarkSchema);
    const first = decode(post("1", "original"));
    const second = decode(post("2", "second"));
    await store.savePage([first], "one");
    const db = new DatabaseSync(join(dir, "x-archive", "stores", "123", "bookmarks.db"));
    try {
      db.exec("CREATE TRIGGER reject_update BEFORE UPDATE ON posts BEGIN SELECT RAISE(ABORT, 'blocked update'); END");
      await expect(store.savePage([second, first])).rejects.toThrow(/blocked update/u);
      db.exec("DROP TRIGGER reject_update");
    } finally {
      db.close();
    }
    expect(await store.allRecords()).toEqual([{ ...first, folder_ids: ["one"] }]);
    await store.savePage([second, { ...first, full_text: "edited" }], "two");
    expect(await store.allRecords()).toEqual([
      { ...first, full_text: "edited", folder_ids: ["one", "two"] },
      { ...second, folder_ids: ["two"] },
    ]);
    store.close();
    await expect(store.allRecords()).rejects.toThrow("closed");
  });

  it("saves pages, merges by tweet_id, and keeps available over a later unavailable page", async () => {
    useTempStateRoot();
    const store = new FsBookmarksStore("123");
    await store.savePage([post("100", "first") as never]);
    await store.savePage([{ ...post("100", "second"), status: "unavailable" } as never]);
    const all = await store.allRecords();
    expect(all).toHaveLength(1);
    expect((all[0] as Record<string, unknown>)["status"]).toBe("available");
    expect((all[0] as Record<string, unknown>)["full_text"]).toBe("first");
    store.close();
  });

  it("serializes concurrent page saves", async () => {
    useTempStateRoot();
    const store = new FsBookmarksStore("123");
    await Promise.all([
      store.savePage([post("1", "first") as never]),
      store.savePage([post("2", "second") as never]),
    ]);
    const all = await store.allRecords();
    expect(all.map((record) => (record as { tweet_id: string }).tweet_id).sort()).toEqual(["1", "2"]);
    store.close();
  });

  it("round-trips scan state with cursors", async () => {
    useTempStateRoot();
    const store = new FsLikesStore("123");
    expect(await store.loadState()).toBeNull();
    await store.saveState({ started_at: "2026-11-16T00:00:00Z", updated_at: "2026-11-16T00:00:00Z", likes: "partial", reason: "in_progress", cursors: { Likes: "abc123" } });
    const state = await store.loadState();
    expect(state?.cursors).toEqual({ Likes: "abc123" });
    expect(state?.likes).toBe("partial");
    store.close();
  });

  it("reads empty archives as empty, not as an error", async () => {
    useTempStateRoot();
    const store = new FsBookmarksStore("123");
    expect(await store.allRecords()).toEqual([]);
    expect(await store.allFolders()).toEqual([]);
    store.close();
  });

  it("merges folders and preserves insertion order", async () => {
    useTempStateRoot();
    const store = new FsBookmarksStore("123");
    await store.saveFolders([{ id: "one", name: "café" }, { id: "keep", name: "untouched" }]);
    expect(await store.allFolders()).toEqual([
      { id: "one", name: "café" }, { id: "keep", name: "untouched" },
    ]);
    await store.saveFolders([{ id: "two", name: "second" }, { id: "one", name: "renamed" }]);
    expect(await store.allFolders()).toEqual([
      { id: "one", name: "renamed" }, { id: "keep", name: "untouched" }, { id: "two", name: "second" },
    ]);
    store.close();
  });

  it("keeps an undeclared GraphQL field in the raw payload through page merges", async () => {
    useTempStateRoot();
    const store = new FsBookmarksStore("123");
    const raw = { rest_id: "100", future_response_field: "keep-me" };
    await store.savePage([{ ...post("100", "first"), raw_tweet: raw } as never]);
    await store.savePage([{ ...post("100", "second"), raw_tweet: { ...raw, future_response_field: "newer" } } as never]);
    const records = await store.allRecords();
    expect(records).toHaveLength(1);
    expect((records[0] as Record<string, unknown>)["raw_tweet"]).toEqual({ ...raw, future_response_field: "newer" });
    expect((records[0] as Record<string, unknown>)["full_text"]).toBe("second");
    store.close();
  });

  it("isolates accounts in separate databases", async () => {
    useTempStateRoot();
    const first = new FsBookmarksStore("123");
    const second = new FsBookmarksStore("456");
    await first.savePage([Schema.decodeUnknownSync(BookmarkSchema)(post("100", "café"))]);
    expect(await second.allRecords()).toEqual([]);
    await second.savePage([Schema.decodeUnknownSync(BookmarkSchema)(post("200", "new"))]);
    expect((await first.allRecords()).map((r) => (r as { tweet_id: string }).tweet_id)).toEqual(["100"]);
    expect((await second.allRecords()).map((r) => (r as { tweet_id: string }).tweet_id)).toEqual(["200"]);
    first.close();
    second.close();
  });

  it("migrates a legacy flat JSON archive into SQLite and preserves its records", async () => {
    const dir = useTempStateRoot();
    const old = Schema.decodeUnknownSync(BookmarkSchema)(post("100", "café"));
    const legacy = join(dir, "x-archive", "stores", "123");
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, "bookmarks.json"), JSON.stringify([old, { ...post("200", "new"), raw_tweet: { rest_id: "200" } }]));
    writeFileSync(join(legacy, "folders.json"), JSON.stringify([{ id: "keep", name: "old" }, { id: 42, name: "discard" }]));
    const store = new FsBookmarksStore("123");
    expect((await store.allRecords()).map((r) => (r as { tweet_id: string }).tweet_id)).toEqual(["100", "200"]);
    expect((await store.allRecords())[1]).toMatchObject({ raw_tweet: { rest_id: "200" } });
    expect(await store.allFolders()).toEqual([{ id: "keep", name: "old" }]);
    expect(existsSync(join(legacy, "bookmarks.json.migrated"))).toBe(true);
    expect(existsSync(join(legacy, "folders.json.migrated"))).toBe(true);
    const incoming = Schema.decodeUnknownSync(BookmarkSchema)(post("300", "added"));
    await store.savePage([incoming]);
    expect((await store.allRecords()).map((r) => (r as { tweet_id: string }).tweet_id)).toEqual(["100", "200", "300"]);
    store.close();
  });

  it("re-imports idempotently when legacy files survive a crash after commit", async () => {
    const dir = useTempStateRoot();
    const old = Schema.decodeUnknownSync(BookmarkSchema)(post("100", "café"));
    const legacy = join(dir, "x-archive", "stores", "123");
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, "bookmarks.json"), JSON.stringify([old]));
    writeFileSync(join(legacy, "folders.json"), JSON.stringify([{ id: "keep", name: "old" }]));
    const first = new FsBookmarksStore("123");
    expect((await first.allRecords()).map((r) => (r as { tweet_id: string }).tweet_id)).toEqual(["100"]);
    first.close();
    // Simulate a crash between commit and rename: legacy files are back.
    renameSync(join(legacy, "bookmarks.json.migrated"), join(legacy, "bookmarks.json"));
    renameSync(join(legacy, "folders.json.migrated"), join(legacy, "folders.json"));
    const second = new FsBookmarksStore("123");
    expect((await second.allRecords()).map((r) => (r as { tweet_id: string }).tweet_id)).toEqual(["100"]);
    expect(await second.allFolders()).toEqual([{ id: "keep", name: "old" }]);
    expect(existsSync(join(legacy, "bookmarks.json.migrated"))).toBe(true);
    second.close();
  });

  it("leaves no schema marker when legacy import fails", async () => {
    const dir = useTempStateRoot();
    const legacy = join(dir, "x-archive", "stores", "123");
    mkdirSync(legacy, { recursive: true });
    const path = join(legacy, "bookmarks.json");
    writeFileSync(path, JSON.stringify([post("100", "first"), { tweet_id: "broken" }]));
    await expect(Promise.resolve().then(() => new FsBookmarksStore("123"))).rejects.toThrow();
    const db = new DatabaseSync(join(legacy, "bookmarks.db"), { readOnly: true });
    expect(db.prepare("SELECT count(*) AS n FROM meta WHERE key = 'schema_version'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) AS n FROM posts").get()).toEqual({ n: 0 });
    db.close();
    expect(readFileSync(path, "utf8")).toContain('"first"');
  });

  it("rejects a corrupt legacy archive and leaves it untouched", async () => {
    const dir = useTempStateRoot();
    const legacy = join(dir, "x-archive", "stores", "123");
    mkdirSync(legacy, { recursive: true });
    const path = join(legacy, "bookmarks.json");
    writeFileSync(path, "[{\"tweet_id\":\"old\"");
    await expect(Promise.resolve().then(() => new FsBookmarksStore("123"))).rejects.toThrow(/Cannot parse archive/);
    expect(readFileSync(path, "utf8")).toBe("[{\"tweet_id\":\"old\"");
  });

  it("does not advance a collector checkpoint when the page save fails", async () => {
    useTempStateRoot();
    const store = new FsBookmarksStore("123");
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ data: { bookmark_timeline_v2: { timeline: { instructions: [{ type: "TimelineAddEntries", entries: [
      { entryId: "tweet-1", sortIndex: "999", content: { itemContent: { tweet_results: { result: { rest_id: "1", legacy: { full_text: "First" } } } } } },
      { entryId: "cursor-bottom-0", content: { value: "next" } },
    ] }] } } } }), { status: 200 });
    const checkpoints: unknown[] = [];
    try {
      const throwingStore = {
        ...store,
        savePage: async () => { throw new Error("disk full"); },
      };
      await expect(collectTimeline({
        userId: "123", store: throwingStore as never, signal: new AbortController().signal, report: () => {},
        checkpoint: async (key, cursor) => { checkpoints.push([key, cursor]); },
        deps: {
          credentials: async () => ({ authorization: "test", queryIds: { Bookmarks: "test" }, features: {} }),
          currentUserId: async () => "123", session: async () => ({ userId: "123", csrfToken: "test" }),
        },
      }, "Bookmarks")).rejects.toThrow("disk full");
      expect(checkpoints).toEqual([]);
    } finally { globalThis.fetch = originalFetch; store.close(); }
  });
});

describe("state file helpers", () => {
  it("round-trips state and treats missing or malformed optional JSON as absent", () => {
    const dir = useTempStateRoot();
    const path = join(dir, "sample.json");
    expect(readJsonFile(path)).toBeNull();
    writeJsonFile(path, { a: 1 });
    expect(readJsonFile(path)).toEqual({ a: 1 });
    writeJsonFile(path, { a: 2 });
    expect(readJsonFile(path)).toEqual({ a: 2 });
    writeFileSync(path, "{");
    expect(readJsonFile(path)).toBeNull();
    expect(readFileSync(path, "utf8")).toBe("{");
    writeFileSync(path, '{"a":3}');
    expect(readJsonFile(path)).toEqual({ a: 3 });
  });
});

it("validates and isolates bookmark and likes scan state", async () => {
  useTempStateRoot();
  const bookmarks = new FsBookmarksStore("123");
  const likes = new FsLikesStore("123");
  const other = new FsBookmarksStore("456");
  const state = { started_at: "start", updated_at: "update", bookmarks: "partial" as const, folders: "complete" as const, reason: "resume", cursors: { Bookmarks: "next" } };
  await bookmarks.saveState(state);
  expect(await bookmarks.loadState()).toEqual(state);
  expect(await other.loadState()).toBeNull();
  expect(await likes.loadState()).toBeNull();
  await expect(bookmarks.saveState({ ...state, bookmarks: "invalid" } as never)).rejects.toThrow();
  expect(await bookmarks.loadState()).toEqual(state);
  const likesState = { started_at: "start", updated_at: "update", likes: "partial" as const, reason: "resume", cursors: { Likes: "next" } };
  await likes.saveState(likesState);
  expect(await likes.loadState()).toEqual(likesState);
  await expect(likes.saveState({ ...likesState, likes: "invalid" } as never)).rejects.toThrow();
  expect(await likes.loadState()).toEqual(likesState);
  bookmarks.close();
  likes.close();
  other.close();
});
