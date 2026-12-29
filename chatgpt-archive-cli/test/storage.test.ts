import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { extractMediaJobs } from "../../chatgpt-archive-core/src/index.ts";
import { createNodeArchiveFs } from "../src/storage.ts";
import { lineFor } from "./fakes.ts";

describe("native record writer", () => {
  it("confirms each record before advancing, including a multi-chunk Unicode record", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-writer-"));
    const path = join(dir, "records.jsonl");
    const first = lineFor("a", "猫😀".repeat(24000));
    const second = lineFor("b", "Second");
    async function* records() {
      yield first;
      expect(readFileSync(path, "utf8")).toBe(first + "\n");
      expect(statSync(path).mode & 0o777).toBe(0o600 & ~process.umask());
      yield second;
      throw new Error("source stopped");
    }
    try {
      await expect(createNodeArchiveFs().appendRecords(path, records())).rejects.toThrow("source stopped");
      expect(readFileSync(path, "utf8")).toBe(first + "\n" + second + "\n");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("stops requesting records when the writer refuses a malformed line", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-invalid-"));
    const path = join(dir, "records.jsonl");
    let advanced = false;
    async function* records() {
      yield "{";
      advanced = true;
    }
    try {
      writeFileSync(path, "torn");
      await expect(createNodeArchiveFs().appendRecords(path, records())).rejects.toThrow(/not confirmed/);
      expect(advanced).toBe(false);
      expect(readFileSync(path, "utf8")).toBe("torn");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("reads adjacent records without consuming the next length prefix", () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-adjacent-"));
    const path = join(dir, "records.jsonl");
    const root = join(import.meta.dirname, "../..");
    const lines = [lineFor("one", "😀".repeat(17000)), lineFor("two", "雪"), lineFor("three", "last")];
    try {
      const result = spawnSync(join(root, "xsh/run"), [join(root, "chatgpt/append.xsh"), path], {
        input: lines.map(line => Buffer.byteLength(line) + "\n" + line).join(""),
        encoding: "utf8", timeout: 10000,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("1\n2\n3\n");
      expect(readFileSync(path, "utf8")).toBe(lines.join("\n") + "\n");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("rejects a truncated frame even when its prefix is a complete valid record", () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-truncated-"));
    const path = join(dir, "records.jsonl");
    const root = join(import.meta.dirname, "../..");
    const line = lineFor("a", "title");
    try {
      writeFileSync(path, "torn");
      const result = spawnSync(join(root, "xsh/run"), [join(root, "chatgpt/append.xsh"), path], {
        input: (Buffer.byteLength(line) + 1) + "\n" + line, encoding: "utf8", timeout: 10000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Incomplete conversation record");
      expect(result.stdout).toBe("");
      expect(readFileSync(path, "utf8")).toBe("torn");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("native attachment planning", () => {
  it("matches the reference across versions, damaged lines and Unicode filenames", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-plan-"));
    try {
      const fs = createNodeArchiveFs();
      const file = join(dir, "records.jsonl");
      expect(await fs.mediaJobs(file)).toEqual([]);
      const first = ["file-service://猫😀", { asset_pointer: { file_id: "猫😀", filename: "../Réel.png" } }];
      const extra = { library_file_id: "second" };
      const later = [{ asset_pointer: { file_id: "猫😀", filename: "changed" } }, extra];
      const line = (record: unknown) => JSON.stringify({
        format: "chatgpt-archive-record", version: 1, id: "a", title: "test", createdMs: 0,
        updatedMs: 1, url: "local", recordSha256: "digest", record,
      });
      const input = [line(first), "{broken", line(later)].join("\n");
      writeFileSync(file, input);
      expect(await fs.mediaJobs(file)).toEqual(extractMediaJobs([...first, extra]));
      expect(readFileSync(file, "utf8")).toBe(input);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("skips an aborted plan and reaps a running planner on cancellation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-plan-stop-"));
    const controller = new AbortController();
    try {
      const fs = createNodeArchiveFs();
      const marker = join(dir, "started");
      const driver = join(dir, "driver");
      writeFileSync(driver, '#!/bin/sh\nsleep 20 &\nworker=$!\ntrap \'wait "$worker"; exit 0\' TERM\nprintf "%s %s" "$$" "$worker" > "$3"\nwait "$worker"\n', { mode: 0o700 });
      vi.stubEnv("DL_XSH", driver);
      expect(await fs.mediaJobs(marker, AbortSignal.abort())).toEqual([]);
      expect(readdirSync(dir)).toEqual(["driver"]);
      const result = fs.mediaJobs(marker, controller.signal);
      try {
        await vi.waitFor(() => expect(readFileSync(marker, "utf8")).toMatch(/^\d+ \d+$/u));
      } finally {
        controller.abort();
        expect(await result).toEqual([]);
      }
      for (const pid of readFileSync(marker, "utf8").split(" ").map(Number)) {
        expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
      }
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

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
