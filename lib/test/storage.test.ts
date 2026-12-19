import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LruCache, freeBytes, parseSize, requireDiskBudget, sha256File, writeAtomicFile } from "../storage.ts";
import { makeTempDir } from "./tmp.ts";

describe("writeAtomicFile", () => {
  it("publishes atomically and replaces an existing file", () => {
    const root = makeTempDir("storage-atomic-");
    const path = join(root, "nested", "archive.json");
    writeAtomicFile(path, '{"a":1}');
    expect(readFileSync(path, "utf8")).toBe('{"a":1}');
    writeAtomicFile(path, '{"a":2}');
    expect(readFileSync(path, "utf8")).toBe('{"a":2}');
    expect(readFileSync(path, "utf8")).toBe('{"a":2}');
    expect(existsSync(path + ".tmp")).toBe(false);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("sha256File", () => {
  it("matches the known SHA-256 of 'hello'", async () => {
    const root = makeTempDir("storage-hash-");
    const path = join(root, "hello.txt");
    writeAtomicFile(path, "hello");
    expect(await sha256File(path)).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
    rmSync(root, { recursive: true, force: true });
  });
});

describe("LruCache", () => {
  it("promotes on hit and evicts the oldest entry past capacity", () => {
    const cache = new LruCache<number>(2);
    cache.set("a", 1);
    cache.set("b", 2);
    expect(cache.get("a")).toBe(1);
    cache.set("c", 3);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(1);
    expect(cache.get("c")).toBe(3);
    expect(cache.size).toBe(2);
    cache.clear();
    expect(cache.size).toBe(0);
  });

  it("rejects non-positive capacities", () => {
    expect(() => new LruCache(0)).toThrow(/positive/);
  });
});

describe("disk budgets", () => {
  it("reports free space and enforces required + reserve", () => {
    expect(freeBytes(process.cwd())).toBeGreaterThan(0);
    expect(() => requireDiskBudget(process.cwd(), { requiredBytes: 0, reserveBytes: 0 })).not.toThrow();
    expect(() => requireDiskBudget(process.cwd(), { requiredBytes: Number.MAX_SAFE_INTEGER, reserveBytes: 0 })).toThrow(/Insufficient disk space/);
  });
});

describe("parseSize", () => {
  it("parses decimal and binary units", () => {
    expect(parseSize("512MiB")).toBe(536_870_912);
    expect(parseSize("2GiB")).toBe(2_147_483_648);
    expect(parseSize("100MB")).toBe(100_000_000);
    expect(parseSize("42")).toBe(42);
    expect(() => parseSize("lots")).toThrow(/Invalid size/);
  });
});
