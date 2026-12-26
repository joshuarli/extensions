import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createNodeArchiveFs } from "../src/storage.ts";

describe("ChatGPT archive text publication", () => {
  it("replaces exact private text while preserving a foreign staging file", () => {
    const root = mkdtempSync(join(tmpdir(), "chatgpt-text-publication-"));
    try {
      const fs = createNodeArchiveFs(), target = join(root, "nested", "manifest.json"), foreign = target + ".part";
      fs.writeAtomicText(target, "{\"first\":true}\n");
      writeFileSync(foreign, "foreign stage");
      fs.writeAtomicText(target, "{\"next\":\"café\"}\n");
      expect(readFileSync(target, "utf8")).toBe("{\"next\":\"café\"}\n");
      expect(statSync(target).mode & 0o777).toBe(0o600 & ~process.umask());
      expect(readFileSync(foreign, "utf8")).toBe("foreign stage");
      expect(readdirSync(join(root, "nested")).sort()).toEqual(["manifest.json", "manifest.json.part"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves a foreign stage and destination contents when publication fails", () => {
    const root = mkdtempSync(join(tmpdir(), "chatgpt-text-failure-"));
    try {
      const fs = createNodeArchiveFs(), target = join(root, "state.json"), foreign = target + ".part";
      mkdirSync(target);
      writeFileSync(join(target, "keep"), "old contents");
      writeFileSync(foreign, "other write");
      expect(() => fs.writeAtomicText(target, "replacement")).toThrow(expect.objectContaining({ code: "EISDIR" }));
      expect(readFileSync(join(target, "keep"), "utf8")).toBe("old contents");
      expect(readFileSync(foreign, "utf8")).toBe("other write");
      expect(readdirSync(root).sort()).toEqual(["state.json", "state.json.part"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
