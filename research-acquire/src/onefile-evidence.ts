import { createHash } from "node:crypto";
import {
  buildEvidenceDerivative,
  EVIDENCE_DERIVATIVE_LIMITS as limits,
  type DecodeEvidencePng,
  type EvidenceDerivative,
  type PlainEvidenceExtraction,
} from "./evidence-derivative.ts";
import {
  ingestOnefileArchive, MAX_ONEFILE_ARCHIVE_BYTES, type IngestedOnefileArchive, type OnefileIngestionResult,
} from "./onefile-ingestion.ts";

export const MAX_DEFUDDLE_ARCHIVE_BYTES = MAX_ONEFILE_ARCHIVE_BYTES;
export const DEFUDDLE_SIDECAR_PATH = /^images\/image-[1-9][0-9]*\.[a-z0-9]{1,8}$/u;
export const DEFUDDLE_EXTRACTOR = "defuddle-linkedom-v1";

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
  | { ok: false; kind: "unsupported-archive-format" | "invalid-provenance"; message: string };

function hash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Join referenced CLI sidecars to exact captured bytes before invoking the raster decoder. */
export async function extractOnefileEvidence(
  bytes: Uint8Array | undefined,
  options: { requestedUrl?: string; execute: ExecuteDefuddle; decodePng?: DecodeEvidencePng; normalizeUrl?: (url: string) => string | undefined },
): Promise<OnefileEvidenceResult> {
  const ingested = ingestOnefileArchive(bytes, options.requestedUrl);
  if (!ingested.ok) return ingested;
  const archive = ingested.value;
  if (options.normalizeUrl) {
    const { requestedUrl, finalUrl } = archive.provenance;
    const requested = requestedUrl === null ? null : options.normalizeUrl(requestedUrl);
    const saved = options.normalizeUrl(finalUrl);
    if (requested === undefined || saved === undefined) {
      return { ok: false, kind: "invalid-provenance", message: "Onefile URL provenance is invalid" };
    }
    archive.provenance = { ...archive.provenance, requestedUrl: requested, finalUrl: saved };
  }
  if (archive.layout !== "appended") {
    return { ok: false, kind: "unsupported-archive-format", message: "Defuddle requires appended ZIP Onefile" };
  }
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
