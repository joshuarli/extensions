import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, opendir, realpath, unlink, type FileHandle } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Schema } from "effect";
import { provenanceUrl } from "../../../lib/research-provenance.ts";
import { PacketDirectorySchema, STRICT_FIELDS } from "../contract.ts";
import { openPacket, PACKET_LAYOUT } from "../packet.ts";

export const maxSourceBytes = 32 * 1024 * 1024;
export const maxDerivativeBytes = 4 * 1024 * 1024;
export const maxDerivativePassageBytes = 4096;
const maxUrlBytes = 4096;
const maxRecordBytes = 2 * maxUrlBytes;
const maxPassageBytes = 8192;
const sha256Pattern = /^[a-f0-9]{64}$/u;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export const revisionSchema = Schema.Struct({
  version: Schema.Literal(1),
  sourceId: Schema.String,
  sourceUrl: Schema.String,
  revisionId: Schema.String,
  sha256: Schema.String,
  byteLength: Schema.Number,
});
const decodeRevision = Schema.decodeUnknownSync(revisionSchema, STRICT_FIELDS);
const decodePacketDirectory = Schema.decodeUnknownSync(PacketDirectorySchema);

export type SourceRevision = typeof revisionSchema.Type;
export type ArchiveSource = {
  sourceUrl: string;
  bytes: Uint8Array;
  expectedSha256?: string;
};
export type PassageRange = {
  revisionId: string;
  startByte: number;
  endByte: number;
};

function hash(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function digest(value: string): string {
  if (typeof value !== "string" || value.length !== 64 || !sha256Pattern.test(value)) {
    throw new Error("Expected a lowercase SHA-256 digest");
  }
  return value;
}

function sourceUrl(value: string): string {
  if (typeof value !== "string" || value.length > maxUrlBytes ||
      Buffer.byteLength(value) > maxUrlBytes || /[\u0000-\u0020\u007f]/u.test(value)) {
    throw new Error("Invalid source URL");
  }
  const url = URL.parse(value);
  if (url === null) throw new Error("Invalid source URL");
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Expected an HTTP(S) source URL without credentials");
  }
  url.hash = "";
  if (Buffer.byteLength(url.href) > maxUrlBytes) throw new Error("Source URL exceeds byte limit");
  return url.href;
}

function describe(url: string, sha256: string, byteLength: number): SourceRevision {
  const sourceId = hash("research-source-v1\0" + url);
  const revisionId = hash("research-revision-v1\0" + sourceId + sha256);
  return { version: 1, sourceId, sourceUrl: url, revisionId, sha256, byteLength };
}

function encodeRecord(revision: SourceRevision | SourceDerivative): Buffer {
  return Buffer.from(JSON.stringify(revision) + "\n");
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export async function checkedDirectory(path: string, sync = false): Promise<void> {
  const file = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    if (sync) await file.sync();
  } finally {
    await file.close();
  }
}

export async function sourceDirectory(packetRoot: string): Promise<string> {
  const root = resolve(decodePacketDirectory(packetRoot));
  if (root !== await realpath(root)) throw new Error("Packet path must resolve without symlinks");
  await openPacket(root);
  return join(root, PACKET_LAYOUT.sources);
}

export async function ensureDirectory(path: string): Promise<void> {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if (!hasCode(error, "EEXIST")) throw error;
  }
  await checkedDirectory(path);
  // A second writer may see this entry before its creator has synced the parent.
  await checkedDirectory(dirname(path), true);
}

export async function readBounded(path: string, maximum: number): Promise<Buffer | null> {
  let file: FileHandle;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
  try {
    const stat = await file.stat();
    const { size } = stat;
    if (!stat.isFile() || size > maximum) throw new Error("Archive entry is not a bounded regular file");
    const bytes = Buffer.alloc(size);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
      if (bytesRead === 0) throw new Error("Archive entry changed during read");
      offset += bytesRead;
    }
    if ((await file.stat()).size !== size) throw new Error("Archive entry changed during read");
    return bytes;
  } finally {
    await file.close();
  }
}

async function checkExisting(path: string, bytes: Buffer, maximum: number): Promise<boolean> {
  const found = await readBounded(path, maximum);
  if (found === null) return false;
  if (!found.equals(bytes)) throw new Error("Conflicting bytes at an immutable archive path");
  return true;
}

export async function publish(path: string, bytes: Buffer, maximum: number): Promise<void> {
  const directory = dirname(path);
  if (!await checkExisting(path, bytes, maximum)) {
    const temporary = join(directory, ".staged-" + randomUUID());
    const file = await open(temporary, "wx", 0o600);
    try {
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      try {
        // A hard link publishes complete bytes and never replaces a competing winner.
        await link(temporary, path);
      } catch (error) {
        if (!hasCode(error, "EEXIST") || !await checkExisting(path, bytes, maximum)) throw error;
      }
    } finally {
      await unlink(temporary);
    }
  }
  await checkedDirectory(directory, true);
}

/** The caller supplies an existing, trusted packet directory. This module owns only its source records and blobs. */
export async function archiveSourceRevision(packetRoot: string, input: ArchiveSource): Promise<SourceRevision> {
  const url = sourceUrl(input.sourceUrl);
  if (provenanceUrl(input.sourceUrl) === undefined) throw new Error("Expected an HTTP(S) source URL without credentials");
  if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength > maxSourceBytes) {
    throw new Error("Source bytes exceed archive byte limit or are not bytes");
  }
  const bytes = Buffer.from(input.bytes);
  const sha256 = hash(bytes);
  if (input.expectedSha256 !== undefined && digest(input.expectedSha256) !== sha256) {
    throw new Error("Source digest mismatch");
  }
  const revision = describe(url, sha256, bytes.length);
  const directory = await sourceDirectory(packetRoot);
  const blobs = join(directory, "blobs");
  const revisions = join(directory, "revisions");
  await ensureDirectory(blobs);
  await ensureDirectory(revisions);
  await publish(join(blobs, sha256), bytes, maxSourceBytes);
  await publish(join(revisions, revision.revisionId + ".json"), encodeRecord(revision), maxRecordBytes);
  return revision;
}

/** Missing revisions return null. Published records with missing or altered bytes fail closed. */
export async function readSourceRevision(packetRoot: string, revisionId: string): Promise<{
  revision: SourceRevision;
  bytes: Buffer;
} | null> {
  digest(revisionId);
  const directory = await sourceDirectory(packetRoot);
  const revisions = join(directory, "revisions");
  try {
    await checkedDirectory(revisions);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }

  const record = await readBounded(join(revisions, revisionId + ".json"), maxRecordBytes);
  if (record === null) return null;
  const json: unknown = JSON.parse(utf8.decode(record));
  const revision = decodeRevision(json);
  const url = sourceUrl(revision.sourceUrl);
  const expected = describe(url, digest(revision.sha256), revision.byteLength);
  if (revisionId !== expected.revisionId || !record.equals(encodeRecord(expected)) ||
      !Number.isSafeInteger(revision.byteLength) || revision.byteLength < 0 || revision.byteLength > maxSourceBytes) {
    throw new Error("Invalid immutable source revision");
  }

  const blobs = join(directory, "blobs");
  await checkedDirectory(blobs);
  const bytes = await readBounded(join(blobs, revision.sha256), revision.byteLength);
  if (bytes === null || bytes.length !== revision.byteLength || hash(bytes) !== revision.sha256) {
    throw new Error("Missing or corrupt archived source bytes");
  }
  return { revision, bytes };
}

/** Raw UTF-8 passage, using a half-open byte range in one immutable revision. */
export async function readSourcePassage(packetRoot: string, range: PassageRange): Promise<{
  passageId: string;
  range: PassageRange;
  text: string;
} | null> {
  const { revisionId, startByte, endByte } = range;
  if (!Number.isSafeInteger(startByte) || !Number.isSafeInteger(endByte) ||
      startByte < 0 || endByte <= startByte || endByte - startByte > maxPassageBytes) {
    throw new Error("Invalid passage byte range");
  }
  const source = await readSourceRevision(packetRoot, revisionId);
  if (source === null) return null;
  if (endByte > source.bytes.length) throw new Error("Passage exceeds the archived source");
  const text = utf8.decode(source.bytes.subarray(startByte, endByte));
  const passageId = hash("research-passage-v1\0" + revisionId + ":" + startByte + ":" + endByte);
  return { passageId, range: { revisionId, startByte, endByte }, text };
}

export const sourceExtractorSchema = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/u)),
  version: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._+:-]{0,127}$/u)),
});
export const derivativeSchema = Schema.Struct({
  version: Schema.Literal(1),
  derivativeId: Schema.String,
  sourceId: Schema.String,
  revisionId: Schema.String,
  rawSha256: Schema.String,
  sha256: Schema.String,
  byteLength: Schema.Number,
  extractor: sourceExtractorSchema,
});
const decodeDerivative = Schema.decodeUnknownSync(derivativeSchema, STRICT_FIELDS);
const decodeExtractor = Schema.decodeUnknownSync(sourceExtractorSchema, STRICT_FIELDS);

export type SourceDerivative = typeof derivativeSchema.Type;
export type ArchiveDerivative = {
  revisionId: string;
  rawSha256: string;
  expectedSha256: string;
  extractor: SourceDerivative["extractor"];
  bytes: Uint8Array;
};
export type LoadedDerivative = { derivative: SourceDerivative; source: SourceRevision; bytes: Buffer };
export type DerivativeRange = { derivativeId: string; startByte: number; endByte: number };

function describeDerivative(
  source: SourceRevision, sha256: string, byteLength: number, extractor: SourceDerivative["extractor"],
): SourceDerivative {
  const { sourceId, revisionId, sha256: rawSha256 } = source;
  const { name, version } = extractor;
  const derivativeId = hash("research-derivative-v1\0" + JSON.stringify([revisionId, rawSha256, name, version, sha256]));
  return { version: 1, derivativeId, sourceId, revisionId, rawSha256, sha256, byteLength, extractor: { name, version } };
}

function checkTextDerivative(bytes: Buffer): void {
  if (bytes.length === 0 || bytes.includes(0) || utf8.decode(bytes).trim().length === 0) {
    throw new Error("Expected nonempty UTF-8 derivative text without NUL bytes");
  }
}

/** The acquisition caller supplies extractor identity and the checksums for its raw input and emitted text. */
export async function archiveSourceDerivative(packetRoot: string, input: ArchiveDerivative): Promise<SourceDerivative> {
  const { revisionId, rawSha256, expectedSha256 } = input;
  digest(revisionId);
  digest(rawSha256);
  const { name, version } = decodeExtractor(input.extractor);
  if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength > maxDerivativeBytes) {
    throw new Error("Derivative bytes exceed the text limit or are not bytes");
  }
  const bytes = Buffer.from(input.bytes);
  const sha256 = hash(bytes);
  if (digest(expectedSha256) !== sha256) throw new Error("Derivative digest mismatch");
  checkTextDerivative(bytes);

  const stored = await readSourceRevision(packetRoot, revisionId);
  if (stored === null || stored.revision.sha256 !== rawSha256) throw new Error("Derivative raw revision mismatch");
  const derivative = describeDerivative(stored.revision, sha256, bytes.length, { name, version });
  const directory = await sourceDirectory(packetRoot);
  const derivatives = join(directory, "derivatives");
  await ensureDirectory(derivatives);
  await publish(join(directory, "blobs", sha256), bytes, maxSourceBytes);
  await publish(join(derivatives, derivative.derivativeId + ".json"), encodeRecord(derivative), maxRecordBytes);
  return derivative;
}

/** Recheck the exact raw bytes, extractor binding and derivative bytes before admitting any quote. */
export async function readSourceDerivative(packetRoot: string, derivativeId: string): Promise<LoadedDerivative | null> {
  digest(derivativeId);
  const directory = await sourceDirectory(packetRoot);
  const derivatives = join(directory, "derivatives");
  try {
    await checkedDirectory(derivatives);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return null;
    throw error;
  }
  const record = await readBounded(join(derivatives, derivativeId + ".json"), maxRecordBytes);
  if (record === null) return null;
  const json: unknown = JSON.parse(utf8.decode(record));
  const derivative = decodeDerivative(json);
  const { revisionId, sha256, byteLength, extractor } = derivative;
  digest(sha256);
  if (!Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > maxDerivativeBytes) {
    throw new Error("Invalid text derivative size");
  }
  const stored = await readSourceRevision(packetRoot, revisionId);
  if (stored === null) throw new Error("Missing raw revision for text derivative");
  const expected = describeDerivative(stored.revision, sha256, byteLength, extractor);
  if (expected.derivativeId !== derivativeId || !record.equals(encodeRecord(expected))) {
    throw new Error("Invalid immutable text derivative");
  }
  const bytes = await readBounded(join(directory, "blobs", sha256), byteLength);
  if (bytes === null || bytes.length !== byteLength || hash(bytes) !== sha256) {
    throw new Error("Missing or corrupt derivative bytes");
  }
  checkTextDerivative(bytes);
  return { derivative, source: stored.revision, bytes };
}

export type DerivativePassage = ReturnType<typeof derivativePassage>;

/** Offsets and sha256 describe extracted text. revisionId and rawSha256 still identify the archived input. */
export function derivativePassage(loaded: LoadedDerivative, startByte: number, endByte: number) {
  if (!Number.isSafeInteger(startByte) || !Number.isSafeInteger(endByte) ||
      startByte < 0 || endByte <= startByte || endByte > loaded.bytes.length ||
      endByte - startByte > maxDerivativePassageBytes) {
    throw new Error("Invalid derivative passage byte range");
  }
  const { derivativeId, sourceId, revisionId, rawSha256, sha256, extractor } = loaded.derivative;
  const passage = utf8.decode(loaded.bytes.subarray(startByte, endByte));
  const passageId = hash("research-derivative-passage-v1\0" + derivativeId + ":" + startByte + ":" + endByte);
  return { passageId, derivativeId, sourceId, sourceUrl: loaded.source.sourceUrl, revisionId,
    rawSha256, sha256, extractor, startByte, endByte, passage };
}

/** Resolve canonical identity and bytes so evidence callers can compare the full result with a stored citation. */
export async function readSourceDerivativePassage(
  packetRoot: string, range: DerivativeRange,
): Promise<DerivativePassage | null> {
  const loaded = await readSourceDerivative(packetRoot, range.derivativeId);
  return loaded === null ? null : derivativePassage(loaded, range.startByte, range.endByte);
}

/** Enumerate published derivative records. An interrupted staging file is never canonical. */
export async function listSourceDerivatives(directory: string, maximum: number): Promise<string[]> {
  const path = join(directory, "derivatives");
  const ids: string[] = [];
  let entries;
  try {
    await checkedDirectory(path);
    entries = await opendir(path);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return ids;
    throw error;
  }
  let scanned = 0;
  for await (const entry of entries) {
    if (++scanned > 2 * maximum) throw new Error("Derivative directory exceeds the index limit");
    if (entry.name.startsWith(".staged-")) continue;
    if (!entry.isFile() || !entry.name.endsWith(".json")) throw new Error("Invalid derivative directory entry");
    ids.push(digest(entry.name.slice(0, -5)));
    if (ids.length > maximum) throw new Error("Too many derivatives to index");
  }
  return ids.sort();
}
