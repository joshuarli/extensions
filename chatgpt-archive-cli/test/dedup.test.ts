import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeArchiveFs } from "../src/storage.ts";
import type { ArchivedRecord } from "../../chatgpt-archive-core/src/index.ts";
import { createMemoryFs } from "./fakes.ts";
import { buildDedupIndex } from "./reference.ts";
import { mergeRecord } from "../../chatgpt-archive-core/src/nodes.ts";

const readNode = Schema.decodeUnknownSync(Schema.Struct({ hash: Schema.String, node: Schema.Unknown }));
const readVersion = Schema.decodeUnknownSync(Schema.Struct({
  id: Schema.String,
  recordSha256: Schema.String,
  createdMs: Schema.Number,
  updatedMs: Schema.Number,
  currentNode: Schema.optionalKey(Schema.String),
  extra: Schema.Record(Schema.String, Schema.Unknown),
  nodes: Schema.Array(Schema.Struct({ key: Schema.String, hash: Schema.String })),
}));

function makeRecord(id: string, marker: string): Record<string, unknown> {
  return {
    id,
    title: "Chat " + id,
    mapping: {
      root: { id: "root", parent: null, children: ["n1"], message: { author: { role: "user" }, content: { parts: ["hello"] } } },
      n1: { id: "n1", parent: "root", children: [], message: { author: { role: "assistant" }, content: { parts: ["answer " + marker] } } },
    },
    current_node: "n1",
    attachments: [],
  };
}

function encode(record: Record<string, unknown>, createdMs = 1, updatedMs = 1): string {
  const archived: ArchivedRecord = {
    id: record["id"] as string,
    title: record["title"] as string,
    createdMs,
    updatedMs,
    url: "https://chatgpt.com/c/" + record["id"],
    recordSha256: "x",
    record,
  };
  return JSON.stringify({
    format: "chatgpt-archive-record",
    version: 1,
    id: archived.id,
    title: archived.title,
    createdMs: archived.createdMs,
    updatedMs: archived.updatedMs,
    url: archived.url,
    recordSha256: archived.recordSha256,
    record: archived.record,
  });
}

function decode(line: string): { id: string; createdMs: number; updatedMs: number; recordSha256: string; record: unknown } | null {
  try {
    const parsed = JSON.parse(line) as { format: string; id: string; createdMs: number; updatedMs: number; recordSha256: string; record: unknown };
    if (parsed.format !== "chatgpt-archive-record") return null;
    return { id: parsed.id, createdMs: parsed.createdMs, updatedMs: parsed.updatedMs, recordSha256: parsed.recordSha256, record: parsed.record };
  } catch {
    return null;
  }
}

describe("buildDedupIndex", () => {
  it("deduplicates shared nodes across versions and round-trips exactly", async () => {
    const v1 = encode(makeRecord("c1", "one"), 1, 1);
    const v2 = encode(makeRecord("c1", "two"), 1, 2);
    const fs = createMemoryFs({ "archive/records.jsonl": v1 + "\n" + v2 + "\n" });
    const summary = await buildDedupIndex(fs, "archive", decode);
    expect(summary).toEqual({ nodes: 3, versions: 2, quarantined: 0 });
    const nodes = new Map<string, unknown>();
    for (const line of fs.files.get("archive/nodes.jsonl")!.split("\n").filter(Boolean)) {
      const entry = readNode(JSON.parse(line));
      nodes.set(entry.hash, entry.node);
    }
    const versions = fs.files.get("archive/versions.jsonl")!.split("\n").filter(Boolean).map((line) => readVersion(JSON.parse(line)));
    expect(versions).toHaveLength(2);
    expect(mergeRecord(versions[0]!, nodes)).toEqual(makeRecord("c1", "one"));
    expect(mergeRecord(versions[1]!, nodes)).toEqual(makeRecord("c1", "two"));
    expect(fs.files.has("archive/nodes.jsonl.part")).toBe(false);
  });

  it("quarantines malformed lines instead of dropping them", async () => {
    const good = encode(makeRecord("c1", "one"));
    const fs = createMemoryFs({ "archive/records.jsonl": "not json\n" + good + "\n" });
    const summary = await buildDedupIndex(fs, "archive", decode);
    expect(summary.quarantined).toBe(1);
    expect(summary.versions).toBe(1);
    const quarantine = fs.files.get("archive/quarantine.jsonl")!;
    expect(quarantine).toContain("decode-failed");
    expect(quarantine).toContain("not json");
  });

  it("rebuilds idempotently over an existing index", async () => {
    const fs = createMemoryFs({ "archive/records.jsonl": encode(makeRecord("c1", "one")) + "\n" });
    await buildDedupIndex(fs, "archive", decode);
    const first = fs.files.get("archive/nodes.jsonl");
    const summary = await buildDedupIndex(fs, "archive", decode);
    expect(summary.nodes).toBe(2);
    expect(fs.files.get("archive/nodes.jsonl")).toBe(first);
  });

  it("rebuilds real files with new records and keeps media publication exclusive", async () => {
    const dir = mkdtempSync(join(tmpdir(), "chatgpt-dedup-"));
    const fs = createNodeArchiveFs();
    const records = join(dir, "records.jsonl");
    try {
      const first = encode(makeRecord("c1", "one")) + "\n";
      fs.writeText(records, "bad line\n" + first);
      expect(await buildDedupIndex(fs, dir, decode)).toEqual({ nodes: 2, versions: 1, quarantined: 1 });
      const index = fs.readText(join(dir, "nodes.jsonl"));
      fs.appendText(records, encode(makeRecord("c2", "two")) + "\nsecond bad line\n");
      const original = fs.readText(records);
      expect(await buildDedupIndex(fs, dir, decode)).toEqual({ nodes: 3, versions: 2, quarantined: 2 });
      expect(fs.readText(records)).toBe(original);
      expect(fs.readText(join(dir, "nodes.jsonl"))).not.toBe(index);
      expect(fs.readText(join(dir, "quarantine.jsonl"))).toContain("bad line");
      expect(fs.readText(join(dir, "quarantine.jsonl"))).toContain("second bad line");
      expect(readdirSync(dir).filter(name => name.endsWith(".part"))).toEqual([]);

      fs.writeText(join(dir, "media"), "original");
      fs.writeText(join(dir, "media.part"), "replacement");
      expect(() => fs.rename(join(dir, "media.part"), join(dir, "media"))).toThrow("Refusing to overwrite");
      expect(fs.readText(join(dir, "media"))).toBe("original");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps prior indexes on an interrupted read and removes all parts", async () => {
    const fs = createMemoryFs({ "archive/records.jsonl": encode(makeRecord("c1", "one")) + "\n" });
    await buildDedupIndex(fs, "archive", decode);
    const nodes = fs.files.get("archive/nodes.jsonl");
    const versions = fs.files.get("archive/versions.jsonl");
    const broken = {
      ...fs,
      async *readLines() {
        yield encode(makeRecord("c2", "two"));
        throw new Error("injected read failure");
      },
    };
    await expect(buildDedupIndex(broken, "archive", decode)).rejects.toThrow("injected read failure");
    expect(fs.files.get("archive/nodes.jsonl")).toBe(nodes);
    expect(fs.files.get("archive/versions.jsonl")).toBe(versions);
    expect([...fs.files.keys()].filter(name => name.endsWith(".part"))).toEqual([]);
  });

  it("cleans up temporary files if derived publication fails", async () => {
    const fs = createMemoryFs({ "archive/records.jsonl": encode(makeRecord("c1", "one")) + "\n" });
    await buildDedupIndex(fs, "archive", decode);
    const nodes = fs.files.get("archive/nodes.jsonl");
    const versions = fs.files.get("archive/versions.jsonl");
    await expect(buildDedupIndex({
      ...fs,
      replace() { throw new Error("injected publication failure"); },
    }, "archive", decode)).rejects.toThrow("injected publication failure");
    expect(fs.files.get("archive/nodes.jsonl")).toBe(nodes);
    expect(fs.files.get("archive/versions.jsonl")).toBe(versions);
    expect([...fs.files.keys()].filter(name => name.endsWith(".part"))).toEqual([]);
  });
});

it("reconstructs native indexes using the reference node hashes and version reader", async () => {
  const root = mkdtempSync(join(tmpdir(), "chatgpt-index-"));
  try {
    const dir = join(root, "chatgpt-test");
    mkdirSync(dir);
    const records = ["first", "second"].map(marker => makeRecord("a", marker));
    for (const record of records) {
      Object.assign(record["mapping"] as object, { special: { "10": 1e-6, "2": 0.125, "😄": 1e-7, "\ue000": "猫" } });
    }
    const source = records.map(record => encode(record)).join("\n") + "\nbroken";
    const file = join(dir, "records.jsonl");
    writeFileSync(file, source);
    const expected = join(root, "expected");
    mkdirSync(expected);
    writeFileSync(join(expected, "records.jsonl"), source);
    await buildDedupIndex(createNodeArchiveFs(), expected, decode);
    writeFileSync(join(root, "node"), "#!/bin/sh\nexit 91\n", { mode: 0o755 });
    const command = spawnSync(join(import.meta.dirname, "../../dl"), ["chatgpt", "dedup", "--out", root], {
      encoding: "utf8", env: { ...process.env, PATH: root + ":" + process.env["PATH"] },
    });
    expect(command.status, command.stderr).toBe(0);
    expect(command.stdout).toContain("Deduped 1 account(s): 4 unique nodes across 2 versions.");
    expect(readFileSync(file, "utf8")).toBe(source);
    const read = (folder: string, name: string) =>
      readFileSync(join(folder, name + ".jsonl"), "utf8").trim().split("\n").map((line): unknown => JSON.parse(line));
    const nodes = read(dir, "nodes").map(value => readNode(value));
    expect(nodes).toHaveLength(4);
    expect(nodes).toEqual(expect.arrayContaining(read(expected, "nodes")));
    const mapping = new Map<string, unknown>(nodes.map(({ hash, node }) => [hash, node]));
    expect(read(dir, "versions").map(version => mergeRecord(readVersion(version), mapping))).toEqual(records);
    expect(read(dir, "quarantine")).toEqual(read(expected, "quarantine"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
