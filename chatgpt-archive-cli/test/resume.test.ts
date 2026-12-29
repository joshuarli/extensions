import { join } from "node:path";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import type { DownloadOptions } from "../src/args.ts";
import { formatSummary, runDownload } from "../src/download.ts";
import { createNodeArchiveFs } from "../src/storage.ts";
import { sha256Hex, splitLines } from "./reference.ts";
import { chat, createFakeArchive, createMemoryFs, createReporter, lineFor } from "./fakes.ts";

const NOW = Date.parse("2026-11-22T10:30:00Z");
const OUTPUT = "/downloads/chatgpt-account-1";
const RECORDS = join(OUTPUT, "records.jsonl");
const MANIFEST = join(OUTPUT, "manifest.json");

function options(overrides: Partial<DownloadOptions> = {}): DownloadOptions {
  return {
    since: null,
    until: null,
    sinceMs: null,
    untilMs: null,
    timeField: "updated",
    outRoot: "/downloads",
    includeArchived: false,
    noMedia: false,
    maxMediaBytes: 16 * 1024 * 1024,
    limit: null,
    backend: undefined,
    session: undefined,
    cdpUrl: undefined,
    ...overrides,
  };
}

const chats = [
  chat("a", "Alpha", 100, 300),
  chat("b", "Bravo", 200, 200),
  chat("c", "Charlie", 300, 100),
];

describe("append-only archive and resume", () => {
  it("skips completed ids and appends only missing records", async () => {
    const first = lineFor("a", "Alpha", 100, 300);
    const second = lineFor("b", "Bravo", 200, 200);
    const fs = createMemoryFs({ [RECORDS]: `${first}\n${second}\n` });
    const reporter = createReporter();
    const summary = await runDownload(
      { options: options() },
      { archive: createFakeArchive({ active: chats }), fs, reporter, now: () => NOW },
    );

    expect(summary).toMatchObject({ written: 1, skipped: 2, total: 3, archived: 0, outputDir: OUTPUT });
    expect(splitLines(fs.files.get(RECORDS)!)).toEqual([first, second, expect.stringContaining('"id":"c"')]);
    expect(fs.files.get(RECORDS)!.startsWith(`${first}\n${second}\n`)).toBe(true);
    expect(fs.files.get(MANIFEST)).toContain('"total": 3');
    expect(fs.files.get(MANIFEST)).toContain('"sha256OfRecords": "' + await sha256Hex(fs.files.get(RECORDS)!) + '"');
    expect(reporter.reports.map((report) => report.phase)).toContain("manifest");
    expect(reporter.reports.at(-1)?.note).toBeUndefined();
  });

  it("continues a limited run on the next invocation", async () => {
    const fs = createMemoryFs();
    const first = await runDownload(
      { options: options({ limit: 1 }) },
      { archive: createFakeArchive({ active: chats }), fs, reporter: createReporter(), now: () => NOW },
    );
    expect(first.written).toBe(1);
    expect(splitLines(fs.files.get(RECORDS)!)).toHaveLength(1);

    const second = await runDownload(
      { options: options({ limit: 1 }) },
      { archive: createFakeArchive({ active: chats }), fs, reporter: createReporter(), now: () => NOW },
    );
    expect(second).toMatchObject({ written: 1, skipped: 1, total: 2 });
    expect(splitLines(fs.files.get(RECORDS)!).map((line) => JSON.parse(line).id)).toEqual(["a", "b"]);

    const third = await runDownload(
      { options: options({ limit: 1 }) },
      { archive: createFakeArchive({ active: chats }), fs, reporter: createReporter(), now: () => NOW },
    );
    expect(third).toMatchObject({ written: 1, skipped: 2, total: 3 });
    expect(splitLines(fs.files.get(RECORDS)!).map((line) => JSON.parse(line).id)).toEqual(["a", "b", "c"]);
  });

  it("preserves undecodable lines and does not count them as completed", async () => {
    const valid = lineFor("a", "Alpha", 100, 300);
    const fs = createMemoryFs({ [RECORDS]: `not-json\n${valid}\n` });
    const summary = await runDownload(
      { options: options() },
      { archive: createFakeArchive({ active: chats }), fs, reporter: createReporter(), now: () => NOW },
    );
    const lines = splitLines(fs.files.get(RECORDS)!);
    expect(lines[0]).toBe("not-json");
    expect(lines[1]).toBe(valid);
    expect(summary).toMatchObject({ written: 2, skipped: 1, total: 3 });
    expect(fs.files.get(MANIFEST)).toContain('"sha256OfRecords": "' + await sha256Hex(fs.files.get(RECORDS)!) + '"');
  });
});

describe("real filesystem recovery", () => {
  it("reports a failed append even if a stop was requested during the fetch", async () => {
    const outRoot = mkdtempSync(join(tmpdir(), "chatgpt-write-error-"));
    const fs = createNodeArchiveFs();
    const controller = new AbortController();
    const base = createFakeArchive({ active: chats });
    const dir = join(outRoot, "chatgpt-account-1");
    try {
      await expect(runDownload({ options: options({ outRoot }) }, {
        fs, reporter: createReporter(), now: () => NOW, signal: controller.signal,
        archive: { ...base, async record(id) {
          fs.mkdir(join(dir, "records.jsonl"));
          controller.abort();
          return base.record(id);
        } },
      })).rejects.toThrow(/not confirmed/);
      expect(fs.exists(join(dir, "manifest.json"))).toBe(false);
      expect(fs.exists(join(dir, "state.json"))).toBe(false);
    } finally { rmSync(outRoot, { recursive: true, force: true }); }
  });

  it("commits the in-flight record and publishes an incomplete checkpoint on interruption", async () => {
    const outRoot = mkdtempSync(join(tmpdir(), "chatgpt-interrupt-"));
    const fs = createNodeArchiveFs();
    const controller = new AbortController();
    const base = createFakeArchive({ active: chats });
    try {
      const summary = await runDownload({ options: options({ outRoot }) }, {
        fs, reporter: createReporter(), now: () => NOW, signal: controller.signal,
        archive: { ...base, async record(id) {
          controller.abort();
          return base.record(id);
        } },
      });
      expect(summary).toMatchObject({ written: 1, total: 1, stopped: true });
      expect(splitLines(fs.readText(summary.recordsPath)!)).toHaveLength(1);
      expect(JSON.parse(fs.readText(join(summary.outputDir, "state.json"))!)).toMatchObject({
        scopes: { active: { complete: false } },
      });
    } finally { rmSync(outRoot, { recursive: true, force: true }); }
  });

  it("selects the first in-range occurrence and counts every previously saved listing entry", () => {
    const root = mkdtempSync(join(tmpdir(), "chatgpt-window-"));
    const path = join(root, "records.jsonl");
    const disk = createNodeArchiveFs();
    const reference = createMemoryFs();
    const rows = [
      chat("a", "Before", 1, 1), chat("b", "Known", 2, 2),
      chat("a", "Changed", 1, 3, true), chat("a", "Duplicate", 2, 3, true),
      chat("new", "New", 3, 4),
    ];
    try {
      for (const fs of [disk, reference]) {
        fs.writeText(path, [lineFor("a", "Before"), lineFor("b", "Known", 2, 2)].join("\n"));
      }
      const window = { field: "updated" as const, since: 2, until: 4 };
      expect(disk.select(path, rows, window, 1)).toEqual({
        todo: [{ index: 2, refresh: true }], skipped: 4,
      });
      for (const field of ["created", "updated"] as const) {
        const bounds = { ...window, field };
        expect(disk.select(path, rows, bounds, null)).toEqual(reference.select(path, rows, bounds, null));
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("matches manifest and checkpoint bytes across a limit, a refresh, and a completed scan", async () => {
    const outRoot = mkdtempSync(join(tmpdir(), "chatgpt-finalize-"));
    const dir = join(outRoot, "chatgpt-account-1");
    const disk = createNodeArchiveFs();
    const reference = createMemoryFs();
    try {
      for (const fs of [disk, reference]) {
        fs.mkdir(dir);
        fs.writeText(join(dir, "records.jsonl"), lineFor("a", "Before") + "\n{");
      }
      for (const limit of [1, null, null]) {
        const run = (fs: typeof disk) => runDownload(
          { options: options({ outRoot, includeArchived: true, noMedia: true, limit }) },
          {
            fs, reporter: createReporter(), now: () => NOW,
            archive: createFakeArchive({ pages: {
              active: [[chat("a", "Renamed 日本語", 1, 2)], [chat("b", "Second", 3)]],
              archived: [[chat("c", "Third", 2, 2, true), chat("c", "Third", 2, 2, true)]],
            } }),
          },
        );
        expect(await run(disk)).toEqual(await run(reference));
        for (const name of ["manifest.json", "state.json", "records.jsonl"]) {
          expect(disk.readText(join(dir, name))).toBe(reference.readText(join(dir, name)));
        }
      }
    } finally { rmSync(outRoot, { recursive: true, force: true }); }
  });

  it("preserves a partial UTF-8 character and hashes the exact bytes on disk", async () => {
    const outRoot = mkdtempSync(join(tmpdir(), "chatgpt-tail-"));
    const fs = createNodeArchiveFs();
    try {
      const dir = join(outRoot, "chatgpt-account-1");
      fs.mkdir(dir);
      const torn = Buffer.concat([Buffer.from('{"id":"'), Buffer.from([0xe3, 0x81])]);
      const records = join(dir, "records.jsonl");
      writeFileSync(records, torn);
      const summary = await runDownload({ options: options({ outRoot }) }, {
        fs, reporter: createReporter(), now: () => NOW, archive: createFakeArchive({ active: chats }),
      });
      expect(summary).toMatchObject({ total: 3, undecodable: 1 });
      const bytes = readFileSync(records);
      expect(bytes.subarray(0, torn.length)).toEqual(torn);
      expect(bytes[torn.length]).toBe(10);
      expect(JSON.parse(fs.readText(summary.manifestPath)!)).toMatchObject({
        sha256OfRecords: createHash("sha256").update(bytes).digest("hex"),
      });
    } finally { rmSync(outRoot, { recursive: true, force: true }); }
  });

  it("rejects a changed account before creating a new directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "chatgpt-changed-"));
    try {
      await expect(runDownload(
        { options: options({ outRoot: root }), expectedAccountId: "other" },
        { archive: createFakeArchive(), fs: createNodeArchiveFs(), reporter: createReporter(), now: () => NOW },
      )).rejects.toThrow(/account changed/);
      expect(readdirSync(root)).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("matches the reference import across days and restarts before checkpoint publication", () => {
    const root = mkdtempSync(join(tmpdir(), "chatgpt-import-"));
    const disk = createNodeArchiveFs();
    const reference = createMemoryFs();
    const dir = join(root, "chatgpt-a_b");
    const records = join(dir, "records.jsonl");
    const version = (title: string) => lineFor("old", title);
    try {
      for (const fs of [disk, reference]) {
        fs.mkdir(dir);
        fs.writeText(records, "{");
        for (const [day, lines] of [["01", [version("one"), "{", version("日本語")]], ["02", [version("later")]]] as const) {
          const legacy = join(root, "chatgpt-2026-11-" + day);
          fs.mkdir(legacy);
          fs.writeText(join(legacy, "records.jsonl"), lines.join("\n"));
        }
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(disk.prepare(root, "a/b")).toEqual(reference.prepare(root, "a/b"));
        expect(disk.readText(records)).toEqual(reference.readText(records));
        expect(disk.readText(records)).toBe("{\n" + version("日本語") + "\n");
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("rejects a different account in a colliding folder before importing any records", () => {
    const root = mkdtempSync(join(tmpdir(), "chatgpt-owner-"));
    const fs = createNodeArchiveFs();
    try {
      const { outputDir, state } = fs.prepare(root, "a/b");
      const legacy = join(root, "chatgpt-2026-11-20");
      fs.mkdir(legacy);
      fs.writeText(join(legacy, "records.jsonl"), lineFor("old", "Old"));
      const manifest = join(outputDir, "manifest.json");
      fs.writeText(manifest, JSON.stringify({ accountId: "a/b" }));
      expect(() => fs.prepare(root, "a_b")).toThrow(/another account/);
      fs.remove(manifest);
      fs.writeText(join(outputDir, "state.json"), JSON.stringify(state));
      expect(() => fs.prepare(root, "a_b")).toThrow(/another account/);
      expect(fs.readText(join(outputDir, "records.jsonl"))).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("preserves a torn line, appends a readable record, and atomically publishes the manifest", async () => {
    const outRoot = mkdtempSync(join(tmpdir(), "chatgpt-resume-"));
    const dir = join(outRoot, "chatgpt-account-1");
    const records = join(dir, "records.jsonl");
    const manifest = join(dir, "manifest.json");
    const realFs = createNodeArchiveFs();
    try {
      realFs.mkdir(dir);
      const torn = '{"id":"torn"';
      realFs.writeText(records, torn);
      realFs.writeText(manifest, '{"accountId":"account-1"}');
      realFs.writeText(manifest + ".part", "{");
      let atomicManifestWrites = 0;
      const fs = {
        ...realFs,
        writeText(path: string, text: string) {
          if (path === manifest) throw new Error("manifest must use the atomic writer");
          realFs.writeText(path, text);
        },
        writeAtomicText(path: string, text: string) {
          if (path === manifest) atomicManifestWrites++;
          realFs.writeAtomicText(path, text);
        },
      };
      const archive = createFakeArchive({ active: [chat("new", "New", 100)] });
      const first = await runDownload({ options: options({ outRoot, noMedia: true }) },
        { archive, fs, reporter: createReporter(), now: () => NOW });
      expect(first).toMatchObject({ written: 1, total: 1, undecodable: 1 });
      expect(splitLines(realFs.readText(records)!)).toEqual([torn, expect.stringContaining('"id":"new"')]);
      expect(formatSummary(first)).toContain("1 undecodable record line(s) kept");
      expect(realFs.readText(manifest)).toContain('"total": 1');
      expect(atomicManifestWrites).toBe(1);
      // The legacy fixed-name stage may belong to another writer; only our unique stage is cleaned.
      expect(readdirSync(dir).filter(name => name.endsWith(".part"))).toEqual(["manifest.json.part"]);
      expect(realFs.readText(manifest + ".part")).toBe("{");
      expect(readdirSync(dir).filter(name => name.includes(".tmp."))).toEqual([]);
      const before = realFs.readText(records);
      const next = await runDownload({ options: options({ outRoot, noMedia: true }) },
        { archive, fs, reporter: createReporter(), now: () => NOW });
      expect(next).toMatchObject({ written: 0, skipped: 1, total: 1, undecodable: 1 });
      expect(realFs.readText(records)).toBe(before);
      expect(realFs.readText(manifest + ".part")).toBe("{");
      expect(readdirSync(dir).filter(name => name.includes(".tmp."))).toEqual([]);
    } finally { rmSync(outRoot, { recursive: true, force: true }); }
  });

  it("uses a separate line for a legacy import and does not fetch the imported ID again", async () => {
    const outRoot = mkdtempSync(join(tmpdir(), "chatgpt-legacy-"));
    const dir = join(outRoot, "chatgpt-account-1");
    const records = join(dir, "records.jsonl");
    const legacy = join(outRoot, "chatgpt-2026-11-20");
    const fs = createNodeArchiveFs();
    try {
      fs.mkdir(dir);
      fs.mkdir(legacy);
      fs.writeText(records, "{");
      const legacyLine = lineFor("old", "Old", 100, 100);
      fs.writeText(join(legacy, "records.jsonl"), legacyLine);
      const summary = await runDownload({ options: options({ outRoot, noMedia: true }) },
        { archive: createFakeArchive({ active: [chat("old", "Old", 100), chat("new", "New", 200)] }), fs, reporter: createReporter(), now: () => NOW });
      expect(summary).toMatchObject({ written: 1, skipped: 1, total: 2, undecodable: 1 });
      expect(splitLines(fs.readText(records)!)).toEqual(["{", expect.stringContaining('"id":"old"'), expect.stringContaining('"id":"new"')]);
    } finally { rmSync(outRoot, { recursive: true, force: true }); }
  });

  it("separates a complete final record without a trailing newline", async () => {
    const outRoot = mkdtempSync(join(tmpdir(), "chatgpt-record-"));
    const dir = join(outRoot, "chatgpt-account-1");
    const records = join(dir, "records.jsonl");
    const fs = createNodeArchiveFs();
    try {
      fs.mkdir(dir);
      const first = lineFor("old", "Old", 100, 100);
      fs.writeText(records, first);
      const summary = await runDownload({ options: options({ outRoot, noMedia: true }) },
        { archive: createFakeArchive({ active: [chat("old", "Old", 100), chat("new", "New", 200)] }), fs, reporter: createReporter(), now: () => NOW });
      expect(summary).toMatchObject({ written: 1, skipped: 1, total: 2, undecodable: 0 });
      expect(splitLines(fs.readText(records)!)).toEqual([first, expect.stringContaining('"id":"new"')]);
    } finally { rmSync(outRoot, { recursive: true, force: true }); }
  });
});
