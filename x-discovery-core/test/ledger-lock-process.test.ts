import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { lockArchiveFile } from "../../lib/archive-lock.ts";
import { makeTempDir } from "../../lib/test/tmp.ts";
import { appendFinds, markFollowed, readLedger, type FindRecord } from "../src/ledger.ts";

function record(id: string): FindRecord {
  return {
    tweet_id: id, author_id: "900", author_handle: "fixture",
    source_url: "https://example.invalid/" + id, topic_score: 4,
    links: [], note: "fixture", discovered_at: "2026-11-25T00:00:00.000Z",
    status: "seen",
  };
}

// Stop a real ledger writer inside its critical section, after acquiring the
// actual lock but before it reads and replaces the ledger.
const workerScript = `
  import { createRequire, syncBuiltinESMExports } from "node:module";
  const require = createRequire(import.meta.url);
  const fs = require("node:fs");
  const [module, ledger, attempted, entered, resume, json] = process.argv.slice(1);
  const originalRead = fs.readFileSync;
  fs.readFileSync = (path, ...rest) => {
    if (String(path) === ledger) {
      fs.writeFileSync(entered, "");
      const wait = new Int32Array(new SharedArrayBuffer(4));
      const deadline = performance.now() + 40_000;
      while (!fs.existsSync(resume)) {
        if (performance.now() >= deadline) throw new Error("fixture writer was never resumed");
        Atomics.wait(wait, 0, 0, 25);
      }
    }
    return originalRead(path, ...rest);
  };
  syncBuiltinESMExports();
  const { appendFinds } = await import(module);
  fs.writeFileSync(attempted, "");
  appendFinds(ledger, [JSON.parse(json)]);
`;

type Worker = {
  child: ChildProcess;
  exited: Promise<unknown[]>;
  attempted: string;
  entered: string;
  resume: string;
};

function spawnWriter(directory: string, path: string, id: string): Worker {
  const attempted = join(directory, id + ".attempted");
  const entered = join(directory, id + ".entered");
  const resume = join(directory, id + ".resume");
  const child = spawn(process.execPath, [
    "--input-type=module", "-e", workerScript,
    new URL("../src/ledger.ts", import.meta.url).href, path,
    attempted, entered, resume, JSON.stringify(record(id)),
  ], { stdio: ["ignore", "ignore", "inherit"] });
  return { child, exited: once(child, "exit"), attempted, entered, resume };
}

async function stop(writers: Worker[]): Promise<void> {
  for (const writer of writers) {
    if (writer.child.exitCode === null && writer.child.signalCode === null) writer.child.kill("SIGKILL");
  }
  await Promise.allSettled(writers.map(({ exited }) => exited));
}

it("never lets a paused old writer remove its successor's lock", async () => {
  const directory = makeTempDir("ledger-owner-");
  const path = join(directory, "ledger.jsonl");
  const lock = path + ".lock";
  const writers: Worker[] = [];
  try {
    appendFinds(path, [record("initial")]);
    const old = spawnWriter(directory, path, "old");
    writers.push(old);
    await expect.poll(() => existsSync(old.entered), { timeout: 15_000 }).toBe(true);
    const stale = new Date(Date.now() - 61_000);
    utimesSync(lock, stale, stale);

    const successor = spawnWriter(directory, path, "successor");
    writers.push(successor);
    await expect.poll(() => existsSync(successor.attempted), { timeout: 15_000 }).toBe(true);
    // The contender has started its real call. Keep the original holder
    // paused long enough to detect takeover on the original implementation.
    await new Promise((resolve) => setTimeout(resolve, 750));
    const preempted = existsSync(successor.entered);

    writeFileSync(old.resume, "");
    expect(await old.exited).toEqual([0, null]);
    // If a successor entered after the stale timeout, it is still paused.
    // The old writer must not remove this successor's lock.
    expect({ preempted, lockExists: existsSync(lock) }).toEqual({ preempted: false, lockExists: true });
    await expect.poll(() => existsSync(successor.entered), { timeout: 15_000 }).toBe(true);
    writeFileSync(successor.resume, "");
    expect(await successor.exited).toEqual([0, null]);
    expect(readLedger(path).map(({ tweet_id }) => tweet_id)).toEqual(["initial", "old", "successor"]);
  } finally {
    await stop(writers);
    rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);

it("releases a dead process's lock without deleting its lock file", async () => {
  const directory = makeTempDir("ledger-owner-death-");
  const path = join(directory, "ledger.jsonl");
  const lock = path + ".lock";
  const writers: Worker[] = [];
  try {
    appendFinds(path, [record("initial")]);
    const holder = spawnWriter(directory, path, "dead");
    writers.push(holder);
    await expect.poll(() => existsSync(holder.entered), { timeout: 15_000 }).toBe(true);
    holder.child.kill("SIGKILL");
    expect(await holder.exited).toEqual([null, "SIGKILL"]);
    expect(existsSync(lock)).toBe(true);
    expect(markFollowed(path, ["900"])).toBe(1);
    expect(readLedger(path)).toEqual([expect.objectContaining({ tweet_id: "initial", status: "followed" })]);
    expect(existsSync(lock)).toBe(true);
  } finally {
    await stop(writers);
    rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);

it("times out against a still-live writer without preempting it", async () => {
  const directory = makeTempDir("ledger-owner-timeout-");
  const path = join(directory, "ledger.jsonl");
  const lock = path + ".lock";
  const writers: Worker[] = [];
  try {
    appendFinds(path, [record("initial")]);
    const holder = spawnWriter(directory, path, "holder");
    writers.push(holder);
    await expect.poll(() => existsSync(holder.entered), { timeout: 15_000 }).toBe(true);
    const before = performance.now();
    expect(() => markFollowed(path, ["900"])).toThrow("Timed out waiting for the ledger lock");
    expect(performance.now() - before).toBeGreaterThanOrEqual(9000);
    expect(performance.now() - before).toBeLessThan(20_000);
    expect(existsSync(lock)).toBe(true);
    expect(holder.child.exitCode).toBeNull();
    writeFileSync(holder.resume, "");
    expect(await holder.exited).toEqual([0, null]);
    expect(readLedger(path).map(({ tweet_id }) => tweet_id)).toEqual(["initial", "holder"]);
  } finally {
    await stop(writers);
    rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);

it("a rejected local contender cannot release another connection's lock", async () => {
  const directory = makeTempDir("ledger-owner-local-contender-");
  const path = join(directory, "ledger.jsonl");
  const lock = path + ".lock";
  const writers: Worker[] = [];
  let release: (() => void) | null = null;
  try {
    appendFinds(path, [record("initial")]);
    release = lockArchiveFile(lock);
    // On POSIX, opening and closing a raw overlapping file descriptor
    // releases locks held by other connections in the process. The rejected
    // local contender must leave the original owner's OS lock in force.
    expect(() => lockArchiveFile(lock, 100)).toThrow("Cannot lock archive");
    const contender = spawnWriter(directory, path, "contender");
    writers.push(contender);
    await expect.poll(() => existsSync(contender.attempted), { timeout: 15_000 }).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 750));
    expect(existsSync(contender.entered)).toBe(false);
    release();
    release = null;
    await expect.poll(() => existsSync(contender.entered), { timeout: 15_000 }).toBe(true);
    writeFileSync(contender.resume, "");
    expect(await contender.exited).toEqual([0, null]);
    expect(readLedger(path).map(({ tweet_id }) => tweet_id)).toEqual(["initial", "contender"]);
  } finally {
    release?.();
    await stop(writers);
    rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);
