import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import { crc32 } from "../../onefile-core/src/crc32.ts";
import type { IngestedOnefileArchive } from "./onefile-ingestion.ts";

type EvidenceSource = Pick<IngestedOnefileArchive, "provenance" | "localizedMedia" | "deferredResources">;
type UnavailableMedia = "Defuddle sidecar missing" | "Defuddle sidecar absent from archive";

export interface PlainEvidenceExtraction {
  title?: string;
  text: string | null;
  media?: readonly {
    entryName: string;
    alt: string;
    unavailable?: UnavailableMedia;
  }[];
}

interface RasterPixels {
  width: number;
  height: number;
  rgba: Uint8Array;
}

/** A trusted in-memory PNG decoder must enforce these limits before allocating pixels. */
export type DecodeEvidencePng = (
  bytes: Uint8Array,
  limits: Readonly<{ maxDimension: number; maxPixels: number }>,
) => RasterPixels | null | Promise<RasterPixels | null>;

type MediaFailure = "not captured" | "PNG input limit exceeded" | "unsupported raster format" |
  "PNG decoder unavailable" | "invalid PNG raster or dimensions" | "media output limit exceeded" | UnavailableMedia;

/** The full bounded prose as escaped by this renderer, within the canonical Markdown. */
export interface ContentCopyWitness {
  contentSha256: string;
  startByte: number;
  endByte: number;
}

export interface EvidenceDerivative {
  markdown: string;
  contentCopy: ContentCopyWitness | null;
  provenance: EvidenceSource["provenance"];
  media: { path: string; mime: "image/png"; bytes: Uint8Array }[];
  deferredMedia: { entryName: string; reason: MediaFailure }[];
  unresolvedAtCapture: number | null;
}

export const EVIDENCE_DERIVATIVE_LIMITS = Object.freeze({
  textBytes: 64 * 1024,
  fieldBytes: 2048,
  markdownBytes: 512 * 1024,
  selectedMedia: 8,
  archiveMedia: 512,
  pngInputBytes: 2 * 1024 * 1024,
  mediaOutputBytes: 8 * 1024 * 1024,
  maxDimension: 2048,
  maxPixels: 1024 * 1024,
});

const limits = EVIDENCE_DERIVATIVE_LIMITS;
const extractedTextHeading = "## Extracted text";
const captureLabel = "Captured at: ";
const selectedMediaHeading = "## Selected media";
const unresolvedHeading = "## Unresolved at capture";
const noText = "Extracted text is unavailable.";
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pngDecodeLimits = Object.freeze({ maxDimension: limits.maxDimension, maxPixels: limits.maxPixels });

// Character references render as text in CommonMark. Encoding all ASCII punctuation
// keeps link, image, HTML, fence, and extension syntax out of untrusted fields.
function markdownText(value: string, label: string, maxBytes: number = limits.fieldBytes): string {
  if (value.length > maxBytes || Buffer.byteLength(value) > maxBytes) {
    throw new RangeError(`${label} exceeds the evidence byte limit`);
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) {
    throw new TypeError(`${label} contains control characters`);
  }
  return value.replace(/\r\n?/gu, "\n")
    .replace(/[\u0021-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u007e]/gu, (char) => `&#${char.charCodeAt(0)};`);
}

function inlineText(value: string, label: string): string {
  return markdownText(value, label).replace(/[\n\t]/gu, " ");
}

/** Read the receipt timestamp only if it agrees with the canonical projection. */
export function verifiedCaptureInstant(markdown: Buffer, capturedAtMs: number): string | null {
  const date = new Date(capturedAtMs);
  if (!Number.isFinite(date.valueOf())) return null;
  const instant = date.toISOString();
  const boundary = "\n" + captureLabel + instant + "\n\n" + extractedTextHeading + "\n\n";
  return markdown.includes(boundary) ? instant : null;
}

/** Verify recorded offsets against the renderer's literal boundaries.
 * Escaped user fields cannot emit a literal Markdown heading.
 */
export function matchesContentCopy(markdown: Buffer, witness: ContentCopyWitness | null): boolean {
  const marker = "\n\n" + extractedTextHeading + "\n\n";
  const heading = markdown.indexOf(marker);
  if (heading < 0 || markdown.at(-1) !== 10) return false;
  const startByte = heading + marker.length;
  const footer = markdown.indexOf("\n\n## ", startByte);
  const endByte = footer < 0 ? markdown.length - 1 : footer;
  if (startByte >= endByte) return false;
  if (footer >= 0 && ![selectedMediaHeading, unresolvedHeading].some((label) =>
    markdown.toString("utf8", footer + 2, footer + 3 + label.length) === label + "\n")) return false;
  const body = markdown.subarray(startByte, endByte);
  const text = body.toString("utf8");
  if (witness === null) return text === noText;
  if (startByte !== witness.startByte || endByte !== witness.endByte) return false;
  return text !== noText && text.trim().length > 0 &&
    createHash("sha256").update(body).digest("hex") === witness.contentSha256;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "ascii");
  chunk.set(data, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}

// Encode only pixels. No input chunks, metadata, or trailing bytes are copied.
function encodePng({ width, height, rgba }: RasterPixels): Uint8Array {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = width * 4;
  const scanlines = Buffer.alloc((stride + 1) * height);
  for (let row = 0; row < height; row++) {
    scanlines.set(rgba.subarray(row * stride, (row + 1) * stride), row * (stride + 1) + 1);
  }
  return Buffer.concat([
    pngSignature,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(scanlines)),
    pngChunk("IEND", new Uint8Array()),
  ]);
}

async function normalizeMedia(bytes: Uint8Array, decodePng?: DecodeEvidencePng): Promise<Uint8Array | MediaFailure> {
  if (bytes.length > limits.pngInputBytes) return "PNG input limit exceeded";
  if (!pngSignature.every((byte, index) => byte === bytes[index])) return "unsupported raster format";
  if (!decodePng) return "PNG decoder unavailable";

  let raster: RasterPixels | null;
  try {
    raster = await decodePng(Uint8Array.from(bytes), pngDecodeLimits);
  } catch {
    return "invalid PNG raster or dimensions";
  }
  if (raster === null) return "invalid PNG raster or dimensions";
  const { width, height, rgba } = raster;
  if (!Number.isInteger(width) || width < 1 || width > limits.maxDimension ||
      !Number.isInteger(height) || height < 1 || height > limits.maxDimension ||
      width * height > limits.maxPixels || !(rgba instanceof Uint8Array) || rgba.length !== width * height * 4) {
    return "invalid PNG raster or dimensions";
  }
  return encodePng(raster);
}

/**
 * Render supplied plain extraction as CommonMark and return its local assets in memory.
 * Callers own text extraction and provide any trusted PNG decoder. Markdown and its
 * generated media paths share the same output directory when a caller persists them.
 */
export async function buildEvidenceDerivative(
  source: EvidenceSource,
  extraction: PlainEvidenceExtraction,
  decodePng?: DecodeEvidencePng,
): Promise<EvidenceDerivative> {
  const selections = extraction.media ?? [];
  if (selections.length > limits.selectedMedia || source.localizedMedia.length > limits.archiveMedia) {
    throw new RangeError("Media count exceeds the evidence limit");
  }
  const selected = selections.map(({ entryName, alt, unavailable }) => ({
    entryName,
    label: inlineText(entryName, "Media entry name"),
    alt: inlineText(alt, "Media description"),
    unavailable,
  }));
  const { requestedUrl, finalUrl, capturedAtMs } = source.provenance;
  const provenance = { requestedUrl, finalUrl, capturedAtMs };
  const title = inlineText(extraction.title ?? "", "Title").trim();
  const text = markdownText(extraction.text ?? "", "Extracted text", limits.textBytes);
  const lines = [
    `# ${title || "Evidence"}`, "", "## Provenance", "",
    `Requested URL: ${requestedUrl === null ? "Unknown" : inlineText(requestedUrl, "Requested URL")}`,
    `Saved URL: ${inlineText(finalUrl, "Saved URL")}`,
    captureLabel + new Date(capturedAtMs).toISOString(), "",
    extractedTextHeading, "",
  ];
  const startByte = Buffer.byteLength(lines.join("\n")) + 1;
  const contentCopy = text.trim() ? {
    contentSha256: createHash("sha256").update(text).digest("hex"),
    startByte,
    endByte: startByte + Buffer.byteLength(text),
  } : null;
  lines.push(contentCopy === null ? noText : text);
  const media = new Map<string, EvidenceDerivative["media"][number]>();
  const deferredMedia: EvidenceDerivative["deferredMedia"] = [];
  const archived = new Map(source.localizedMedia.map(({ name, data }) => [name, data]));
  let mediaBytes = 0;
  if (selected.length > 0) lines.push("", selectedMediaHeading);
  for (const { entryName, label, alt, unavailable } of selected) {
    const bytes = archived.get(entryName);
    const png = unavailable ?? (bytes === undefined ? "not captured" : await normalizeMedia(bytes, decodePng));
    const defer = (reason: MediaFailure) => {
      deferredMedia.push({ entryName, reason });
      lines.push("", `Deferred media: ${label} (${reason}).`);
    };
    if (typeof png === "string") {
      defer(png);
      continue;
    }
    const digest = createHash("sha256").update(png).digest("hex");
    const path = `media/${digest}.png`;
    if (!media.has(path)) {
      if (mediaBytes + png.byteLength > limits.mediaOutputBytes) {
        defer("media output limit exceeded");
        continue;
      }
      media.set(path, { path, mime: "image/png", bytes: png });
      mediaBytes += png.byteLength;
    }
    lines.push("", `![${alt}](${path})`);
  }

  const unresolvedAtCapture = source.deferredResources?.length ?? null;
  if (unresolvedAtCapture === null) {
    lines.push("", unresolvedHeading, "", "Unresolved resources were not recorded in the source archive.");
  } else if (unresolvedAtCapture > 0) {
    lines.push("", unresolvedHeading, "", `${unresolvedAtCapture} resource(s) remain unresolved in the source archive.`);
  }
  const markdown = lines.join("\n") + "\n";
  if (Buffer.byteLength(markdown) > limits.markdownBytes) throw new RangeError("Markdown exceeds the evidence byte limit");
  return { markdown, contentCopy, provenance, media: [...media.values()], deferredMedia, unresolvedAtCapture };
}
