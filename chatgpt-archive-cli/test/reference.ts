import { join } from "node:path";
import { splitRecord, mergeRecord, canonicalNodeJson, type NodeVersion } from "../../chatgpt-archive-core/src/nodes.ts";
import { canonicalizeJson } from "../../chatgpt-archive-core/src/hash.ts";
import type { ArchiveFs } from "../src/storage.ts";

export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.filter((line) => line.length > 0);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface DedupSummary {
  nodes: number;
  versions: number;
  quarantined: number;
}

/**
 * Build a lossless, content-addressed view of `records.jsonl`:
 *   nodes.jsonl    — one line per unique mapping node, keyed by content hash
 *   versions.jsonl — one line per record version, referencing node hashes
 *   quarantine.jsonl — lines that could not be decoded or split (kept, never dropped)
 * `records.jsonl` itself is never modified. The derived index files are
 * written to `.part` files and atomically replaced individually only after
 * the input is fully consumed. An interrupted read leaves the previous
 * indexes intact. Memory is bounded by the largest single
 * record plus the set of distinct node hashes.
 */
export async function buildDedupIndex(fs: ArchiveFs, outputDir: string, decodeRecordLine: (line: string) => { id: string; createdMs: number; updatedMs: number; recordSha256: string; record: unknown } | null): Promise<DedupSummary> {
  const nodesPart = join(outputDir, "nodes.jsonl.part");
  const versionsPart = join(outputDir, "versions.jsonl.part");
  const quarantinePart = join(outputDir, "quarantine.jsonl.part");
  fs.mkdir(outputDir);
  const seenNodes = new Set<string>();
  let nodeCount = 0;
  let versionCount = 0;
  let quarantined = 0;
  const quarantine = (line: string, reason: string): void => {
    quarantined++;
    fs.appendText(quarantinePart, JSON.stringify({ reason, line }) + "\n");
  };
  try {
    fs.writeText(nodesPart, "");
    fs.writeText(versionsPart, "");
    fs.writeText(quarantinePart, "");
    for await (const line of fs.readLines(join(outputDir, "records.jsonl"))) {
      const decoded = decodeRecordLine(line);
      if (decoded === null) {
        quarantine(line, "decode-failed");
        continue;
      }
      let split;
      try {
        split = await splitRecord(decoded.record);
      } catch {
        quarantine(line, "split-failed");
        continue;
      }
      for (const entry of split.nodes) {
        if (!seenNodes.has(entry.hash)) {
          seenNodes.add(entry.hash);
          nodeCount++;
          fs.appendText(nodesPart, JSON.stringify({ hash: entry.hash, node: JSON.parse(canonicalNodeJson(entry.node)) }) + "\n");
        }
      }
      versionCount++;
      fs.appendText(versionsPart, JSON.stringify({
        id: decoded.id,
        recordSha256: decoded.recordSha256,
        createdMs: decoded.createdMs,
        updatedMs: decoded.updatedMs,
        nodes: split.version.nodes,
        extra: split.version.extra,
        ...(split.version.currentNode !== undefined ? { currentNode: split.version.currentNode } : {}),
      }) + "\n");
    }
    fs.replace(nodesPart, join(outputDir, "nodes.jsonl"));
    fs.replace(versionsPart, join(outputDir, "versions.jsonl"));
    const quarantinePath = join(outputDir, "quarantine.jsonl");
    if (quarantined > 0) {
      fs.replace(quarantinePart, quarantinePath);
    } else {
      fs.remove(quarantinePath);
    }
  } finally {
    // An interrupted read must not publish partial indexes; publication
    // can also fail, so clean up temporary files on either path.
    for (const part of [nodesPart, versionsPart, quarantinePart]) {
      try { fs.remove(part); } catch { /* best effort */ }
    }
  }
  return { nodes: nodeCount, versions: versionCount, quarantined };
}

/** Verify a rebuilt version against the original record line. */
export function verifyVersion(version: NodeVersion, nodes: ReadonlyMap<string, unknown>, originalRecord: unknown): boolean {
  try {
    const rebuilt = mergeRecord(version, nodes);
    return JSON.stringify(canonicalizeJson(rebuilt)) === JSON.stringify(canonicalizeJson(originalRecord));
  } catch {
    return false;
  }
}

export async function hashDedupFiles(fs: ArchiveFs, outputDir: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const name of ["nodes.jsonl", "versions.jsonl"]) {
    const content = fs.readText(join(outputDir, name)) ?? "";
    result[name] = await sha256Hex(content);
  }
  return result;
}
