import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTempDir } from "../../lib/test/tmp.ts";
import { newRun } from "../src/observation.ts";
import type { DiscoveredPost } from "../src/post.ts";
import { contentHash, DiscoveryStore } from "../src/store.ts";

let directory: string;
let store: DiscoveryStore;

beforeEach(() => {
  directory = makeTempDir("x-discovery-store-");
  store = new DiscoveryStore(join(directory, "discovery.db"));
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function post(id: string, favoriteCount = 0): DiscoveredPost {
  return {
    tweet_id: id,
    author_id: "900",
    author_handle: "dave",
    author_name: null,
    created_at: "",
    full_text: "criterion",
    lang: "en",
    urls: [],
    favorite_count: favoriteCount,
    retweet_count: 0,
    relationship: { kind: "original", source_tweet_id: null, source_handle: null },
    observed_at: "2026-11-25T00:00:00.000Z",
  };
}

function commit(runId: string, page: number, cursor: string | null, posts: DiscoveredPost[], accountId = "1725684628491739136") {
  store.commitPage({
    runId,
    accountId,
    feed: "home-for-you",
    page,
    data: { data: { page } },
    posts,
    cursor,
    accounting: { total: posts.length, posts: posts.length, cursors: 1, nonPost: 0, unavailable: 0, unsupported: 0, postBearingUnsupported: 0, modulePosts: 0 },
  });
}

describe("DiscoveryStore", () => {
  it("commits a page transactionally and is idempotent for retries", () => {
    const run = newRun("1725684628491739136", "home-for-you", 5);
    store.beginRun(run);
    commit(run.runId, 1, "next", [post("1")]);
    commit(run.runId, 1, "next", [post("1")]);
    expect(store.allPosts().map((record) => record.tweet_id)).toEqual(["1"]);
    expect(store.observations(run.runId)).toHaveLength(1);
    expect(store.readCheckpoint(run.runId)).toBe("next");
    expect(store.rawPage(run.runId, 1)).toEqual({ data: { page: 1 } });
    expect(store.accounting(run.runId, 1)).toMatchObject({ posts: 1 });
  });

  it("compacts run pages into a verified block without losing access", () => {
    const run = newRun("1725684628491739136", "home-for-you", 5);
    store.beginRun(run);
    commit(run.runId, 1, "next", [post("1")]);
    commit(run.runId, 2, "next", [post("2")]);
    expect(store.compactRunPages(run.runId)).toBe(2);
    expect(store.compactedPage(run.runId, 1)).toEqual({ data: { page: 1 } });
    expect(store.compactedPage(run.runId, 2)).toEqual({ data: { page: 2 } });
    expect(store.compactedPage(run.runId, 3)).toBeNull();
    expect(store.rawPage(run.runId, 1)).toEqual({ data: { page: 1 } });
    expect(store.rawPage(run.runId, 2)).toEqual({ data: { page: 2 } });
    expect(store.compactRunPages("no-such-run")).toBe(0);
  });

  it("hashes content without engagement counts or tweet id", () => {
    expect(contentHash(post("1", 3))).toBe(contentHash(post("1", 99)));
    expect(contentHash(post("1"))).toBe(contentHash(post("2")));
    const changed = { ...post("1"), full_text: "a different film" };
    expect(contentHash(changed)).not.toBe(contentHash(post("1")));
  });

  it("allows one job lock per account until released", () => {
    const run = newRun("1725684628491739136", "home-for-you", 5);
    expect(store.acquireJobLock(run.accountId, run.runId)).toBe(true);
    expect(store.acquireJobLock(run.accountId, "another-run")).toBe(false);
    store.releaseJobLock(run.accountId, run.runId);
    expect(store.acquireJobLock(run.accountId, "another-run")).toBe(true);
  });

  it("takes over a stale lease without a human", () => {
    const started = "2026-11-25T00:00:00.000Z";
    const later = "2026-11-25T00:11:00.000Z";
    expect(store.acquireJobLock("900", "dead-run", started)).toBe(true);
    expect(store.acquireJobLock("900", "fresh-run", "2026-11-25T00:05:00.000Z")).toBe(false);
    expect(store.acquireJobLock("900", "fresh-run", later)).toBe(true);
  });

  it("keeps each appearance of a post with its own page and entry identity", () => {
    const run = newRun("1725684628491739136", "home-for-you", 5);
    store.beginRun(run);
    commit(run.runId, 1, "next", [post("100"), post("101")]);
    commit(run.runId, 2, null, [{ ...post("102"), entry_id: "entry-102" }, { ...post("100"), entry_id: "entry-100-again" }]);
    const observations = store.observations(run.runId);
    expect(observations).toHaveLength(4);
    expect(observations.map((entry) => [entry.page, entry.tweetId, entry.entryId])).toEqual([
      [1, "100", "tweet-100"],
      [1, "101", "tweet-101"],
      [2, "102", "entry-102"],
      [2, "100", "entry-100-again"],
    ]);
  });

  it("renews a live lease and refuses writes after a takeover", () => {
    const account = "900";
    const first = newRun(account, "home-for-you", 5);
    expect(store.acquireJobLock(account, first.runId, "2026-11-25T00:00:00.000Z")).toBe(true);
    store.beginRun(first);
    store.renewJobLock(account, first.runId, "2026-11-25T00:09:00.000Z");
    expect(store.acquireJobLock(account, "second", "2026-11-25T00:14:00.000Z")).toBe(false);
    expect(store.acquireJobLock(account, "second", "2026-11-25T00:20:00.000Z")).toBe(true);
    expect(() => commit(first.runId, 1, null, [post("1")], account)).toThrow("taken over");
    expect(() => store.finishRun(first.runId, "budget_reached")).toThrow("taken over");
  });

  it("refuses to finish a run whose lease has expired", () => {
    const account = "900";
    const run = newRun(account, "home-for-you", 5);
    expect(store.acquireJobLock(account, run.runId, "2026-11-25T00:00:00.000Z")).toBe(true);
    store.beginRun(run);
    expect(() => store.finishRun(run.runId, "max_pages", "2026-11-25T00:20:00.000Z")).toThrow("expired");
  });

  it("lets profile enrichment write while a home run owns the lease", () => {
    const account = "1725684628491739136";
    store.acquireJobLock(account, "collect-run");
    const profile = newRun(account, "profile", 2);
    store.beginRun(profile);
    expect(() => store.commitPage({
      runId: profile.runId,
      accountId: account,
      feed: "profile",
      page: 1,
      data: { data: {} },
      posts: [post("1")],
      cursor: null,
      accounting: { total: 1, posts: 1, cursors: 0, nonPost: 0, unavailable: 0, unsupported: 0, postBearingUnsupported: 0, modulePosts: 0 },
    })).not.toThrow();
    expect(() => store.finishRun(profile.runId, "budget_reached")).not.toThrow();
  });

  it("keeps a failing response and its reason", () => {
    const run = newRun("1725684628491739136", "home-for-you", 5);
    store.beginRun(run);
    store.saveFailure(run.runId, 2, { data: {} }, "shape changed");
    expect(store.failures(run.runId)).toEqual([{ page: 2, detail: "shape changed" }]);
    expect(store.rawPage(run.runId, 2)).toEqual({ data: {} });
  });

  it("caches derivations by input hash and version", () => {
    store.saveDerivation("abc", "topic-1", { score: 4 });
    expect(store.derivation("abc", "topic-1")).toEqual({ score: 4 });
    expect(store.derivation("abc", "topic-2")).toBeNull();
  });

  it("records run start and explicit stop reason", () => {
    const run = newRun("1725684628491739136", "home-following", 2);
    store.beginRun(run);
    store.finishRun(run.runId, "budget_reached");
    expect(store.runs(run.accountId)[0]).toMatchObject({ stopReason: "budget_reached", budgetPages: 2 });
    expect(store.runs(run.accountId)[0]?.endedAt).not.toBeNull();
  });
});

describe("native discovery schema", () => {
  it.each(["", ":memory:"])("initializes a connection-local database at %j", (path) => {
    const local = new DiscoveryStore(path);
    try {
      const run = newRun("42", "home-for-you", 1);
      local.beginRun(run);
      expect(local.runs()).toEqual([run]);
      expect(local.allPosts()).toEqual([]);
    } finally { local.close(); }
  });

  it("reopens an up-to-date WAL database while another writer holds the lock", () => {
    const path = join(directory, "discovery.db");
    const writer = new DatabaseSync(path);
    try {
      expect(writer.prepare("PRAGMA journal_mode").get()).toMatchObject({ journal_mode: "wal" });
      writer.exec("BEGIN IMMEDIATE");
      const reader = new DiscoveryStore(path);
      try { expect(reader.runs()).toEqual([]); } finally { reader.close(); }
    } finally { writer.close(); }
  });

  it("rolls both legacy layouts back on a failed page migration and retries without losing observations", () => {
    const path = join(directory, "legacy.db");
    const db = new DatabaseSync(path);
    try {
      db.exec(`
        CREATE TABLE observations (run_id TEXT, entry_id TEXT, position INTEGER, tweet_id TEXT,
          author_id TEXT, author_handle TEXT, relationship TEXT, observed_at TEXT, PRIMARY KEY(run_id, entry_id));
        INSERT INTO observations VALUES ('run','entry',2,'123',NULL,NULL,'original','then');
        CREATE TABLE raw_pages (run_id TEXT, page INTEGER, json TEXT, PRIMARY KEY(run_id,page));
        INSERT INTO raw_pages VALUES ('run',1,'{"first":true}'), ('run',2,NULL);
      `);
      expect(() => new DiscoveryStore(path)).toThrow(/Incomplete legacy discovery page migration/);
      expect(db.prepare("SELECT name FROM pragma_table_info('observations') WHERE name='page'").get()).toBeUndefined();
      expect(db.prepare("SELECT json FROM raw_pages ORDER BY page").all()).toEqual([{ json: '{"first":true}' }, { json: null }]);
      db.exec("UPDATE raw_pages SET json='{}' WHERE page=2");
      const migrated = new DiscoveryStore(path);
      try {
        expect(migrated.observations("run")).toEqual([{
          runId: "run", page: 0, entryId: "entry", position: 2, tweetId: "123",
          authorId: null, authorHandle: null, relationship: "original", observedAt: "then",
        }]);
        expect(migrated.rawPage("run", 1)).toEqual({ first: true });
        expect(migrated.rawPage("run", 2)).toEqual({});
      } finally { migrated.close(); }
    } finally { db.close(); }
  });
});

describe("raw page storage migration", () => {
  function legacyDatabase(path: string): DatabaseSync {
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE raw_pages (run_id TEXT NOT NULL, page INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (run_id, page))");
    return db;
  }

  function rawPageType(path: string): string | undefined {
    const db = new DatabaseSync(path);
    try {
      const columns = db.prepare("PRAGMA table_info(raw_pages)").all() as Array<{ name: string; type: string }>;
      return columns.find((column) => column.name === "json")?.type;
    } finally {
      db.close();
    }
  }

  it("preserves multiple batches and a UTF-8 page larger than the native query limit", () => {
    const path = join(directory, "large-legacy.db");
    const db = legacyDatabase(path);
    const large = "a".repeat(8 * 1024 * 1024 - 2) + "桜" + "b".repeat(8 * 1024 * 1024);
    try {
      const put = db.prepare("INSERT INTO raw_pages VALUES (?, ?, ?)");
      db.exec("BEGIN");
      for (let i = 0; i < 257; i++) put.run("a", i, JSON.stringify({ page: i }));
      put.run("b", 0, JSON.stringify(large));
      db.exec("COMMIT");
    } finally { db.close(); }
    const migrated = new DiscoveryStore(path);
    try {
      for (let i = 0; i < 257; i++) expect(migrated.rawPage("a", i)).toEqual({ page: i });
      expect(migrated.rawPage("b", 0) === large).toBe(true);
    } finally { migrated.close(); }
  });

  it("migrates an empty legacy table before writing compressed pages", () => {
    const path = join(directory, "empty-legacy.db");
    legacyDatabase(path).close();
    const run = newRun("9000000000000000000", "profile", 1);
    const payload = { page: [1, 2, "new"] };
    const initial = new DiscoveryStore(path);
    try {
      initial.beginRun(run);
      initial.commitPage({
        runId: run.runId,
        accountId: run.accountId,
        feed: run.feed,
        page: 1,
        data: payload,
        posts: [],
        cursor: null,
        accounting: { total: 0, posts: 0, cursors: 0, nonPost: 0, unavailable: 0, unsupported: 0, postBearingUnsupported: 0, modulePosts: 0 },
      });
      expect(initial.rawPage(run.runId, 1)).toEqual(payload);
    } finally {
      initial.close();
    }
    for (let reopen = 0; reopen < 2; reopen++) {
      const reopened = new DiscoveryStore(path);
      try {
        expect(reopened.rawPage(run.runId, 1)).toEqual(payload);
      } finally {
        reopened.close();
      }
    }
    expect(rawPageType(path)).toBe("BLOB");
  });

  it("preserves both legacy text and already compressed rows without recompressing", () => {
    const path = join(directory, "mixed-legacy.db");
    const legacy = legacyDatabase(path);
    const original = { page: ["legacy text"] };
    const existing = { page: ["already compressed"] };
    const packed = deflateSync(JSON.stringify(existing));
    try {
      const put = legacy.prepare("INSERT INTO raw_pages (run_id, page, json) VALUES (?, ?, ?)");
      put.run("legacy-run", 1, JSON.stringify(original));
      put.run("legacy-run", 2, packed);
    } finally {
      legacy.close();
    }
    for (let reopen = 0; reopen < 2; reopen++) {
      const migrated = new DiscoveryStore(path);
      try {
        expect(migrated.rawPage("legacy-run", 1)).toEqual(original);
        expect(migrated.rawPage("legacy-run", 2)).toEqual(existing);
      } finally {
        migrated.close();
      }
    }
    expect(rawPageType(path)).toBe("BLOB");
    const db = new DatabaseSync(path);
    try {
      const row = db.prepare("SELECT json FROM raw_pages WHERE run_id = ? AND page = ?").get("legacy-run", 2) as { json: Uint8Array };
      expect(Buffer.from(row.json)).toEqual(packed);
    } finally {
      db.close();
    }
  });
});
