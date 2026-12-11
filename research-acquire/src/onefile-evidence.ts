import { createHash } from "node:crypto";
import { readStoredArchive } from "../../onefile-core/src/zip.ts";
import {
  buildEvidenceDerivative,
  EVIDENCE_DERIVATIVE_LIMITS as limits,
  type DecodeEvidencePng,
  type EvidenceDerivative,
  type PlainEvidenceExtraction,
} from "./evidence-derivative.ts";
import { ingestOnefileArchive, type IngestedOnefileArchive, type OnefileIngestionResult } from "./onefile-ingestion.ts";

export const MAX_DEFUDDLE_ARCHIVE_BYTES = 8 * 1024 * 1024;
export const DEFUDDLE_SIDECAR_PATH = /^images\/image-[1-9][0-9]*\.[a-z0-9]{1,8}$/u;

export interface DefuddleEvidenceExtraction {
  title: string;
  text: string | null;
  media: readonly { path: string; alt: string; bytes: Uint8Array | null }[];
}

/** Run the trusted local CLI on the supplied copy. Project its output into plain
 * text and only referenced sidecars; null bytes record a missing sidecar.
 * The executor owns temporary files, process and read limits, and static parsing.
 */
export type ExecuteDefuddle = (archiveBytes: Uint8Array) => Promise<DefuddleEvidenceExtraction>;

type OnefileEvidenceResult =
  | { ok: true; value: { archive: IngestedOnefileArchive; derivative: EvidenceDerivative } }
  | Extract<OnefileIngestionResult, { ok: false }>
  | { ok: false; kind: "archive-limit" | "unsupported-archive-format"; message: string };

function hash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Join referenced CLI sidecars to exact captured bytes before invoking the raster decoder. */
export async function extractOnefileEvidence(
  bytes: Uint8Array | undefined,
  options: { requestedUrl?: string; execute: ExecuteDefuddle; decodePng?: DecodeEvidencePng },
): Promise<OnefileEvidenceResult> {
  if (bytes && bytes.byteLength > MAX_DEFUDDLE_ARCHIVE_BYTES) {
    return { ok: false, kind: "archive-limit", message: "Onefile exceeds the Defuddle input byte limit" };
  }
  const ingested = ingestOnefileArchive(bytes, options.requestedUrl);
  if (!ingested.ok) return ingested;
  const archive = ingested.value;
  try {
    // Defuddle's ZIP sidecar path is supported for appended Onefile only.
    readStoredArchive(archive.archiveBytes);
  } catch {
    return { ok: false, kind: "unsupported-archive-format", message: "Defuddle requires appended ZIP Onefile" };
  }
  if (archive.localizedMedia.length > limits.archiveMedia) throw new RangeError("Onefile media count exceeds the evidence limit");
  const extraction = await options.execute(Uint8Array.from(archive.archiveBytes));
  if (extraction.media.length > limits.selectedMedia) throw new RangeError("Defuddle media count exceeds the evidence limit");

  // The CLI deduplicates equal image bytes. Use the first exact archive entry
  // as the label; this recovers byte identity, not the original element's URL.
  const captured = new Map<string, IngestedOnefileArchive["localizedMedia"][number]>();
  for (const file of archive.localizedMedia) {
    const digest = hash(file.data);
    if (!captured.has(digest)) captured.set(digest, file);
  }
  const media = extraction.media.map(({ path, alt, bytes }): NonNullable<PlainEvidenceExtraction["media"]>[number] => {
    if (path.length > limits.fieldBytes || !DEFUDDLE_SIDECAR_PATH.test(path)) {
      throw new TypeError("Defuddle returned an invalid local sidecar path");
    }
    if (bytes === null) return { entryName: path, alt, unavailable: "Defuddle sidecar missing" };
    if (bytes.byteLength > MAX_DEFUDDLE_ARCHIVE_BYTES) throw new RangeError("Defuddle sidecar exceeds the input byte limit");
    const file = captured.get(hash(bytes));
    if (!file || Buffer.compare(file.data, bytes) !== 0) {
      return { entryName: path, alt, unavailable: "Defuddle sidecar absent from archive" };
    }
    return { entryName: file.name, alt };
  });
  const derivative = await buildEvidenceDerivative(archive, { title: extraction.title, text: extraction.text, media }, options.decodePng);
  return { ok: true, value: { archive, derivative } };
}
