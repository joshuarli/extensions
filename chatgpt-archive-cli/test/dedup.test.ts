import { describe, expect, it } from "vitest";
import type { ArchivedRecord } from "../../chatgpt-archive-core/src/index.ts";
import { createMemoryFs } from "./fakes.ts";
import { buildDedupIndex } from "../src/dedup.ts";
import { mergeRecord } from "../../chatgpt-archive-core/src/nodes.ts";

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
      const entry = JSON.parse(line) as { hash: string; node: unknown };
      nodes.set(entry.hash, entry.node);
    }
    const versions = fs.files.get("archive/versions.jsonl")!.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(versions).toHaveLength(2);
    expect(mergeRecord(versions[0]! as never, nodes)).toEqual(makeRecord("c1", "one"));
    expect(mergeRecord(versions[1]! as never, nodes)).toEqual(makeRecord("c1", "two"));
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
});
