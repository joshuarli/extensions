import { Schema } from "effect";
import { matchesContentCopy, type ContentCopyWitness } from "../../research-acquire/src/evidence-derivative.ts";
import { Digest, readRecord, writeRecord } from "./offline-records.ts";
import type { LoadedDerivative, SourceDerivative } from "./store/source-revisions.ts";

const ContentCopyRecord = Schema.Struct({
  version: Schema.Literal(1),
  sourceId: Digest,
  revisionId: Digest,
  rawSha256: Digest,
  derivativeId: Digest,
  sha256: Digest,
  contentSha256: Digest,
  startByte: Schema.Int,
  endByte: Schema.Int,
});

/** Called by production ingestion with the witness emitted alongside the archived derivative. */
export async function writeContentCopy(directory: string, derivative: SourceDerivative, witness: ContentCopyWitness | null): Promise<void> {
  if (witness === null) return;
  const { sourceId, revisionId, rawSha256, derivativeId, sha256 } = derivative;
  await writeRecord(directory, "content-copies", derivativeId, {
    version: 1, sourceId, revisionId, rawSha256, derivativeId, sha256, ...witness,
  });
}

/** Only pass a canonical load from readSourceDerivative. Older or conflicting records
 * contribute no content-copy witness and keep their existing citation identities.
 */
export async function readContentCopy(directory: string, { derivative, bytes }: LoadedDerivative): Promise<string | null> {
  if (derivative.extractor.name !== "defuddle-pandoc") return null;
  const { sourceId, revisionId, rawSha256, derivativeId, sha256 } = derivative;
  const record = await readRecord(directory, "content-copies", derivativeId, ContentCopyRecord).catch(() => null);
  if (record === null || record.sourceId !== sourceId || record.revisionId !== revisionId || record.rawSha256 !== rawSha256 ||
      record.derivativeId !== derivativeId || record.sha256 !== sha256 || !matchesContentCopy(bytes, record)) return null;
  return record.contentSha256;
}
