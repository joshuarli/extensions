import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTempDir } from "../../lib/test/tmp.ts";
import { appendFinds, markFollowed, readLedger, type FindRecord } from "../src/ledger.ts";

let directory: string;
let path: string;

function record(id: string): FindRecord {
  return {
    tweet_id: id,
    author_id: "900",
    author_handle: "dave",
    source_url: "https://x.com/dave/status/" + id,
    topic_score: 4,
    links: [],
    note: "a film",
    discovered_at: "2026-11-25T00:00:00.000Z",
    status: "seen",
  };
}

beforeEach(() => {
  directory = makeTempDir("x-discovery-ledger-");
  path = join(directory, "finds.jsonl");
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("find ledger", () => {
  it("appends once and records follows atomically", () => {
    expect(appendFinds(path, [record("1"), record("1")])).toEqual({ added: 1, duplicates: 1 });
    expect(markFollowed(path, ["900"])).toBe(1);
    expect(readLedger(path)[0]).toMatchObject({ status: "followed" });
    expect(readLedger(path)[0]?.followed_at).toBeTruthy();
  });

  it("clears a stale followed status when X reports an unfollow", async () => {
    appendFinds(path, [record("1")]);
    markFollowed(path, ["900"]);
    const { setFollowState } = await import("../src/ledger.ts");
    expect(setFollowState(path, ["900"], "seen")).toBe(1);
    expect(readLedger(path)[0]).toMatchObject({ status: "seen" });
    expect(readLedger(path)[0]?.followed_at).toBeUndefined();
  });

  it("opens a new nested ledger parent before locking", () => {
    const nested = join(directory, "nested", "new", "finds.jsonl");
    expect(markFollowed(nested, ["900"])).toBe(0);
    expect(appendFinds(nested, [record("1")])).toEqual({ added: 1, duplicates: 0 });
    expect(markFollowed(nested, ["900"])).toBe(1);
    expect(readLedger(nested)[0]).toMatchObject({ status: "followed" });
  });

  it("reports an invalid parent instead of retrying mkdir", () => {
    const notDirectory = join(directory, "not-directory");
    writeFileSync(notDirectory, "not a directory");
    expect(() => markFollowed(join(notDirectory, "finds.jsonl"), ["900"])).toThrow(expect.objectContaining({ code: "EEXIST" }));
  });

  it.skipIf(process.getuid === undefined || process.getuid() === 0)("surfaces denied lock creation as EACCES", () => {
    chmodSync(directory, 0o555);
    try {
      expect(() => markFollowed(path, ["900"])).toThrow(expect.objectContaining({ code: "EACCES" }));
    } finally {
      chmodSync(directory, 0o755);
    }
  });

  it("waits for an existing fresh legacy lock directory to be released", async () => {
    writeFileSync(path, JSON.stringify(record("1")) + "\n");
    const lock = path + ".lock";
    mkdirSync(lock);
    const child = spawn(process.execPath, [
      "-e", 'setTimeout(() => require("node:fs").rmdirSync(process.argv[1]), 150)', lock,
    ], { stdio: "ignore" });
    const exited = once(child, "exit");
    try {
      expect(markFollowed(path, ["900"])).toBe(1);
      expect(await exited).toEqual([0, null]);
      expect(readLedger(path)[0]).toMatchObject({ status: "followed" });
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  });

  it("refuses a nonempty file in the lock path without removing it", () => {
    const lock = path + ".lock";
    writeFileSync(lock, "not a lock directory");
    expect(() => markFollowed(path, ["900"])).toThrow(expect.objectContaining({ code: "EEXIST" }));
    expect(readFileSync(lock, "utf8")).toBe("not a lock directory");
  });

  it("uses the same path so a legacy writer refuses the persistent lock", () => {
    appendFinds(path, [record("1")]);
    const lock = path + ".lock";
    const original = lstatSync(lock);
    expect(original.isFile()).toBe(true);
    expect(original.size).toBe(0);
    // The old directory protocol only proceeds past EEXIST for a directory.
    expect(() => mkdirSync(lock)).toThrow(expect.objectContaining({ code: "EEXIST" }));
    expect(lstatSync(lock).isDirectory()).toBe(false);
    expect(lstatSync(lock).ino).toBe(original.ino);
  });

  it.skipIf(process.platform === "win32")("refuses a symbolic lock without changing its target", () => {
    const lock = path + ".lock";
    const other = join(directory, "unrelated");
    writeFileSync(other, "");
    symlinkSync(other, lock);
    expect(() => markFollowed(path, ["900"])).toThrow(expect.objectContaining({ code: "EEXIST" }));
    expect(lstatSync(lock).isSymbolicLink()).toBe(true);
    expect(readFileSync(other, "utf8")).toBe("");
  });

  it("does not take over an old legacy directory", () => {
    const lock = path + ".lock";
    mkdirSync(lock);
    const past = new Date(Date.now() - 61_000);
    utimesSync(lock, past, past);
    expect(() => markFollowed(path, ["900"])).toThrow("stop all older writers before removing it");
    // It remains untouched and can only be removed after an explicit migration.
    expect(() => mkdirSync(lock)).toThrow(expect.objectContaining({ code: "EEXIST" }));
  });

  it("reports a torn record with its line number instead of a raw syntax error", () => {
    writeFileSync(path, '{"tweet_id":\n');
    expect(() => readLedger(path)).toThrow("Corrupt find record at line 1");
  });
});
