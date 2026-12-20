import { canonicalizeJson, sha256CanonicalJson } from "./hash.ts";
import { isObject as isRecord } from "./schema.ts";

export interface NodeVersion {
  readonly id: string;
  readonly recordSha256: string;
  readonly createdMs: number;
  readonly updatedMs: number;
  readonly nodes: readonly { key: string; hash: string }[];
  readonly extra: Record<string, unknown>;
  readonly currentNode?: string;
}

export interface DedupState {
  readonly nodes: Map<string, unknown>;
  readonly versions: NodeVersion[];
}

/**
 * Split one record into content-addressed mapping nodes plus a version
 * manifest. Nodes that repeat byte-for-byte across versions hash to the
 * same key, so a changed conversation stores only its new nodes. The
 * `extra` object preserves every top-level field outside `mapping` and
 * `current_node`, so reconstruction is exact for any record shape.
 */
export async function splitRecord(record: unknown): Promise<{ nodes: Array<{ hash: string; node: unknown }>; version: NodeVersion }> {
  if (!isRecord(record) || !isRecord(record["mapping"])) {
    throw new Error("Record has no mapping to split");
  }
  const nodes: Array<{ hash: string; node: unknown }> = [];
  const nodeRefs: Array<{ key: string; hash: string }> = [];
  for (const [key, node] of Object.entries(record["mapping"])) {
    const hash = await sha256CanonicalJson(node);
    nodes.push({ hash, node });
    nodeRefs.push({ key, hash });
  }
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key !== "mapping" && key !== "current_node") extra[key] = value;
  }
  const version: NodeVersion = {
    id: typeof record["id"] === "string" ? record["id"] : "",
    recordSha256: "",
    createdMs: 0,
    updatedMs: 0,
    nodes: nodeRefs,
    extra,
    ...(typeof record["current_node"] === "string" ? { currentNode: record["current_node"] } : {}),
  };
  return { nodes, version };
}

/** Reconstruct a record from its version manifest and the node store. */
export function mergeRecord(version: NodeVersion, nodes: ReadonlyMap<string, unknown>): unknown {
  const mapping: Record<string, unknown> = {};
  for (const ref of version.nodes) {
    const node = nodes.get(ref.hash);
    if (node === undefined) throw new Error("Missing conversation node " + ref.hash);
    mapping[ref.key] = node;
  }
  const result: Record<string, unknown> = { ...version.extra, mapping };
  if (version.currentNode !== undefined) result["current_node"] = version.currentNode;
  return result;
}

export function canonicalNodeJson(node: unknown): string {
  return JSON.stringify(canonicalizeJson(node));
}
