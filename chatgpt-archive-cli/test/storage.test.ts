import { spawnSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createDiskFixture } from "./reference.ts";
import { extractMediaJobs } from "../../chatgpt-archive-core/src/index.ts";
import { writeAtomicFile } from "../../lib/storage.ts";
import { chat, createMemoryFs, referenceLine } from "./fakes.ts";

function pending(id: string, title: string, record: unknown = { id }) {
  return { chat: chat(id, title, 1), body: JSON.stringify(record) };
}

function plan(items: ReturnType<typeof pending>[]) {
  return { chats: items.map(item => item.chat), window: { field: "updated" as const, since: null, until: null }, limit: null };
}

function frame(value: string): string {
  return Buffer.byteLength(value) + "\n" + value;
}

describe("native record writer", () => {
  it("matches the reference envelope and digest without reordering the original body", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-encoding-"));
    const path = join(dir, "records.jsonl");
    const values = [
      pending("a/'😀?#", "Title\n雪", { z: "first", a: { y: 2, x: [null, true, "line\n"] } }),
      pending("numeric", "format", ['雪 "100000000000000000000"', 1e-7, 1e-6, 1e20, -1e20, 1e21, 0.000004321, -3.125]),
      pending("keys", "order", { "\ue000": "after", "😀": "before", "10": 1, "2": 2 }),
      pending("reserved", "literal", JSON.parse('{"__proto__":{"v":2},"a":3}')),
    ];
    try {
      const disk = createDiskFixture();
      const read = vi.fn(async (_chat: unknown, done: number) => values[done]!.body);
      expect(await disk.writeRecords(path, plan(values), vi.fn(), read)).toEqual({
        written: values.length, total: values.length, refreshed: 0, skipped: 0,
      });
      expect(readFileSync(path, "utf8")).toBe((await Promise.all(values.map(referenceLine))).join("\n") + "\n");
      expect(await disk.writeRecords(path, plan(values), vi.fn(), read)).toEqual({
        written: 0, total: 0, refreshed: 0, skipped: values.length,
      });
      expect(read).toHaveBeenCalledTimes(values.length);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("confirms each record before advancing, including a multi-chunk Unicode record", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-writer-"));
    const path = join(dir, "records.jsonl");
    const first = pending("a", "猫😀".repeat(24000));
    const second = pending("b", "Second");
    const input = plan([first, second, pending("c", "third")]);
    async function read(_chat: unknown, done: number) {
      if (done === 0) return first.body;
      if (done === 2) throw new Error("source stopped");
      expect(readFileSync(path, "utf8")).toBe(await referenceLine(first) + "\n");
      expect(statSync(path).mode & 0o777).toBe(0o600 & ~process.umask());
      return second.body;
    }
    try {
      await expect(createDiskFixture().writeRecords(path, input, vi.fn(), read)).rejects.toThrow("source stopped");
      expect(readFileSync(path, "utf8")).toBe(await referenceLine(first) + "\n" + await referenceLine(second) + "\n");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("counts only committed refreshes on stop and requests the remaining rows on resume", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-stop-"));
    const path = join(dir, "records.jsonl");
    const prior = pending("changed", "original");
    const items = [pending("changed", "updated"), pending("next", "next"), pending("last", "last")];
    const disk = createDiskFixture();
    try {
      const original = await referenceLine(prior) + "\n";
      writeFileSync(path, original);
      const start = vi.fn();
      const read = vi.fn(async (_chat: unknown, done: number) => done === 0 ? items[0]!.body : null);
      expect(await disk.writeRecords(path, plan(items), start, read)).toEqual({
        total: 3, written: 1, refreshed: 1, skipped: 1,
      });
      expect(start).toHaveBeenCalledExactlyOnceWith(3);
      expect(read).toHaveBeenCalledTimes(2);
      expect(readFileSync(path, "utf8")).toBe(original + await referenceLine(items[0]!) + "\n");
      expect(await disk.writeRecords(path, plan(items), vi.fn(), async row => JSON.stringify({ id: row.id })))
        .toEqual({ total: 2, written: 2, refreshed: 0, skipped: 1 });
      expect(readFileSync(path, "utf8")).toBe(original + (await Promise.all(items.map(referenceLine))).join("\n") + "\n");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("stops requesting records when the writer refuses a malformed line", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-invalid-"));
    const path = join(dir, "records.jsonl");
    const input = plan([pending("a", "invalid"), pending("b", "never")]);
    const read = vi.fn(async () => "{");
    try {
      writeFileSync(path, "torn");
      await expect(createDiskFixture().writeRecords(path, input, vi.fn(), read)).rejects.toThrow(/not confirmed/);
      expect(read).toHaveBeenCalledTimes(1);
      expect(readFileSync(path, "utf8")).toBe("torn");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("reads adjacent records without consuming the next length prefix", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-adjacent-"));
    const path = join(dir, "records.jsonl");
    const root = join(import.meta.dirname, "../..");
    const lines = [pending("one", "😀".repeat(17000), { text: "映画😀".repeat(12000) }), pending("two", "雪"), pending("three", "last")];
    try {
      const result = spawnSync(join(root, "xsh/run"), [join(root, "chatgpt/append.xsh"), path], {
        input: frame(JSON.stringify(plan(lines))) + lines.map(item => frame(item.body)).join(""),
        encoding: "utf8", timeout: 10000,
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.trim().split("\n").map(line => JSON.parse(line))).toEqual([
        { index: 0, total: 3, written: 0 }, { index: 1, total: 3, written: 1 }, { index: 2, total: 3, written: 2 },
        { total: 3, written: 3, refreshed: 0, skipped: 0 },
      ]);
      expect(readFileSync(path, "utf8")).toBe((await Promise.all(lines.map(referenceLine))).join("\n") + "\n");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("rejects a truncated frame even when its prefix is a complete valid record", () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-truncated-"));
    const path = join(dir, "records.jsonl");
    const root = join(import.meta.dirname, "../..");
    const item = pending("a", "title");
    const line = item.body;
    try {
      writeFileSync(path, "torn");
      const result = spawnSync(join(root, "xsh/run"), [join(root, "chatgpt/append.xsh"), path], {
        input: frame(JSON.stringify(plan([item]))) + (Buffer.byteLength(line) + 1) + "\n" + line, encoding: "utf8", timeout: 10000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Incomplete conversation record");
      expect(JSON.parse(result.stdout)).toEqual({ index: 0, total: 1, written: 0 });
      expect(readFileSync(path, "utf8")).toBe("torn");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("native archive metadata", () => {
  it("matches the reference for escaped failures, oversized files and a stopped scan", async () => {
    const root = mkdtempSync(join(tmpdir(), "chatgpt-metadata-"));
    try {
      const disk = createDiskFixture();
      const { state, outputDir } = disk.prepare(root, "account-1");
      const active = { chats: [], pages: 7, enumerated: true };
      const archived = { chats: [], pages: 2, enumerated: false };
      const details = {
        counts: { written: 5, refreshed: 3, skipped: 1 },
        since: "2026-01-01", until: "2026-12-31", timeField: "created" as const,
        createdAt: "2026-12-29T00:00:00.000Z",
        media: {
          downloaded: 3, failed: 2, skipped: 5,
          errors: [{ id: "a", error: "line\n雪" }, { id: "b", error: 'a "quote" and a \\path' }],
          oversized: ["a.jpg", "b😀.png"],
        },
      };
      const memory = createMemoryFs();
      const published = vi.fn();
      const actual = await disk.publish(outputDir, state, active, archived, true, details, published);
      const expected = await memory.publish(outputDir, state, active, archived, true, details, () => {});
      expect(actual).toEqual(expected);
      expect(published).toHaveBeenCalledOnce();
      for (const file of ["manifest.json", "state.json"]) {
        const path = join(outputDir, file);
        expect(disk.readText(path)).toBe(memory.readText(path));
        expect(statSync(path).mode & 0o777).toBe(0o600 & ~process.umask());
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("native attachment planning", () => {
  it("matches the reference across versions, damaged lines and Unicode filenames", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-plan-"));
    try {
      const fs = createDiskFixture();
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
      const fs = createDiskFixture();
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

describe("reference text publication", () => {
  it("replaces exact private text while preserving a foreign staging file", () => {
    const root = mkdtempSync(join(tmpdir(), "chatgpt-text-publication-"));
    try {
      const target = join(root, "nested", "manifest.json"), foreign = target + ".part";
      writeAtomicFile(target, "{\"first\":true}\n");
      writeFileSync(foreign, "foreign stage");
      writeAtomicFile(target, "{\"next\":\"café\"}\n");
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
      const target = join(root, "state.json"), foreign = target + ".part";
      mkdirSync(target);
      writeFileSync(join(target, "keep"), "old contents");
      writeFileSync(foreign, "other write");
      expect(() => writeAtomicFile(target, "replacement")).toThrow(expect.objectContaining({ code: "EISDIR" }));
      expect(readFileSync(join(target, "keep"), "utf8")).toBe("old contents");
      expect(readFileSync(foreign, "utf8")).toBe("other write");
      expect(readdirSync(root).sort()).toEqual(["state.json", "state.json.part"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("native publication order", () => {
  const listing = { chats: [], pages: 1, enumerated: true };
  const details = {
    counts: { written: 0, refreshed: 0, skipped: 0 },
    since: null, until: null, timeField: "updated" as const, createdAt: "2026-12-29T00:00:00Z",
    media: { downloaded: 0, failed: 0, skipped: 0, errors: [], oversized: [] },
  };

  it.each([
    { since: null, until: null, failures: 0 },
    { since: "2025-02-01", until: null, failures: 1 },
    { since: null, until: "2025-04-01", failures: 4 },
  ])("matches the terminal and progress summaries for $since to $until", async ({ since, until, failures }) => {
    const root = mkdtempSync(join(tmpdir(), "chatgpt-summary-"));
    try {
      const disk = createDiskFixture();
      const { state, outputDir } = disk.prepare(root, "account-1");
      const records = join(outputDir, "records.jsonl");
      writeFileSync(records, "damaged\n");
      const memory = createMemoryFs({ [records]: "damaged\n" });
      const errors = Array.from({ length: failures }, (_, i) => ({ id: "file-" + i, error: "expired" }));
      const input = { ...details, since, until, media: { ...details.media, failed: failures, errors } };
      const actual = await disk.publish(outputDir, state, listing, listing, false, input, () => {});
      expect(actual).toEqual(await memory.publish(outputDir, state, listing, listing, false, input, () => {}));
      expect(actual.undecodable).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("preserves summaries beyond the default subprocess output limit", async () => {
    const root = mkdtempSync(join(tmpdir(), "chatgpt-long-summary-"));
    try {
      const disk = createDiskFixture();
      const { state, outputDir } = disk.prepare(root, "account-1");
      const oversized = Array.from({ length: 10000 }, (_, i) => "file-" + i + "-" + "x".repeat(100));
      const input = { ...details, media: { ...details.media, skipped: oversized.length, oversized } };
      const result = await disk.publish(outputDir, state, listing, listing, false, input, () => {});
      expect(result.message.includes(oversized.join(", "))).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it.each(["manifest.json", "state.json"])("preserves existing data when %s cannot be replaced", async (blocked) => {
    const root = mkdtempSync(join(tmpdir(), "chatgpt-publish-"));
    try {
      const disk = createDiskFixture();
      const { state, outputDir } = disk.prepare(root, "account-1");
      const target = join(outputDir, blocked);
      const peer = blocked === "manifest.json" ? "state.json" : "manifest.json";
      const other = join(outputDir, peer);
      mkdirSync(target);
      writeFileSync(join(target, "keep"), "existing");
      writeFileSync(target + ".part", "foreign");
      writeFileSync(other, "previous");
      linkSync(other, other + ".saved");
      const published = vi.fn();
      await expect(disk.publish(outputDir, state, listing, listing, false, details, published)).rejects.toThrow();
      expect(disk.readText(join(target, "keep"))).toBe("existing");
      expect(disk.readText(target + ".part")).toBe("foreign");
      expect(disk.readText(other + ".saved")).toBe("previous");
      expect(readdirSync(outputDir).sort()).toEqual([blocked, blocked + ".part", peer, peer + ".saved"].sort());
      if (blocked === "manifest.json") {
        expect(published).not.toHaveBeenCalled();
        expect(disk.readText(other)).toBe("previous");
      } else {
        expect(published).toHaveBeenCalledOnce();
        expect(JSON.parse(disk.readText(other)!)).toMatchObject({ accountId: "account-1", total: 0 });
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("rejects invalid counts before publishing either file", async () => {
    const root = mkdtempSync(join(tmpdir(), "chatgpt-invalid-"));
    try {
      const disk = createDiskFixture();
      const { state, outputDir } = disk.prepare(root, "account-1");
      const bad = { ...details, media: { ...details.media, failed: -1 } };
      await expect(disk.publish(outputDir, state, listing, listing, false, bad, () => {})).rejects.toThrow("Invalid archive media counts.");
      const impossible = { ...details, counts: { ...details.counts, refreshed: 1 } };
      await expect(disk.publish(outputDir, state, listing, listing, false, impossible, () => {})).rejects.toThrow("Invalid conversation counts.");
      expect(readdirSync(outputDir)).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
