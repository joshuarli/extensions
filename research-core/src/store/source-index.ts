import { createHash } from "node:crypto";
import { lstat, mkdtemp, open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Option, Schema } from "effect";
import { maxCodePoints, STRICT_FIELDS } from "../contract.ts";
import {
  publicationDateFilterSchema, readPublicationDateRecord, verifyPublicationDate,
  type PublicationDateFilter, type SourcePublicationDate,
} from "./publication-dates.ts";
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
export const sourceIndexQuerySchema = Schema.Struct({
  text: Schema.String.check(maxCodePoints(256), Schema.isPattern(/^(?!.*\p{Cc}).*[\p{L}\p{N}].*$/u)),
  sourceId: Schema.optionalKey(sha256),
  revisionId: Schema.optionalKey(sha256),
  derivativeId: Schema.optionalKey(sha256),
  extractor: Schema.optionalKey(sourceExtractorSchema),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
});
const decodeQuery = Schema.decodeUnknownOption(sourceIndexQuerySchema, STRICT_FIELDS);
const decodePublicationFilter = Schema.decodeUnknownOption(publicationDateFilterSchema, STRICT_FIELDS);

export const publicationQueryCoverageSchema = Schema.Struct({
  scope: Schema.Literal("known-publication-dates"),
  undatedMatchingRevisionsExcluded: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: maxDerivatives })),
});

export type SourceIndexQuery = typeof sourceIndexQuerySchema.Type;
export type SourceIndexResult =
  | { kind: "index-missing" | "index-stale" }
  | { kind: "complete"; passages: DerivativePassage[]; publicationCoverage?: typeof publicationQueryCoverageSchema.Type };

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

async function* canonicalPassages(
  packetRoot: string, ids: string[], inspect?: (loaded: LoadedDerivative) => void,
): AsyncGenerator<DerivativePassage> {
  let count = 0;
  let rawBytes = 0;
  let textBytes = 0;
  for (const id of ids) {
    const loaded = await readSourceDerivative(packetRoot, id);
    if (loaded === null) throw new Error("A canonical derivative disappeared while reading the index corpus");
    rawBytes += loaded.source.byteLength;
    textBytes += loaded.derivative.byteLength;
    if (rawBytes > maxRawBytes || textBytes > maxTextBytes) throw new Error("Index corpus exceeds the byte budget");
    inspect?.(loaded);
    for (const passage of passages(loaded)) {
      if (++count > maxPassages) throw new Error("Index corpus exceeds the passage budget");
      yield passage;
    }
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
    for await (const match of canonicalPassages(packetRoot, ids)) {
      insert.run(match.passageId, match.derivativeId, match.sourceId, match.revisionId, match.extractor.name,
        match.extractor.version, BigInt(match.startByte), BigInt(match.endByte), match.passage);
      count++;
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

const coverageColumns = Object.entries({
  passageId: 64, derivativeId: 64, sourceId: 64, revisionId: 64,
  extractorName: 64, extractorVersion: 128, body: maxDerivativePassageBytes,
}).map(([column, max]) =>
  `CASE WHEN typeof(${column}) = 'text' AND octet_length(${column}) <= ${max}
    THEN CAST(${column} AS BLOB) END AS ${column}`
).join(", ");

function exactText(value: unknown, expected: string): boolean {
  return value instanceof Uint8Array && Buffer.compare(value, Buffer.from(expected)) === 0;
}

async function checkCoverage(
  database: DatabaseSync, root: string, ids: string[], hitIds: string[], inspect?: (loaded: LoadedDerivative) => void,
): Promise<DerivativePassage[]> {
  const rows = database.prepare(`
    SELECT ${coverageColumns},
      CASE WHEN typeof(startByte) = 'integer' THEN startByte END AS startByte,
      CASE WHEN typeof(endByte) = 'integer' THEN endByte END AS endByte
    FROM passages ORDER BY rowid
  `).iterate();
  const wanted = new Set(hitIds);
  const verified = new Map<string, DerivativePassage>();
  // Prove the whole row set, even when the search found no hits or reached its limit.
  try {
    for await (const match of canonicalPassages(root, ids, inspect)) {
      const row = rows.next();
      if (row.done || !exactText(row.value["passageId"], match.passageId) ||
          !exactText(row.value["derivativeId"], match.derivativeId) ||
          !exactText(row.value["sourceId"], match.sourceId) || !exactText(row.value["revisionId"], match.revisionId) ||
          !exactText(row.value["extractorName"], match.extractor.name) ||
          !exactText(row.value["extractorVersion"], match.extractor.version) ||
          row.value["startByte"] !== match.startByte || row.value["endByte"] !== match.endByte ||
          !exactText(row.value["body"], match.passage)) {
        throw new Error("Source index coverage differs from canonical passages");
      }
      if (wanted.has(match.passageId)) verified.set(match.passageId, match);
    }
    if (!rows.next().done) throw new Error("Source index coverage differs from canonical passages");
  } finally {
    rows.return?.();
  }
  return hitIds.map((id) => {
    const passage = verified.get(id);
    if (passage === undefined) throw new Error("Source index hit lacks a canonical passage");
    return passage;
  });
}

async function filterPublicationDates(
  directory: string, hits: { passageId: string; revisionId: string }[], bounds: PublicationDateFilter,
) {
  const revisions = new Set(hits.map(({ revisionId }) => revisionId));
  if (revisions.size > maxDerivatives) throw new Error("Too many source revisions to filter");
  const records = new Map<string, SourcePublicationDate | null>();
  const unverified = new Map<string, SourcePublicationDate>();
  let undatedMatchingRevisionsExcluded = 0;
  for (const id of revisions) {
    const record = await readPublicationDateRecord(directory, id);
    records.set(id, record);
    if (record === null) {
      undatedMatchingRevisionsExcluded++;
    } else {
      const { derivativeId } = record.evidence;
      if (unverified.has(derivativeId)) throw new Error("Publication date evidence has conflicting revision identities");
      unverified.set(derivativeId, record);
    }
  }

  const { from, through } = bounds;
  return {
    coverage: { scope: "known-publication-dates" as const, undatedMatchingRevisionsExcluded },
    hits: hits.filter(({ revisionId }) => {
      const date = records.get(revisionId)?.publicationDate;
      return date !== undefined && (from === undefined || date >= from) && (through === undefined || date <= through);
    }),
    inspect(loaded: LoadedDerivative) {
      const id = loaded.derivative.derivativeId;
      const record = unverified.get(id);
      if (record === undefined) return;
      verifyPublicationDate(record, loaded);
      unverified.delete(id);
    },
    async confirm() {
      if (unverified.size > 0) throw new Error("Missing canonical publication date evidence");
      for (const [id, record] of records) {
        if (JSON.stringify(await readPublicationDateRecord(directory, id)) !== JSON.stringify(record)) {
          throw new Error("Publication dates changed during query; retry");
        }
      }
    },
  };
}

/** Search one read-only SQLite snapshot, with native FTS integrity and independently verified canonical coverage. */
export async function querySourceIndex(
  packetRoot: string, input: SourceIndexQuery, publicationFilter?: PublicationDateFilter,
): Promise<SourceIndexResult> {
  const decoded = decodeQuery(input);
  if (Option.isNone(decoded)) throw new Error("Invalid source index query");
  const dates = publicationFilter === undefined ? undefined : decodePublicationFilter(publicationFilter);
  if (dates !== undefined && Option.isNone(dates)) throw new Error("Invalid publication date filter");
  const bounds = dates === undefined ? undefined : { ...dates.value };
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
  const expectedInventory = inventoryId(ids);
  const database = new DatabaseSync(file, { readOnly: true, allowExtension: false });
  try {
    database.exec("PRAGMA trusted_schema = OFF; BEGIN");
    const table = database.prepare("SELECT substr(sql, 1, 512) AS sql FROM sqlite_schema WHERE name = ?");
    if (table.get("inventory")?.["sql"] !== inventoryTable || table.get("passages")?.["sql"] !== passagesTable) {
      throw new Error("Invalid source index schema");
    }
    const inventory = database.prepare(`
      SELECT version, CASE WHEN octet_length(digest) = 64 THEN digest END AS digest FROM inventory LIMIT 1
    `).get();
    if (inventory?.["version"] !== indexVersion || inventory["digest"] !== expectedInventory) {
      return { kind: "index-stale" };
    }
    // On the pinned Node/SQLite builds this checks the FTS5 postings against their content table.
    if (database.prepare("PRAGMA integrity_check('passages')").get()?.["integrity_check"] !== "ok") {
      throw new Error("Source index failed its FTS5 consistency check");
    }
    const phrase = '"' + text.trim().replaceAll('"', '""') + '"';
    const hits = database.prepare(`
      SELECT CASE WHEN octet_length(passageId) = 64 THEN passageId END AS passageId,
        CASE WHEN octet_length(revisionId) = 64 THEN revisionId END AS revisionId FROM passages
      WHERE passages MATCH ? AND (? IS NULL OR sourceId = ?) AND (? IS NULL OR revisionId = ?)
        AND (? IS NULL OR derivativeId = ?) AND (? IS NULL OR extractorName = ?)
        AND (? IS NULL OR extractorVersion = ?)
      ORDER BY bm25(passages), passageId LIMIT ?
    `).all(phrase, sourceId, sourceId, revisionId, revisionId, derivativeId, derivativeId, name, name, version, version,
      bounds === undefined ? limit : maxPassages + 1);
    if (hits.length > maxPassages) throw new Error("Source index exceeds the passage budget");
    const locators = hits.map(({ passageId, revisionId }) => {
      if (typeof passageId !== "string" || typeof revisionId !== "string") throw new Error("Invalid source index locator");
      return { passageId, revisionId };
    });
    // Filter before the public limit. Dates come from canonical receipts, so the SQLite format stays unchanged.
    const dated = bounds === undefined ? undefined : await filterPublicationDates(directory, locators, bounds);
    const hitIds = (dated?.hits ?? locators).slice(0, limit).map(({ passageId }) => passageId);
    const passages = await checkCoverage(database, root, ids, hitIds, dated?.inspect);
    await dated?.confirm();
    if (inventoryId(await listSourceDerivatives(directory, maxDerivatives)) !== expectedInventory) {
      return { kind: "index-stale" };
    }
    return { kind: "complete", passages, ...(dated === undefined ? {} : { publicationCoverage: dated.coverage }) };
  } finally {
    database.close();
  }
}
