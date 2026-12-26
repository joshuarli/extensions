import { chmodSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, randomUUID: vi.fn(actual.randomUUID) };
});
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, openSync: vi.fn(actual.openSync), fsyncSync: vi.fn(actual.fsyncSync), renameSync: vi.fn(actual.renameSync) };
});
import { writeAtomicFile } from "../storage.ts";
import { makeTempDir } from "./tmp.ts";

describe("writeAtomicFile", () => {
  it("publishes atomically and replaces an existing file without consuming foreign stages", () => {
    const root = makeTempDir("storage-atomic-");
    try {
      const path = join(root, "nested", "archive.json");
      writeAtomicFile(path, '{"a":1}');
      expect(readFileSync(path, "utf8")).toBe('{"a":1}');
      const foreign = path + ".tmp";
      writeFileSync(foreign, "foreign staging");
      writeAtomicFile(path, '{"a":2}');
      expect(readFileSync(path, "utf8")).toBe('{"a":2}');
      expect(readFileSync(foreign, "utf8")).toBe("foreign staging");
      expect(readdirSync(dirname(path)).sort()).toEqual(["archive.json", "archive.json.tmp"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("syncs the exclusive file before rename and its parent directory afterward", () => {
    const root = makeTempDir("storage-fsync-order-");
    try {
      const path = join(root, "archive.json"),
        opens = vi.mocked(openSync), syncs = vi.mocked(fsyncSync), renames = vi.mocked(renameSync);
      opens.mockClear();
      syncs.mockClear();
      renames.mockClear();
      writeAtomicFile(path, "new");
      expect(opens.mock.calls[0]?.[0]).toMatch(/archive\.json\.tmp\./u);
      expect(opens.mock.calls[0]?.[1]).toBe("wx");
      expect(opens.mock.calls[1]).toEqual([root, "r"]);
      expect(syncs).toHaveBeenCalledTimes(2);
      expect(renames).toHaveBeenCalledOnce();
      expect(syncs.mock.invocationCallOrder[0]).toBeLessThan(renames.mock.invocationCallOrder[0]!);
      expect(renames.mock.invocationCallOrder[0]).toBeLessThan(syncs.mock.invocationCallOrder[1]!);
      expect(readFileSync(path, "utf8")).toBe("new");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("preserves the original fsync failure and cleans only its owned stage", () => {
    const root = makeTempDir("storage-fsync-fail-");
    try {
      const path = join(root, "archive.json"), foreign = path + ".part";
      writeFileSync(path, "old");
      writeFileSync(foreign, "other stage");
      vi.mocked(fsyncSync).mockImplementationOnce(() => { throw Object.assign(new Error("fixture sync failure"), { code: "EIO" }); });
      expect(() => writeAtomicFile(path, "new")).toThrow(expect.objectContaining({ code: "EIO" }));
      expect(readFileSync(path, "utf8")).toBe("old");
      expect(readFileSync(foreign, "utf8")).toBe("other stage");
      expect(readdirSync(root).sort()).toEqual(["archive.json", "archive.json.part"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("does not truncate or unlink a colliding staging name that it did not create", () => {
    const root = makeTempDir("storage-collision-");
    try {
      const path = join(root, "archive.json"), uuid = "00000000-0000-4000-8000-000000000001",
        foreign = path + ".tmp." + process.pid + "." + uuid;
      writeFileSync(path, "old");
      writeFileSync(foreign, "unrelated exact stage");
      vi.mocked(randomUUID).mockReturnValueOnce(uuid);
      expect(() => writeAtomicFile(path, "new")).toThrow(expect.objectContaining({ code: "EEXIST" }));
      expect(readFileSync(path, "utf8")).toBe("old");
      expect(readFileSync(foreign, "utf8")).toBe("unrelated exact stage");
      expect(readdirSync(root).sort()).toEqual(["archive.json", foreign.split("/").at(-1)]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("publishes binary bytes using the requested mode and removes its stage", () => {
    const root = makeTempDir("storage-mode-");
    try {
      const path = join(root, "binary");
      const payload = new Uint8Array([99, 0, 255, 13, 10, 88]).subarray(1, 5);
      writeAtomicFile(path, payload, 0o640);
      expect([...readFileSync(path)]).toEqual([...payload]);
      expect(statSync(path).mode & 0o777).toBe(0o640 & ~process.umask());
      expect(readdirSync(root)).toEqual(["binary"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("supports a bounded view backed by shared memory as before", () => {
    const root = makeTempDir("storage-shared-view-");
    try {
      const path = join(root, "binary"), data = new Uint8Array(new SharedArrayBuffer(6));
      data.set([77, 1, 0, 255, 2, 88]);
      writeAtomicFile(path, data.subarray(1, 5));
      expect([...readFileSync(path)]).toEqual([1, 0, 255, 2]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it.skipIf(process.getuid?.() === 0)("does not alter prior data or unrelated stages when the directory denies publication", () => {
    const root = makeTempDir("storage-denied-");
    try {
      const path = join(root, "archive.json"), foreign = path + ".part";
      writeFileSync(path, "old");
      writeFileSync(foreign, "other stage");
      chmodSync(root, 0o500);
      expect(() => writeAtomicFile(path, "new")).toThrow(expect.objectContaining({ code: "EACCES" }));
      expect(readFileSync(path, "utf8")).toBe("old");
      expect(readFileSync(foreign, "utf8")).toBe("other stage");
      expect(readdirSync(root).sort()).toEqual(["archive.json", "archive.json.part"]);
    } finally {
      chmodSync(root, 0o700);
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves prior contents and unrelated stages when the rename fails", () => {
    const root = makeTempDir("storage-failure-");
    try {
      const path = join(root, "occupied"), foreign = path + ".tmp";
      mkdirSync(path);
      writeFileSync(join(path, "keep"), "prior contents");
      writeFileSync(foreign, "foreign staging");
      expect(() => writeAtomicFile(path, "new")).toThrow(expect.objectContaining({ code: "EISDIR" }));
      expect(readFileSync(join(path, "keep"), "utf8")).toBe("prior contents");
      expect(existsSync(foreign)).toBe(true);
      expect(readFileSync(foreign, "utf8")).toBe("foreign staging");
      expect(readdirSync(root).sort()).toEqual(["occupied", "occupied.tmp"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
