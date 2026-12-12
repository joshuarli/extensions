import { Schema } from "effect";
import { matchesContentCopy, verifiedCaptureInstant, type ContentCopyWitness } from "../../research-acquire/src/evidence-derivative.ts";
import { DEFUDDLE_EXTRACTOR } from "../../research-acquire/src/onefile-evidence.ts";
import { Digest, readRecord, writeRecord } from "./offline-records.ts";
import type { LoadedDerivative, SourceDerivative } from "./store/source-revisions.ts";

const bindingFields = {
  sourceId: Digest,
  revisionId: Digest,
  rawSha256: Digest,
  derivativeId: Digest,
  sha256: Digest,
};
const witnessFields = {
  contentSha256: Digest,
  startByte: Schema.Int,
  endByte: Schema.Int,
};
const captureFields = {
  requestedUrl: Schema.NullOr(Schema.String),
  finalUrl: Schema.String,
  capturedAtMs: Schema.Int,
  completeness: Schema.Literal("unknown"),
  unresolvedAtCapture: Schema.NullOr(Schema.Int),
  deferredMedia: Schema.Int,
};
// Keep the public ingest response at v1. The private stored capture can carry its own proof.
export const CaptureReceipt = Schema.Struct({ version: Schema.Literal(1), ...captureFields });
const StoredCapture = Schema.Union([
  CaptureReceipt,
  Schema.Struct({
    version: Schema.Literal(2), ...captureFields, ...bindingFields,
    contentCopy: Schema.NullOr(Schema.Struct(witnessFields)),
  }),
]);
const PrototypeCopy = Schema.Struct({ version: Schema.Literal(1), ...bindingFields, ...witnessFields });

function binding(derivative: SourceDerivative) {
  const { sourceId, revisionId, rawSha256, derivativeId, sha256 } = derivative;
  return { sourceId, revisionId, rawSha256, derivativeId, sha256 };
}

function isBound(record: ReturnType<typeof binding>, derivative: SourceDerivative): boolean {
  const { sourceId, revisionId, rawSha256, derivativeId, sha256 } = derivative;
  return record.sourceId === sourceId && record.revisionId === revisionId && record.rawSha256 === rawSha256 &&
    record.derivativeId === derivativeId && record.sha256 === sha256;
}

/** New captures publish their evidence together in one immutable record.
 * A v1 replay must keep the old receipt byte-for-byte at its existing key.
 */
export async function writeCaptureReceipt(
  directory: string, derivative: SourceDerivative, capture: typeof CaptureReceipt.Type, witness: ContentCopyWitness | null,
): Promise<void> {
  const id = derivative.derivativeId;
  const existing = await readRecord(directory, "captures", id, StoredCapture);
  const record = existing?.version === 1 ? capture : { ...capture, version: 2, ...binding(derivative), contentCopy: witness };
  await writeRecord(directory, "captures", id, record);
}

type Indeterminate = {
  kind: "indeterminate";
  reason: "capture-missing" | "capture-unreadable" | "capture-mismatch" | "witness-unreadable" | "witness-mismatch";
};
export type ContentCopyRead = string | null | Indeterminate;
const indeterminate = (reason: Indeterminate["reason"]): Indeterminate => ({ kind: "indeterminate", reason });

/** Only pass a canonical load from readSourceDerivative. An indeterminate result
 * must block grouping. A v1 receipt with no sidecar has unknown copy status:
 * v1 cannot tell whether it ever had a witness.
 */
export async function readCaptureEvidence(
  directory: string, { derivative, source, bytes }: LoadedDerivative,
): Promise<{ contentSha256: string | null; capturedAt: string } | null | Indeterminate> {
  if (derivative.extractor.name !== DEFUDDLE_EXTRACTOR && derivative.extractor.name !== "defuddle-pandoc") return null;
  const id = derivative.derivativeId;
  const capture = await readRecord(directory, "captures", id, StoredCapture).catch(() => indeterminate("capture-unreadable"));
  if (capture === null) return indeterminate("capture-missing");
  if ("kind" in capture) return capture;
  if (capture.finalUrl !== source.sourceUrl) return indeterminate("capture-mismatch");
  const capturedAt = verifiedCaptureInstant(bytes, capture.capturedAtMs);
  if (capturedAt === null) return indeterminate("capture-mismatch");
  if (capture.version === 2) {
    if (!isBound(capture, derivative)) return indeterminate("capture-mismatch");
    if (!matchesContentCopy(bytes, capture.contentCopy)) return indeterminate("witness-mismatch");
    return { capturedAt, contentSha256: capture.contentCopy?.contentSha256 ?? null };
  }
  const record = await readRecord(directory, "content-copies", id, PrototypeCopy).catch(() => indeterminate("witness-unreadable"));
  if (record === null) return { capturedAt, contentSha256: null };
  if ("kind" in record) return record;
  if (!isBound(record, derivative) || !matchesContentCopy(bytes, record)) return indeterminate("witness-mismatch");
  return { capturedAt, contentSha256: record.contentSha256 };
}

export async function readContentCopy(directory: string, loaded: LoadedDerivative): Promise<ContentCopyRead> {
  const receipt = await readCaptureEvidence(directory, loaded);
  return receipt === null || "kind" in receipt ? receipt : receipt.contentSha256;
}
