import { decodeProfilePage } from "../src/home.ts";
import { CollectionStore } from "../src/store.ts";
import { spawnSync, execFile } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { lockArchiveFile } from "../../lib/archive-lock.ts";
import { mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTempDir } from "../../lib/test/tmp.ts";
import {
  DiscoveryStore,
  loadProject,
  newRun,
  parseProfileSample,
  readLedger,
  type DiscoveredPost,
} from "../../x-discovery-core/src/index.ts";
import { bootstrapCandidates, buildReport, deriveFindings, trackFinds } from "./reference.ts";

let directory: string;
let store: DiscoveryStore;

function post(id: string, text: string, handle: string, authorId: string): DiscoveredPost {
  return {
    tweet_id: id,
    author_id: authorId,
    author_handle: handle,
    author_name: null,
    created_at: "",
    full_text: text,
    lang: "en",
    urls: id === "1" ? [{ url: "https://mega.nz/file/one", display_url: "mega.nz" }] : [],
    favorite_count: 0,
    retweet_count: 0,
    relationship: { kind: "original", source_tweet_id: null, source_handle: null },
    observed_at: "2026-11-25T00:00:00.000Z",
  };
}

beforeEach(() => {
  directory = makeTempDir("x-discovery-cli-");
  writeFileSync(join(directory, "node"), "#!/bin/sh\nexit 91\n", { mode: 0o755 });
  store = new DiscoveryStore(join(directory, "discovery.db"));
  const run = newRun("1725684628491739136", "home-for-you", 5);
  store.beginRun(run);
  store.commitPage({
    runId: run.runId,
    accountId: run.accountId,
    feed: run.feed,
    page: 1,
    data: { data: {} },
    posts: [post("1", "Criterion and MUBI tonight", "dave", "900")],
    cursor: null,
    accounting: { total: 1, posts: 1, cursors: 0, nonPost: 0, unavailable: 0, unsupported: 0, postBearingUnsupported: 0, modulePosts: 0 },
  });
  store.close();
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("deriveFindings", () => {
  it("writes topics, links and an explainable ranked account file", async () => {
    const summary = await deriveFindings({ outDir: directory, project: loadProject("movies") });
    expect(summary).toMatchObject({ posts: 1, topics: 1, links: 1, accounts: 1, cached: false });
    const accounts = JSON.parse(readFileSync(join(directory, "accounts.json"), "utf8")) as Array<Record<string, unknown>>;
    expect(accounts[0]).toMatchObject({ handle: "dave", relevant_posts: 1, resource_links: 1 });
    expect(JSON.stringify(accounts)).toContain("https://x.com/dave/status/1");
    const second = await deriveFindings({ outDir: directory, project: loadProject("movies") });
    expect(second.cached).toBe(true);
  });

  it("builds a report from saved findings", async () => {
    await deriveFindings({ outDir: directory, project: loadProject("movies") });
    expect(buildReport(directory)).toContain("@dave");
  });

  it("invalidates the derivation cache when a post's author is corrected", async () => {
    await deriveFindings({ outDir: directory, project: loadProject("movies") });
    const corrected = {
      ...post("1", "Criterion and MUBI tonight", "dave", "900"),
      author_handle: "correct_author",
      observed_at: "2026-11-25T00:00:01.000Z",
    };
    const store = new DiscoveryStore(join(directory, "discovery.db"));
    const run = newRun("1725684628491739136", "home-for-you", 5);
    store.beginRun(run);
    store.commitPage({
      runId: run.runId,
      accountId: run.accountId,
      feed: run.feed,
      page: 2,
      data: { data: {} },
      posts: [corrected],
      cursor: null,
      accounting: { total: 1, posts: 1, cursors: 0, nonPost: 0, unavailable: 0, unsupported: 0, postBearingUnsupported: 0, modulePosts: 0 },
    });
    store.close();
    const second = await deriveFindings({ outDir: directory, project: loadProject("movies") });
    expect(second.cached).toBe(false);
    const accounts = JSON.parse(readFileSync(join(directory, "accounts.json"), "utf8")) as Array<Record<string, unknown>>;
    expect(accounts.map((account) => account["handle"])).toContain("correct_author");
  });

  it("tracks every qualifying post, not just the first three presentation examples", async () => {
    const store = new DiscoveryStore(join(directory, "discovery.db"));
    const run = newRun("1725684628491739136", "home-for-you", 5);
    store.beginRun(run);
    const posts: DiscoveredPost[] = [
      { ...post("10", "criterion mubi", "dave", "900"), urls: [] },
      { ...post("11", "arthouse mubi", "dave", "900"), urls: [] },
      { ...post("12", "avant-garde film", "dave", "900"), urls: [] },
      { ...post("13", "a short note", "dave", "900"), urls: [{ url: "https://drive.google.com/file/d/lower", display_url: "drive" }] },
    ];
    store.commitPage({
      runId: run.runId,
      accountId: run.accountId,
      feed: run.feed,
      page: 2,
      data: { data: {} },
      posts,
      cursor: null,
      accounting: { total: posts.length, posts: posts.length, cursors: 0, nonPost: 0, unavailable: 0, unsupported: 0, postBearingUnsupported: 0, modulePosts: 0 },
    });
    store.close();
    await deriveFindings({ outDir: directory, project: loadProject("movies") });
    const ledgerPath = join(directory, "finds.jsonl");
    const result = trackFinds({ outDir: directory, project: loadProject("movies"), ledgerPath });
    expect(result.added).toBe(5);
    const records = readLedger(ledgerPath);
    expect(records.map((record) => record.tweet_id)).toContain("13");
    expect(records.find((record) => record.tweet_id === "13")?.links).toContain("https://drive.google.com/file/d/lower");
  });
});

const dl = join(import.meta.dirname, "../../dl");
const native = (args: string[], env = {}) => spawnSync(dl, ["x", "discover", ...args, "--out", directory], {
  encoding: "utf8", env: { ...process.env, PATH: directory + ":" + process.env["PATH"], ...env },
});

it("runs the standalone local commands against the same saved data as dl", () => {
  const entry = join(import.meta.dirname, "../src/cli.ts");
  const direct = (command: string) => spawnSync(process.execPath, [entry, command, "--out", directory], {
    encoding: "utf8", env: { ...process.env, X_ARCHIVE_DOWNLOADS: directory }, timeout: 10000,
  });
  for (const command of ["bootstrap", "derive", "report", "track"]) {
    const expected = native([command], { X_ARCHIVE_DOWNLOADS: directory });
    expect(expected.status, expected.stderr).toBe(0);
    const result = direct(command);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(native([command], { X_ARCHIVE_DOWNLOADS: directory }).stdout);
  }
  expect(readLedger(join(directory, "finds.jsonl"))).toHaveLength(1);
  writeFileSync(join(directory, "finds.jsonl"), "broken\n");
  expect(direct("track").status).toBe(1);
}, 30000);

it("renders the stored report and coordinates ledger writes with the Node lock", async () => {
  const project = loadProject("movies");
  await deriveFindings({ outDir: directory, project });
  const report = native(["report"]);
  expect(report.status, report.stderr).toBe(0);
  expect(report.stdout).toBe(buildReport(directory));
  const path = join(directory, "finds.jsonl");
  const unlock = lockArchiveFile(path + ".lock");
  let pending;
  try {
    pending = promisify(execFile)(dl, ["x", "discover", "track", "--out", directory], { timeout: 12000 });
    const first = await Promise.race([pending, new Promise(resolve => setTimeout(() => resolve("waiting"), 450))]);
    expect(first).toBe("waiting");
  } finally {
    unlock();
  }
  expect((await pending).stdout).toBe("added=1 duplicates=0 accounts=1\n");
  expect(readLedger(path)[0]).toMatchObject({ tweet_id: "1", author_handle: "dave", status: "seen" });
  expect(trackFinds({ outDir: directory, project })).toMatchObject({ added: 0, duplicates: 1 });
  expect(native(["track"]).stdout).toBe("added=0 duplicates=1 accounts=1\n");
  writeFileSync(path, "broken\n");
  expect(native(["track"]).status).toBe(1);
  expect(readFileSync(path, "utf8")).toBe("broken\n");
});

it("bootstraps one candidate from a bookmark and a like without Node", () => {
  for (const source of ["likes", "bookmarks"]) {
    const folder = join(directory, source + "-test");
    mkdirSync(folder);
    writeFileSync(join(folder, source + ".json"), JSON.stringify({
      [source]: [{ tweet_id: "1", author: { user_id: "900", screen_name: "dave" }, full_text: source }],
    }));
  }
  const result = native(["bootstrap"], { X_ARCHIVE_DOWNLOADS: directory });
  expect(result.status, result.stderr).toBe(0);
  const candidates = JSON.parse(readFileSync(join(directory, "candidates.json"), "utf8"));
  expect(candidates).toEqual([
    { author_id: "900", handle: "dave", posts: 2, sources: ["bookmarks", "likes"], examples: ["bookmarks", "likes"] },
  ]);
  vi.stubEnv("X_ARCHIVE_DOWNLOADS", directory);
  try { expect(candidates).toEqual(bootstrapCandidates(directory)); }
  finally { vi.unstubAllEnvs(); }
});

it("shares project judgments, rank order and cache keys across the native and reference commands", async () => {
  const project = loadProject("movies");
  const files = ["accounts", "topics", "links"];
  const saved = () => files.map(name => JSON.parse(readFileSync(join(directory, name + ".json"), "utf8")));
  const added = new DiscoveryStore(join(directory, "discovery.db"));
  const run = newRun("1725684628491739136", "home-for-you", 5);
  added.beginRun(run);
  const posts: DiscoveredPost[] = [
    { ...post("2", "Another film from MUBI", "dave", "900"), feed: "profile", urls: [], relationship: { kind: "repost", source_handle: "other", source_tweet_id: "3" } },
    { ...post("3", "Festival https://mega.nz/a?z=4&a=hello+here#frag", "Dave", "901"), urls: [] },
    { ...post("4", "A short film at Cannes", "alex", "902"), urls: [] },
  ];
  added.commitPage({
    runId: run.runId, accountId: run.accountId, feed: run.feed, page: 2, data: {}, posts, cursor: null,
    accounting: { total: 3, posts: 3, cursors: 0, nonPost: 0, unavailable: 0, unsupported: 0, postBearingUnsupported: 0, modulePosts: 0 },
  });
  added.close();
  const first = native(["derive"]);
  expect(first.status, first.stderr).toBe(0);
  expect(first.stdout).toBe("posts=4 topics=4 links=2 accounts=3 cached=false\n");
  const actual = saved();
  expect(native(["derive"]).stdout).toContain("cached=true");
  expect((await deriveFindings({ outDir: directory, project })).cached).toBe(true);
  const db = new DatabaseSync(join(directory, "discovery.db"));
  db.exec("DELETE FROM derivations");
  db.close();
  expect((await deriveFindings({ outDir: directory, project })).cached).toBe(false);
  expect(saved()).toEqual(actual);
  expect(native(["report"]).stdout).toBe(buildReport(directory));
});

describe("native discovery transactions", () => {
  const stamp = "2026-12-01T00:00:00.000Z";
  const account = "1725684628491739136";

  function batch(run: ReturnType<typeof newRun>) {
    return {
      runId: run.runId, accountId: account, feed: run.feed, page: 1, cursor: "cursor-雪",
      data: { z: 1, a: ["雪", null, "\n", "🍿"] },
      posts: [
        post("11", "Criterion 🍿\n雪", "abc", "1"),
        { ...post("1", "new version", "def", "2"), entry_id: "entry-1" },
      ],
      accounting: { total: 2, posts: 2, cursors: 1, nonPost: 0, unavailable: 0, unsupported: 0, postBearingUnsupported: 0, modulePosts: 0 },
    };
  }

  it("writes profile samples with the same posts, observations and checkpoint as the SDK", () => {
    const moduleItem = (author: string, id: string) => ({
      entryId: "conversation-tweet-" + id,
      item: { itemContent: { tweet_results: { result: {
        legacy: { user_id_str: author, full_text: "映画", favorite_count: 17,
          entities: { urls: [{ url: "short" }, { expanded_url: "https://example.com" }] } },
      } } } },
    });
    const entries = [
      { entryId: "tweet-10", content: { itemContent: { tweet_results: { result: { __typename: "TweetTombstone" } } } } },
      { entryId: "profile-conversation-1", content: { items: [moduleItem("2", "12"), moduleItem("1", "11")] } },
      { entryId: "cursor-bottom-1", content: { value: "next" } },
    ];
    const instructions = [{ type: "TimelineAddEntries", entries }];
    const data = { data: { user: { result: { timeline_v2: { timeline: { instructions } } } } } };
    const target = join(directory, "profile-native");
    const native = new CollectionStore(target);
    const saved = new DiscoveryStore(join(target, "discovery.db"));
    const sdk = new DiscoveryStore(join(directory, "profile-reference.db"));
    const run = newRun(account, "profile", 1, stamp);
    try {
      for (const [writer, parse] of [[native, decodeProfilePage], [sdk, parseProfileSample]] as const) {
        const page = parse(data, stamp, "1", "candidate");
        if (!page.valid) throw new Error(page.detail);
        expect(page.posts.map(post => post.tweet_id)).toEqual(["10", "11"]);
        expect(page.posts[1]).toMatchObject({
          author_id: "1", author_handle: "candidate", favorite_count: 0,
          urls: [{ url: "https://example.com", display_url: "https://example.com" }],
        });
        writer.beginRun(run);
        writer.commitPage({ runId: run.runId, accountId: account, feed: run.feed, page: 1,
          data, posts: page.posts, cursor: page.nextCursor, accounting: page.accounting });
        expect(writer.readCheckpoint(run.runId)).toBe("next");
      }
      expect(saved.allPosts()).toEqual(sdk.allPosts());
      expect(saved.observations(run.runId)).toEqual(sdk.observations(run.runId));
      expect(saved.accounting(run.runId, 1)).toEqual(sdk.accounting(run.runId, 1));
    } finally { saved.close(); sdk.close(); }
  });

  it("matches SDK content hashes, retries, checkpoints, observations, failures and final status", () => {
    const target = join(directory, "native");
    const native = new CollectionStore(target);
    expect(native.latest).toBeNull();
    const path = join(target, "discovery.db");
    const sdk = new DiscoveryStore(join(directory, "reference.db"));
    const saved = new DiscoveryStore(path);
    const run = newRun(account, "home-following", 2, stamp);
    try {
      for (const writer of [native, sdk]) {
        writer.beginRun(run);
        writer.commitPage(batch(run));
        writer.commitPage(batch(run));
        expect(writer.readCheckpoint(run.runId)).toBe("cursor-雪");
        writer.saveFailure(run.runId, 2, { error: "bad page" }, "invalid");
        writer.finishRun(run.runId, "failed", stamp);
      }
      expect(new CollectionStore(target).latest).toEqual({ accountId: account, feed: run.feed });
      expect(native.postIds()).toEqual(sdk.allPosts().map(p => p.tweet_id));
      expect(saved.allPosts()).toEqual(sdk.allPosts());
      expect(saved.runs()).toEqual(sdk.runs());
      expect(saved.observations(run.runId)).toEqual(sdk.observations(run.runId));
      expect(saved.failures(run.runId)).toEqual(sdk.failures(run.runId));
      expect(saved.accounting(run.runId, 1)).toEqual(sdk.accounting(run.runId, 1));
      for (const page of [1, 2]) expect(saved.rawPage(run.runId, page)).toEqual(sdk.rawPage(run.runId, page));
      sdk.commitPage(batch(run));
      saved.commitPage(batch(run));
      const versions = (file: string) => {
        const db = new DatabaseSync(file);
        try { return db.prepare("SELECT * FROM posts ORDER BY tweet_id, hash").all(); }
        finally { db.close(); }
      };
      expect(versions(path)).toEqual(versions(join(directory, "reference.db")));
    } finally { saved.close(); sdk.close(); }
  });

  it("preserves large responses and optional post fields with a live lease", () => {
    const native = new CollectionStore(directory);
    const run = newRun(account, "home-for-you", 1);
    expect(native.acquireJobLock(account, run.runId)).toBe(true);
    native.beginRun(run);
    const data = { text: "a".repeat(17 * 1024 * 1024) + "雪" };
    const { relationship: _relationship, ...minimal } = post("12", "optional", "user", "4");
    native.commitPage({ ...batch(run), posts: [minimal], data, cursor: null });
    expect(native.readCheckpoint(run.runId)).toBeNull();
    const sdk = new DiscoveryStore(join(directory, "discovery.db"));
    try {
      const saved = sdk.rawPage(run.runId, 1);
      expect(JSON.stringify(saved) === JSON.stringify(data)).toBe(true);
      expect(sdk.observations(run.runId)[0]?.relationship).toBe("original");
      expect(native.postIds()).toContain("12");
    } finally { sdk.close(); }
  });

  it("rejects truncated response bytes before a failure replaces the previous page", () => {
    const native = new CollectionStore(directory);
    const run = newRun(account, "profile", 1);
    native.beginRun(run);
    native.commitPage(batch(run));
    const checkout = join(import.meta.dirname, "../..");
    const result = spawnSync(join(checkout, "xsh/run"), [
      join(checkout, "x-discovery/collection.xsh"), directory, "failure",
    ], {
      encoding: "utf8",
      input: JSON.stringify({ runId: run.runId, page: 1, detail: "invalid", size: 20 }) + "\n{}",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Incomplete discovery response.");
    const saved = new DiscoveryStore(join(directory, "discovery.db"));
    try {
      expect(saved.rawPage(run.runId, 1)).toEqual(batch(run).data);
      expect(saved.failures(run.runId)).toEqual([]);
    } finally { saved.close(); }
  });

  it("rolls back every page row when the final checkpoint write fails", () => {
    const native = new CollectionStore(directory);
    const run = newRun(account, "home-for-you", 2);
    native.beginRun(run);
    const db = new DatabaseSync(join(directory, "discovery.db"));
    try {
      db.exec("CREATE TRIGGER fail_checkpoint BEFORE UPDATE ON checkpoints BEGIN SELECT RAISE(ABORT,'blocked checkpoint'); END");
      expect(() => native.commitPage(batch(run))).toThrow("blocked checkpoint");
      for (const table of ["raw_pages", "page_accounting", "observations"]) {
        expect(db.prepare("SELECT count(*) AS n FROM " + table + " WHERE run_id=?").get(run.runId)).toMatchObject({ n: 0 });
      }
      expect(native.postIds()).toEqual(["1"]);
      expect(native.readCheckpoint(run.runId)).toBeNull();
      db.exec("DROP TRIGGER fail_checkpoint");
      native.commitPage(batch(run));
      expect(native.readCheckpoint(run.runId)).toBe("cursor-雪");
    } finally { db.close(); }
  });

  it("shares the SDK lease, checks expiry and takeover, and lets profile samples proceed", () => {
    const native = new CollectionStore(directory);
    const sdk = new DiscoveryStore(join(directory, "discovery.db"));
    const run = newRun(account, "home-for-you", 1);
    const profile = newRun(account, "profile", 1);
    try {
      native.beginRun(run);
      expect(sdk.acquireJobLock(account, run.runId, "2000-01-01T00:00:00.000Z")).toBe(true);
      expect(() => native.commitPage(batch(run))).toThrow("expired");
      native.renewJobLock(account, run.runId, stamp);
      expect(native.acquireJobLock(account, "other", "2026-12-01T00:09:59.999Z")).toBe(false);
      expect(native.acquireJobLock(account, "other", "2026-12-01T00:10:00.000Z")).toBe(true);
      native.releaseJobLock(account, run.runId);
      expect(() => native.renewJobLock(account, run.runId)).toThrow("lost");
      expect(() => native.commitPage(batch(run))).toThrow("taken over");
      expect(() => native.saveFailure(run.runId, 1, {}, "bad")).toThrow("taken over");
      expect(() => native.finishRun(run.runId, "stopped")).toThrow("taken over");
      expect(sdk.failures(run.runId)).toEqual([]);
      native.beginRun(profile);
      native.commitPage(batch(profile));
      native.finishRun(profile.runId, "done");
      expect(sdk.observations(profile.runId)).toHaveLength(2);
      native.releaseJobLock(account, "other");
      expect(sdk.acquireJobLock(account, run.runId)).toBe(true);
      native.commitPage(batch(run));
      native.finishRun(run.runId, "done");
    } finally { sdk.close(); }
  });
});
