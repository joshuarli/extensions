import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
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

  it("publishes binary bytes using the requested mode and removes its stage", () => {
    const root = makeTempDir("storage-mode-");
    try {
      const path = join(root, "binary");
      const payload = new Uint8Array([0, 255, 13, 10]);
      writeAtomicFile(path, payload, 0o640);
      expect([...readFileSync(path)]).toEqual([...payload]);
      expect(statSync(path).mode & 0o777).toBe(0o640 & ~process.umask());
      expect(readdirSync(root)).toEqual(["binary"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("preserves prior contents and unrelated stages when the rename fails", () => {
    const root = makeTempDir("storage-failure-");
    try {
      const path = join(root, "occupied"), foreign = path + ".tmp";
      mkdirSync(path);
      writeFileSync(join(path, "keep"), "prior contents");
      writeFileSync(foreign, "foreign staging");
      expect(() => writeAtomicFile(path, "new")).toThrow();
      expect(readFileSync(join(path, "keep"), "utf8")).toBe("prior contents");
      expect(existsSync(foreign)).toBe(true);
      expect(readFileSync(foreign, "utf8")).toBe("foreign staging");
      expect(readdirSync(root).sort()).toEqual(["occupied", "occupied.tmp"]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
