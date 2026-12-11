import { createHash } from "node:crypto";
import { lstat, mkdtemp, open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Option, Schema } from "effect";
import { STRICT_FIELDS } from "../contract.ts";
import {
  checkedDirectory, derivativePassage, listSourceDerivatives, maxDerivativePassageBytes,
  readSourceDerivative, sourceDirectory, sourceExtractorSchema, type DerivativePassage, type LoadedDerivative,
} from "./source-revisions.ts";

const indexName = "index.sqlite";
const indexVersion = 1;
const maxIndexBytes = 128 * 1024 * 1024;
const maxDerivatives = 256;
const maxPassages = 20_000;
const maxRawBytes = 256 * 1024 * 1024;
const maxTextBytes = 32 * 1024 * 1024;
const inventoryTable = "CREATE TABLE inventory (version INTEGER NOT NULL, digest TEXT NOT NULL)";
const passagesTable = "CREATE VIRTUAL TABLE passages USING fts5(" +
  "passageId UNINDEXED, derivativeId UNINDEXED, sourceId UNINDEXED, revisionId UNINDEXED, " +
  "extractorName UNINDEXED, extractorVersion UNINDEXED, startByte UNINDEXED, endByte UNINDEXED, body)";
const sha256 = Schema.String.check(Schema.isBetweenLength(64, 64), Schema.isPattern(/^[a-f0-9]{64}$/u));
const querySchema = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(256), Schema.isPattern(/^(?!.*\p{Cc}).*[\p{L}\p{N}].*$/u)),
  sourceId: Schema.optionalKey(sha256),
  revisionId: Schema.optionalKey(sha256),
  derivativeId: Schema.optionalKey(sha256),
  extractor: Schema.optionalKey(sourceExtractorSchema),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
});
const decodeQuery = Schema.decodeUnknownOption(querySchema, STRICT_FIELDS);

export type SourceIndexQuery = typeof querySchema.Type;
export type SourceIndexResult =
  | { kind: "index-missing" | "index-stale" }
  | { kind: "complete"; passages: DerivativePassage[] };

function inventoryId(ids: string[]): string {
  return createHash("sha256").update("research-index-v1\0" + ids.join("\n")).digest("hex");
}

function* passages(loaded: LoadedDerivative): Generator<DerivativePassage> {
  const { bytes } = loaded;
  for (let lineStart = 0; lineStart < bytes.length;) {
    const newline = bytes.indexOf(0x0a, lineStart);
    const lineEnd = newline === -1 ? bytes.length : newline;
    for (let start = lineStart; start < lineEnd;) {
      let end = Math.min(start + maxDerivativePassageBytes, lineEnd);
      // Back up to a code-point boundary when a long line crosses the byte budget.
      while (((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
      const passage = derivativePassage(loaded, start, end);
      if (passage.passage.trim().length > 0) yield passage;
      start = end;
    }
    lineStart = lineEnd + 1;
  }
}

async function indexSources(file: string, packetRoot: string, ids: string[]): Promise<number> {
  const database = new DatabaseSync(file);
  try {
    database.exec(`
      PRAGMA page_size = 4096;
      PRAGMA max_page_count = ${maxIndexBytes / 4096};
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = FULL;
      BEGIN;
      ${inventoryTable};
      ${passagesTable};
    `);
    database.prepare("INSERT INTO inventory VALUES (?, ?)").run(indexVersion, inventoryId(ids));
    const insert = database.prepare("INSERT INTO passages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    let count = 0;
    let rawBytes = 0;
    let textBytes = 0;
    for (const id of ids) {
      const loaded = await readSourceDerivative(packetRoot, id);
      if (loaded === null) throw new Error("A canonical derivative disappeared during index rebuild");
      rawBytes += loaded.source.byteLength;
      textBytes += loaded.derivative.byteLength;
      if (rawBytes > maxRawBytes || textBytes > maxTextBytes) throw new Error("Index corpus exceeds the byte budget");
      for (const match of passages(loaded)) {
        if (++count > maxPassages) throw new Error("Index corpus exceeds the passage budget");
        insert.run(match.passageId, id, match.sourceId, match.revisionId, match.extractor.name,
          match.extractor.version, BigInt(match.startByte), BigInt(match.endByte), match.passage);
      }
    }
    database.exec("COMMIT");
    return count;
  } finally {
    database.close();
  }
}

/** Rebuild from a fixed inventory of immutable derivatives and atomically replace the disposable index. */
export async function rebuildSourceIndex(packetRoot: string): Promise<{ derivatives: number; passages: number }> {
  const directory = await sourceDirectory(packetRoot);
  const root = dirname(directory);
  const ids = await listSourceDerivatives(directory, maxDerivatives);
  const stage = await mkdtemp(join(root, ".source-index-"));
  try {
    const file = join(stage, indexName);
    await (await open(file, "wx", 0o600)).close();
    const count = await indexSources(file, root, ids);
    if ((await lstat(file)).size > maxIndexBytes) throw new Error("Index exceeds the file size budget");
    const database = await open(file, "r");
    try {
      await database.sync();
    } finally {
      await database.close();
    }
    await rename(file, join(root, indexName));
    await checkedDirectory(root, true);
    return { derivatives: ids.length, passages: count };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function indexStat(file: string) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

/** Search an immutable index snapshot. Every returned quote is reopened from its canonical derivative. */
export async function querySourceIndex(packetRoot: string, input: SourceIndexQuery): Promise<SourceIndexResult> {
  const decoded = decodeQuery(input);
  if (Option.isNone(decoded)) throw new Error("Invalid source index query");
  const { text, sourceId = null, revisionId = null, derivativeId = null, extractor, limit = 10 } = decoded.value;
  const name = extractor?.name ?? null;
  const version = extractor?.version ?? null;
  const directory = await sourceDirectory(packetRoot);
  const root = dirname(directory);
  const file = join(root, indexName);
  const stat = await indexStat(file);
  if (stat === null) return { kind: "index-missing" };
  if (!stat.isFile() || stat.size > maxIndexBytes) throw new Error("Expected a bounded regular source index");
  for (const suffix of ["-journal", "-shm", "-wal"]) {
    if (await indexStat(file + suffix) !== null) throw new Error("Unexpected source index sidecar");
  }

  const ids = await listSourceDerivatives(directory, maxDerivatives);
  const database = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  let hits;
  try {
    database.exec("PRAGMA trusted_schema = OFF");
    const table = database.prepare("SELECT substr(sql, 1, 512) AS sql FROM sqlite_schema WHERE name = ?");
    if (table.get("inventory")?.["sql"] !== inventoryTable || table.get("passages")?.["sql"] !== passagesTable) {
      throw new Error("Invalid source index schema");
    }
    const inventory = database.prepare("SELECT version, substr(digest, 1, 65) AS digest FROM inventory LIMIT 1").get();
    if (inventory?.["version"] !== indexVersion || inventory["digest"] !== inventoryId(ids)) {
      return { kind: "index-stale" };
    }
    const phrase = '"' + text.trim().replaceAll('"', '""') + '"';
    hits = database.prepare(`
      SELECT substr(passageId, 1, 65) AS passageId, substr(derivativeId, 1, 65) AS derivativeId,
        CASE WHEN typeof(startByte) = 'integer' THEN startByte END AS startByte,
        CASE WHEN typeof(endByte) = 'integer' THEN endByte END AS endByte,
        CASE WHEN octet_length(body) <= ${maxDerivativePassageBytes} THEN body END AS body
      FROM passages
      WHERE passages MATCH ? AND (? IS NULL OR sourceId = ?) AND (? IS NULL OR revisionId = ?)
        AND (? IS NULL OR derivativeId = ?) AND (? IS NULL OR extractorName = ?)
        AND (? IS NULL OR extractorVersion = ?)
      ORDER BY rank, passageId LIMIT ?
    `).all(phrase, sourceId, sourceId, revisionId, revisionId, derivativeId, derivativeId, name, name, version, version, limit);
  } finally {
    database.close();
  }

  const corpus = new Set(ids);
  const loaded = new Map<string, LoadedDerivative>();
  const results: DerivativePassage[] = [];
  for (const hit of hits) {
    const { derivativeId: hitId, startByte, endByte, passageId, body } = hit;
    if (typeof hitId !== "string" || !corpus.has(hitId) ||
        typeof startByte !== "number" || typeof endByte !== "number") {
      throw new Error("Invalid source index locator");
    }
    const input = loaded.get(hitId) ?? await readSourceDerivative(root, hitId);
    if (input === null) throw new Error("Missing canonical source index derivative");
    loaded.set(hitId, input);
    const passage = derivativePassage(input, startByte, endByte);
    if (passage.passageId !== passageId || passage.passage !== body ||
        (sourceId !== null && sourceId !== passage.sourceId) ||
        (revisionId !== null && revisionId !== passage.revisionId) ||
        (derivativeId !== null && derivativeId !== passage.derivativeId) ||
        (name !== null && (name !== passage.extractor.name || version !== passage.extractor.version))) {
      throw new Error("Source index result differs from canonical passage");
    }
    results.push(passage);
  }
  return { kind: "complete", passages: results };
}
