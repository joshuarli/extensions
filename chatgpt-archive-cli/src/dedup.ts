import { join } from "node:path";
import { splitRecord, mergeRecord, canonicalNodeJson, type NodeVersion } from "../../chatgpt-archive-core/src/nodes.ts";
import { canonicalizeJson } from "../../chatgpt-archive-core/src/hash.ts";
import { sha256Hex, type ArchiveFs } from "./storage.ts";

/**
 * Build a lossless, content-addressed view of `records.jsonl`:
 *   nodes.jsonl    — one line per unique mapping node, keyed by content hash
 *   versions.jsonl — one line per record version, referencing node hashes
 * `records.jsonl` itself is never modified. Rebuilding is idempotent:
 * the same input always yields the same two files.
 */
export async function buildDedupIndex(fs: ArchiveFs, outputDir: string, decodeRecordLine: (line: string) => { id: string; createdMs: number; updatedMs: number; recordSha256: string; record: unknown } | null): Promise<{ nodes: number; versions: number }> {
  const content = fs.readText(join(outputDir, "records.jsonl")) ?? "";
  const seenNodes = new Set<string>();
  const nodeLines: string[] = [];
  const versionLines: string[] = [];
  for (const line of content.split("\n")) {
    if (line.trim() === "") continue;
    const decoded = decodeRecordLine(line);
    if (decoded === null) continue;
    const { nodes, version } = await splitRecord(decoded.record);
    for (const entry of nodes) {
      if (!seenNodes.has(entry.hash)) {
        seenNodes.add(entry.hash);
        nodeLines.push(JSON.stringify({ hash: entry.hash, node: JSON.parse(canonicalNodeJson(entry.node)) }));
      }
    }
    versionLines.push(JSON.stringify({
      id: decoded.id,
      recordSha256: decoded.recordSha256,
      createdMs: decoded.createdMs,
      updatedMs: decoded.updatedMs,
      nodes: version.nodes,
      extra: version.extra,
      ...(version.currentNode !== undefined ? { currentNode: version.currentNode } : {}),
    }));
  }
  fs.writeText(join(outputDir, "nodes.jsonl"), nodeLines.length > 0 ? nodeLines.join("\n") + "\n" : "");
  fs.writeText(join(outputDir, "versions.jsonl"), versionLines.length > 0 ? versionLines.join("\n") + "\n" : "");
  return { nodes: seenNodes.size, versions: versionLines.length };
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
