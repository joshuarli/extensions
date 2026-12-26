import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { connect, followingPage, savedShortcodes, close } = vi.hoisted(() => ({
  connect: vi.fn(), followingPage: vi.fn(), savedShortcodes: vi.fn(), close: vi.fn(),
}));
vi.mock("../../instagram-client-core/src/index.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../instagram-client-core/src/index.ts")>(),
  connectInstagram: connect,
}));

import { main } from "../src/main.ts";
import { DatabaseSync } from "node:sqlite";
import { ArchiveDb } from "../src/archive-db.ts";
import { createArchiveFs } from "../src/fs.ts";
import { emptyCollection, encodeCollection } from "../../instagram-archive-core/src/index.ts";
import { InstagramAccountMismatch } from "../../instagram-client-core/src/index.ts";

let root: string;
let out: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ig-command-contract-"));
  out = join(root, "archive");
  followingPage.mockReset().mockResolvedValue({ users: [{ username: "fixture" }], cursor: null });
  savedShortcodes.mockReset().mockResolvedValue(["a"]);
  close.mockReset().mockResolvedValue(undefined);
  connect.mockReset().mockResolvedValue({ accountId: "fixture-account", followingPage, savedShortcodes, close });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("Instagram CLI command admission", () => {
  it.each([
    { args: ["follow", "@fixture"], error: 'Unknown command "follow"' },
    { args: ["get-post", "fixture"], error: 'Unknown command "get-post"' },
    { args: ["following", "--refresh"], error: "Unknown option: --refresh" },
    { args: ["build", "--dry-run"], error: "Unknown option: --dry-run" },
  ])("refuses $args before storage or a browser connection", async ({ args, error }) => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const status = await main([...args, "--out", out]);
    expect({ status, connections: connect.mock.calls.length, wroteArchive: existsSync(out) })
      .toEqual({ status: 2, connections: 0, wroteArchive: false });
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(error));
  });

  it("still requests the following list with the working command", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(await main(["following", "--out", out])).toBe(0);
    expect(connect).toHaveBeenCalledOnce();
    expect(followingPage).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(stdout).toHaveBeenCalledWith("fixture\n");
    expect(existsSync(out)).toBe(false);
  });
});


function quiet() {
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  return stderr;
}

function mockAccount(id: string, codes: string[]) {
  connect.mockResolvedValue({ accountId: id, followingPage, savedShortcodes, close });
  savedShortcodes.mockResolvedValue(codes);
}

function snapshotArchive(): Map<string, string | null> {
  const snapshot = new Map<string, string | null>();
  function walk(directory: string, prefix: string): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name), key = prefix + entry.name;
      if (entry.isDirectory()) {
        snapshot.set(key + "/", null);
        walk(path, key + "/");
      } else if (entry.isSymbolicLink()) {
        snapshot.set(key, "symlink:" + readlinkSync(path));
      } else {
        snapshot.set(key, readFileSync(path).toString("base64"));
      }
    }
  }
  if (existsSync(out)) walk(out, "");
  return snapshot;
}

function dbState() {
  const db = new DatabaseSync(join(out, "archive.db"), { readOnly: true });
  try {
    const version = db.prepare("PRAGMA user_version").get()?.["user_version"],
      account = version === 2 ? db.prepare("SELECT account_id FROM archive_identity").all().map((row) => row["account_id"]) : [];
    return { version, account, posts: db.prepare("SELECT shortcode FROM posts ORDER BY id").all().map((row) => row["shortcode"]) };
  } finally {
    db.close();
  }
}

const legacyPost = { shortcode: "legacy", username: null, postType: "image" as const, caption: null, media: [] };

function seedLegacyDb() {
  mkdirSync(out);
  const db = new ArchiveDb(join(out, "archive.db"));
  try {
    db.commitScan(emptyCollection("saved", "account-saved"), [legacyPost], "2026-11-25T00:00:00Z");
  } finally {
    db.close();
  }
}

describe("Instagram archive account ownership", () => {
  it("refuses a different connected account before changing an existing archive, including resumed jobs", async () => {
    const stderr = quiet();
    mockAccount("owner-A", ["a"]);
    expect(await main(["scan", "--saved", "--out", out])).toBe(0);
    expect(dbState()).toEqual({ version: 2, account: ["owner-A"], posts: ["a"] });
    const fs = createArchiveFs();
    fs.writeText(join(out, "@account-saved", "media", "existing.jpg"), "fixture-image");
    fs.writeText(join(out, "job.json"), JSON.stringify({
      reason: "auth", message: "fixture", operation: "saved", collection: "account-saved", lastCompleted: "a", parkedAt: "2026-11-25T00:00:00Z",
    }));
    const before = snapshotArchive();
    mockAccount("owner-B", ["b"]);
    savedShortcodes.mockClear();
    for (const command of ["scan", "get", "update", "following"]) {
      expect(await main([command, "--resume", "--out", out])).toBe(2);
      expect(snapshotArchive()).toEqual(before);
      expect(connect.mock.calls.at(-1)?.[0]).toMatchObject({ expectedAccountId: "owner-A" });
    }
    expect(savedShortcodes).not.toHaveBeenCalled();
    expect(followingPage).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("--out " + out));
    expect(dbState()).toEqual({ version: 2, account: ["owner-A"], posts: ["a"] });
  });

  it("allows matching owners to continue and rejects contradictory explicit IDs before connecting", async () => {
    quiet();
    mockAccount("owner-A", ["a"]);
    expect(await main(["scan", "--saved", "--out", out])).toBe(0);
    mockAccount("owner-A", ["a", "b"]);
    expect(await main(["scan", "--saved", "--out", out])).toBe(0);
    expect(dbState()).toEqual({ version: 2, account: ["owner-A"], posts: ["a", "b"] });
    const before = snapshotArchive();
    connect.mockClear();
    expect(await main(["scan", "--saved", "--out", out, "--expected-account-id", "owner-B"])).toBe(2);
    expect(connect).not.toHaveBeenCalled();
    expect(snapshotArchive()).toEqual(before);
    expect(await main(["following", "--out", out])).toBe(0);
    expect(connect.mock.calls.at(-1)?.[0]).toMatchObject({ expectedAccountId: "owner-A" });
    expect(snapshotArchive()).toEqual(before);
  });

  it("preserves the typed session mismatch and creates nothing for a wrong explicitly expected account", async () => {
    const stderr = quiet();
    connect.mockRejectedValue(new InstagramAccountMismatch("owner-A", "owner-B"));
    expect(await main(["scan", "--saved", "--out", out, "--expected-account-id", "owner-A"])).toBe(2);
    expect(existsSync(out)).toBe(false);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("--out " + out));
    expect(stderr).not.toHaveBeenCalledWith(expect.stringContaining("job parked"));
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({ expectedAccountId: "owner-A" }));
  });

  it("leaves nonempty v1 archives unbound until the operator's explicit verified owner is admitted", async () => {
    quiet();
    seedLegacyDb();
    const initial = readFileSync(join(out, "archive.db"));
    expect(await main(["info", "--out", out])).toBe(0);
    expect(readFileSync(join(out, "archive.db")).equals(initial)).toBe(true);
    expect(dbState()).toEqual({ version: 1, account: [], posts: ["legacy"] });
    const before = snapshotArchive();
    expect(await main(["scan", "--saved", "--out", out])).toBe(2);
    expect(connect).not.toHaveBeenCalled();
    expect(snapshotArchive()).toEqual(before);
    expect(await main(["following", "--out", out])).toBe(0);
    expect(snapshotArchive()).toEqual(before);
    mockAccount("owner-B", ["wrong"]);
    expect(await main(["scan", "--saved", "--out", out, "--expected-account-id", "owner-A"])).toBe(2);
    expect(snapshotArchive()).toEqual(before);
    mockAccount("owner-A", ["legacy", "new"]);
    expect(await main(["scan", "--saved", "--out", out, "--expected-account-id", "owner-A"])).toBe(0);
    expect(dbState()).toEqual({ version: 2, account: ["owner-A"], posts: ["legacy", "new"] });
    const owned = readFileSync(join(out, "archive.db"));
    expect(await main(["info", "--out", out])).toBe(0);
    expect(readFileSync(join(out, "archive.db")).equals(owned)).toBe(true);
  });

  it("recognizes pre-SQLite legacy content without importing or binding on following or rejected scans", async () => {
    quiet();
    const fs = createArchiveFs(), dir = join(out, "@account-saved");
    fs.writeText(join(dir, "state.json"), encodeCollection(emptyCollection("saved", "account-saved")));
    fs.writeText(join(dir, "records.jsonl"), JSON.stringify(legacyPost) + "\n");
    fs.writeText(join(dir, "media", "old.jpg"), "fixture-image");
    const before = snapshotArchive();
    expect(await main(["scan", "--saved", "--out", out])).toBe(2);
    expect(connect).not.toHaveBeenCalled();
    expect(await main(["following", "--out", out])).toBe(0);
    expect(snapshotArchive()).toEqual(before);
    expect(existsSync(join(out, "archive.db"))).toBe(false);
    mockAccount("owner-B", ["wrong"]);
    expect(await main(["scan", "--saved", "--out", out, "--expected-account-id", "owner-A"])).toBe(2);
    expect(snapshotArchive()).toEqual(before);
    mockAccount("owner-A", ["legacy", "new"]);
    expect(await main(["scan", "--saved", "--out", out, "--expected-account-id", "owner-A"])).toBe(0);
    expect(dbState()).toEqual({ version: 2, account: ["owner-A"], posts: ["legacy", "new"] });
    for (const [path, bytes] of before) {
      if (bytes !== null) expect(readFileSync(join(out, path)).toString("base64")).toBe(bytes);
    }
  });

  it("does not silently bind the older unflattened archive layout or an orphaned media collection", async () => {
    quiet();
    const fs = createArchiveFs();
    for (const directory of ["ig-legacy/collections/saved/media", "collections/saved/media", "@orphan/media"]) {
      fs.writeText(join(out, directory, "old.jpg"), "fixture-image");
      const before = snapshotArchive();
      expect(await main(["scan", "--saved", "--out", out])).toBe(2);
      expect(connect).not.toHaveBeenCalled();
      expect(snapshotArchive()).toEqual(before);
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("treats symlinked, dangling and non-directory legacy collection names as ambiguous, without following them", async () => {
    quiet();
    const fs = createArchiveFs(), target = join(root, "historical");
    fs.writeText(join(target, "media", "owner.jpg"), "fixture-image");
    for (const marker of ["symlink", "dangling", "file"]) {
      mkdirSync(out);
      const path = join(out, "@account-saved");
      if (marker === "symlink") symlinkSync(target, path, "dir");
      else if (marker === "dangling") symlinkSync(join(root, "absent"), path, "dir");
      else fs.writeText(path, "legacy marker");
      const before = snapshotArchive();
      expect(await main(["scan", "--saved", "--out", out])).toBe(2);
      expect(connect).not.toHaveBeenCalled();
      expect(snapshotArchive()).toEqual(before);
      expect(readFileSync(join(target, "media", "owner.jpg"), "utf8")).toBe("fixture-image");
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("refuses a symlinked or nonregular database leaf before connecting or touching its target", async () => {
    quiet();
    const target = join(root, "other.db"), db = new ArchiveDb(target);
    db.close();
    const targetBytes = readFileSync(target);
    for (const marker of ["symlink", "dangling", "directory"]) {
      mkdirSync(out);
      const leaf = join(out, "archive.db");
      if (marker === "symlink") symlinkSync(target, leaf, "file");
      else if (marker === "dangling") symlinkSync(join(root, "absent.db"), leaf, "file");
      else mkdirSync(leaf);
      const before = snapshotArchive();
      expect(await main(["scan", "--saved", "--out", out])).toBe(1);
      expect(connect).not.toHaveBeenCalled();
      expect(snapshotArchive()).toEqual(before);
      expect(readFileSync(target).equals(targetBytes)).toBe(true);
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("checks ambiguous job markers before reading them, and preserves regular parked-job resume", async () => {
    const stderr = quiet(), fs = createArchiveFs(), target = join(root, "outside");
    const job = join(out, "job.json");
    fs.writeText(target, "not a parked job");
    mkdirSync(out);
    symlinkSync(target, job, "file");
    const marker = snapshotArchive();
    expect(await main(["scan", "--saved", "--out", out])).toBe(2);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("predates account ownership"));
    expect(await main(["scan", "--saved", "--out", out, "--expected-account-id", "owner-A"])).toBe(2);
    expect(await main(["following", "--out", out])).toBe(2);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("parked job must be a regular file"));
    expect(connect).not.toHaveBeenCalled();
    expect(snapshotArchive()).toEqual(marker);
    expect(readFileSync(target, "utf8")).toBe("not a parked job");

    rmSync(job);
    fs.writeText(job, JSON.stringify({
      reason: "auth", message: "fixture", operation: "saved", collection: "account-saved", lastCompleted: null, parkedAt: "2026-11-25T00:00:00Z",
    }));
    const parked = snapshotArchive();
    expect(await main(["scan", "--saved", "--out", out, "--expected-account-id", "owner-A"])).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("Pass --resume"));
    expect(connect).not.toHaveBeenCalled();
    expect(snapshotArchive()).toEqual(parked);
    mockAccount("owner-A", ["a"]);
    expect(await main(["scan", "--saved", "--out", out, "--expected-account-id", "owner-A", "--resume"])).toBe(0);
    expect(dbState()).toEqual({ version: 2, account: ["owner-A"], posts: ["a"] });
    expect(existsSync(job)).toBe(false);
  });

  it("retains an explicitly selected archive root directory symlink", async () => {
    quiet();
    const actualRoot = join(root, "actual-archive");
    mkdirSync(actualRoot);
    symlinkSync(actualRoot, out, "dir");
    mockAccount("owner-A", ["a"]);
    expect(await main(["scan", "--saved", "--out", out])).toBe(0);
    expect(dbState()).toEqual({ version: 2, account: ["owner-A"], posts: ["a"] });
    expect(existsSync(join(actualRoot, "archive.db"))).toBe(true);
  });

  it("auto-binds an empty v1 archive on its first valid account-authenticated write, never on following", async () => {
    quiet();
    expect(await main(["info", "--out", out])).toBe(0);
    expect(dbState()).toEqual({ version: 1, account: [], posts: [] });
    const before = snapshotArchive();
    mockAccount("owner-A", ["a"]);
    expect(await main(["following", "--out", out, "--expected-account-id", "owner-A"])).toBe(0);
    expect(snapshotArchive()).toEqual(before);
    expect(await main(["scan", "--saved", "--out", out])).toBe(0);
    expect(dbState()).toEqual({ version: 2, account: ["owner-A"], posts: ["a"] });
  });

  it("rereads ownership under the lock if another account binds during connection", async () => {
    quiet();
    let resumeA: () => void = () => {};
    let connectedA: () => void = () => {};
    const waiting = new Promise<void>((resolve) => { resumeA = resolve; }),
      reached = new Promise<void>((resolve) => { connectedA = resolve; }),
      savedA = vi.fn(async () => ["a"]),
      savedB = vi.fn(async () => ["b"]);
    connect.mockImplementationOnce(async () => {
      connectedA();
      await waiting;
      return { accountId: "owner-A", savedShortcodes: savedA, close };
    }).mockResolvedValueOnce({ accountId: "owner-B", savedShortcodes: savedB, close });
    const first = main(["scan", "--saved", "--out", out]);
    await reached;
    try {
      expect(await main(["scan", "--saved", "--out", out])).toBe(0);
      expect(dbState()).toEqual({ version: 2, account: ["owner-B"], posts: ["b"] });
      const before = snapshotArchive();
      resumeA();
      expect(await first).toBe(2);
      expect(snapshotArchive()).toEqual(before);
      expect(savedA).not.toHaveBeenCalled();
      expect(savedB).toHaveBeenCalledOnce();
    } finally {
      resumeA();
      await first;
    }
  });

  it("does not treat a malformed owned schema as an unbound new archive", async () => {
    quiet();
    mockAccount("owner-A", ["a"]);
    expect(await main(["scan", "--saved", "--out", out])).toBe(0);
    const db = new DatabaseSync(join(out, "archive.db"));
    db.exec("DELETE FROM archive_identity");
    db.close();
    const before = snapshotArchive();
    connect.mockClear();
    expect(await main(["scan", "--saved", "--out", out])).toBe(1);
    expect(connect).not.toHaveBeenCalled();
    expect(snapshotArchive()).toEqual(before);
  });
});
