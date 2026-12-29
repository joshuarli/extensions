import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { BookmarkSchema } from "../../x-archive-core/src/parser.ts";
import { assembleBookmarkArchive, assembleLikesArchive } from "../../x-archive-core/test/reference-assembly.ts";
import { buildMediaManifest as referenceManifest, collectMediaJobs } from "../../x-archive-core/test/reference-media.ts";
import { collectTimeline } from "../../x-archive-core/src/collector.ts";
import { buildMediaManifest, publishArchive, publishSocialList, collectionDbPath, FsBookmarksStore, FsLikesStore } from "../src/fs-store.ts";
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
  it.each([
    { keys: ["a", "A", "12", "10", "a", "a0"] },
    { keys: ["02", "zé", null, "É", "é", null] },
  ])("assembles cumulative exports like the reference for $keys", async ({ keys }) => {
    const dir = useTempStateRoot();
    const bookmarks = new FsBookmarksStore("42");
    const likes = new FsLikesStore("42");
    const decode = Schema.decodeUnknownSync(BookmarkSchema);
    const posts = keys.map((sort_index, index) => ({
      ...decode({
        ...post(String(index), "saved", index === 3 ? "unavailable" : "available"),
        sort_index, folder_ids: ["one", "unknown"],
        media: [{ type: "photo", url: "https://example.org/photo.jpg" }, {}],
        quoted_tweet: { media: [{ type: "video", variants: [{ content_type: "video/mp4", url: "https://example.org/movie" }] }] },
      }),
      raw_tweet: index === 1 ? { rest_id: "1", legacy: { full_text: "updated" } } : { future: index },
    }));
    const stamp = { started_at: "a", updated_at: "b", reason: "partial run", cursors: { next: "c" } };
    await bookmarks.savePage(posts);
    await likes.savePage(posts);
    await bookmarks.saveFolders([{ id: "one", name: "日本語" }]);
    await bookmarks.saveState({ ...stamp, bookmarks: "partial", folders: "complete" });
    await likes.saveState({ ...stamp, likes: "partial" });
    const { archive: saved, media: bookmarkMedia } = await bookmarks.archive();
    const { archive: liked, media: likeMedia } = await likes.archive();
    const expected = assembleBookmarkArchive(await bookmarks.allRecords(), await bookmarks.allFolders(), await bookmarks.loadState(), "42");
    const expectedLikes = assembleLikesArchive(await likes.allRecords(), await likes.loadState(), "42");
    for (const [name, value] of [["bookmarks", saved], ["likes", liked]] as const) {
      await publishArchive(dir, value);
      const path = join(dir, name + ".json");
      expect(readFileSync(path, "utf8")).toBe(JSON.stringify(value, null, 2) + "\n");
      expect(statSync(path).mode & 0o777).toBe(0o644 & ~process.umask());
      await publishArchive(dir, value, []);
      expect(readFileSync(path, "utf8")).toBe(JSON.stringify({ ...value, media_manifest: [] }, null, 2) + "\n");
    }
    expect(bookmarkMedia).toEqual(collectMediaJobs(expected.bookmarks));
    expect(likeMedia).toEqual(collectMediaJobs(expectedLikes.likes));
    expect(saved).toEqual({ ...expected, export_metadata: { ...expected.export_metadata, exported_at: saved.export_metadata.exported_at } });
    expect(liked).toEqual({ ...expectedLikes, export_metadata: { ...expectedLikes.export_metadata, exported_at: liked.export_metadata.exported_at } });
  });

  it("matches filenames, MP4 selection and outcomes in post and quoted order", async () => {
    const dir = useTempStateRoot();
    const store = new FsLikesStore("42");
    const decode = Schema.decodeUnknownSync(BookmarkSchema);
    const mp4 = (url: string, bitrate: number) => ({ content_type: "video/mp4", url, bitrate });
    await store.savePage([
      decode({
        ...post("../a/b", "OK"), media: [
          {}, { type: "photo", url: "https://example.org/Pic.WEBP?name=orig" },
          { type: "animated_gif", variants: [mp4("low", 1), mp4("first", 2.5), mp4("tie", 2.5)] },
          { type: "photo", url: "bogus.png" },
        ],
        quoted_tweet: { media: [null, { type: "photo", url: "https://example.org/a.png" }] },
      }),
      decode({ ...post("?", "another"), media: [{ type: "photo", url: "https://example.org/p.JPEG" }] }),
      decode({ ...post("a", "ignored quote"), media: null, quoted_tweet: { status: "unavailable", media: [{}] } }),
    ]);
    const { archive, media } = await store.archive();
    expect(media).toEqual(collectMediaJobs(archive.likes));
    expect(media.missing).toBe(3);
    const result = {
      total: 4, downloaded: 1, stopped: false,
      failed: [{ filename: "ab_1.webp", error: "superseded" }, { filename: "ab_3.jpg", error: "unavailable 日本語" }],
      skipped: [{ filename: "ab_2.mp4", bytes: 1000 }],
      downloadedDetails: [{ filename: "ab_1.webp", bytes: 777, sha256: "abc" }],
    };
    const manifest = await buildMediaManifest(media.jobs, result);
    await publishArchive(dir, archive, manifest);
    expect(readFileSync(join(dir, "likes.json"), "utf8")).toBe(JSON.stringify({ ...archive, media_manifest: manifest }, null, 2) + "\n");
    expect(manifest).toEqual(referenceManifest(media.jobs, result));
    expect(manifest.map(entry => entry.status).sort()).toEqual(["downloaded", "failed", "present", "present", "skipped"]);
  });

  it("streams both social lists with exact JSON bytes, row order and empty replacements", async () => {
    const dir = join(useTempStateRoot(), "me", "social-2026-11-25");
    const captured = "2026-11-25T00:00:00.000Z";
    const users = [
      { user_id: "12", handle: "one", name: "日本語🌸\nquoted \"name\"", observed_at: captured },
      { user_id: "10", handle: "two", name: null, observed_at: captured },
    ];
    for (const kind of ["following", "followers"] as const) {
      for (const entries of [users, []]) {
        const value = { account_id: "42", captured_at: captured, count: entries.length, users: entries };
        await publishSocialList(dir, kind, "42", captured, entries);
        const path = join(dir, kind + ".json");
        expect(readFileSync(path, "utf8")).toBe(JSON.stringify(value, null, 2) + "\n");
        expect(statSync(path).mode & 0o777).toBe(0o644 & ~process.umask());
      }
    }
    expect(readdirSync(dir).sort()).toEqual(["followers.json", "following.json"]);
  });

  it("keeps the previous social list if the stream ends before its declared row count", () => {
    const dir = useTempStateRoot();
    const path = join(dir, "followers.json");
    writeFileSync(path, "previous");
    const checkout = join(import.meta.dirname, "../..");
    const result = spawnSync(join(checkout, "xsh/run"), [join(checkout, "x-archive/publish.xsh"), dir, "followers", "initial"], {
      encoding: "utf8", input: '4\n"42"3\n"t"2\n2\n{}', timeout: 10000,
    });
    expect(result.status, result.stderr).toBe(1);
    expect(readFileSync(path, "utf8")).toBe("previous");
    expect(readdirSync(dir)).toEqual(["followers.json"]);
  });

  it("publishes a single post larger than 16 MiB with exact UTF-8 bytes", async () => {
    const dir = useTempStateRoot();
    const store = new FsLikesStore("42");
    const { archive } = await store.archive();
    await publishArchive(dir, archive);
    const path = join(dir, "likes.json");
    expect(readFileSync(path, "utf8")).toBe(JSON.stringify(archive, null, 2) + "\n");
    const large = Schema.decodeUnknownSync(BookmarkSchema)({ ...post("1", "a".repeat(17 * 1024 * 1024) + "🌸") });
    const value = { ...archive, likes: [large] };
    await publishArchive(dir, value);
    expect(readFileSync(path).equals(Buffer.from(JSON.stringify(value, null, 2) + "\n"))).toBe(true);
  });

  it("rejects interrupted or trailing frames without replacing the archive or leaving staging files", () => {
    const dir = useTempStateRoot();
    const path = join(dir, "likes.json");
    writeFileSync(path, "previous");
    const checkout = join(import.meta.dirname, "../..");
    for (const input of ["2\n{}1\n8\n{}", "2\n{}0\n", "2\n{}0\ncommit\nextra"]) {
      const result = spawnSync(join(checkout, "xsh/run"), [join(checkout, "x-archive/publish.xsh"), dir, "likes", "initial"], {
        encoding: "utf8", input, timeout: 10000,
      });
      expect(result.status, result.stderr).toBe(1);
      expect(readFileSync(path, "utf8")).toBe("previous");
      expect(readdirSync(dir)).toEqual(["likes.json"]);
    }
  });

  it("streams manifest entries beyond the default subprocess buffer in job order", async () => {
    const jobs = Array.from({ length: 1800 }, (_, index) => ({
      tweet_id: "42", index, filename: "42_" + index + ".jpg", kind: "photo" as const,
      url: "https://example.org/" + "a".repeat(600) + "/" + index,
    }));
    const outcome = {
      total: jobs.length, downloaded: 0, stopped: true, failed: [], skipped: [], downloadedDetails: [],
    };
    expect(await buildMediaManifest(jobs, outcome)).toEqual(referenceManifest(jobs, outcome));
  });

  it("keeps missing or invalid scan state distinct from corrupt post data", async () => {
    useTempStateRoot();
    const store = new FsLikesStore("42");
    const db = new DatabaseSync(collectionDbPath("42", "likes"));
    try {
      const update = db.prepare("INSERT OR REPLACE INTO scan_state VALUES ('scan', ?)");
      for (const state of ["{", JSON.stringify({
        started_at: "a", updated_at: "b", likes: "complete", reason: "done", cursors: { next: 2 },
      })]) {
        update.run(state);
        expect((await store.archive()).archive.export_metadata.collection).toEqual({ likes: "not_checked", reason: "not_scanned" });
      }
      db.exec("INSERT INTO posts (tweet_id, json) VALUES ('1', 'broken')");
      await expect(store.archive()).rejects.toThrow(/archive export/);
    } finally { db.close(); }
  });

  it("streams an export larger than one SQLite response", async () => {
    useTempStateRoot();
    const store = new FsLikesStore("42");
    const db = new DatabaseSync(collectionDbPath("42", "likes"));
    try {
      const insert = db.prepare("INSERT INTO posts (tweet_id, json, raw_tweet) VALUES (?, ?, ?)");
      const raw = JSON.stringify({ future: "x".repeat(1024 * 1024) });
      for (let i = 0; i < 17; i++) insert.run(String(i), JSON.stringify(post(String(i), "saved")), raw);
    } finally { db.close(); }
    const { archive: result } = await store.archive();
    expect(result.likes).toHaveLength(17);
    expect(result.likes[16]?.raw_tweet).toEqual({ future: "x".repeat(1024 * 1024) });
  }, 15000);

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
