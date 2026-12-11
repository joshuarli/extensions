import { createHash } from "node:crypto";

export const PDF_EVIDENCE_LIMITS = Object.freeze({
  inputBytes: 8 * 1024 * 1024,
  pages: 64,
  textBytes: 64 * 1024,
  timeoutMs: 5000,
});

export interface PdfExtractorIdentity {
  name: string;
  version: string;
  sha256: string;
}

type PdfExtractorFailure = {
  status: "unsupported" | "timeout" | "over-budget" | "failed";
  reason: string;
};

export interface PdfExtractor {
  identity: PdfExtractorIdentity;
  /** Use a verified text-only runner. For untrusted input, the caller must
   * enforce filesystem, network, CPU, memory, and deadline limits in the runner.
   * Return only after the worker has exited, including on timeout.
   */
  run: (pdf: Uint8Array, limits: typeof PDF_EVIDENCE_LIMITS) => Promise<PdfExtractorFailure | {
    status: "pages";
    pages: readonly { text: string; rasterDetected: boolean }[];
  }>;
}

interface PdfPageLocator {
  page: number;
  /** Half-open byte range in the UTF-8 text, excluding page separators. */
  startByte: number;
  endByte: number;
  /** A raster signal from the extractor on a page with no extracted text. */
  rasterDetected: boolean;
}

type PdfExtraction =
  | PdfExtractorFailure
  | { status: "truncated"; reason: "missing-final-eof" }
  | { status: "text" | "image-only" | "no-text"; text: string; pages: PdfPageLocator[] };

interface PdfEvidence {
  /** Oversized input stays with the caller. */
  original: { bytes: Uint8Array; sha256: string } | null;
  extractor: PdfExtractorIdentity | null;
  extraction: PdfExtraction;
}

async function runExtraction(pdf: Uint8Array, extractor: PdfExtractor): Promise<PdfExtraction> {
  const limits = PDF_EVIDENCE_LIMITS;
  const invalid = { status: "failed", reason: "invalid-extractor-output" } as const;
  try {
    const result = await extractor.run(Uint8Array.from(pdf), limits);
    if (result.status !== "pages") {
      const { status, reason } = result;
      if ((status === "unsupported" || status === "timeout" || status === "over-budget" || status === "failed") &&
          typeof reason === "string" && /^[a-z][a-z0-9-]{0,63}$/u.test(reason)) return { status, reason };
      return invalid;
    }
    if (!Array.isArray(result.pages)) return invalid;
    if (result.pages.length > limits.pages) return { status: "over-budget", reason: "pages" };
    const pages: PdfPageLocator[] = [];
    const texts: string[] = [];
    let offset = 0;
    for (const { text: extractedText, rasterDetected } of result.pages) {
      if (typeof extractedText !== "string" || !extractedText.isWellFormed() || typeof rasterDetected !== "boolean") return invalid;
      const text = extractedText.trim();
      const endByte = offset + Buffer.byteLength(text);
      if (endByte > limits.textBytes) return { status: "over-budget", reason: "text-bytes" };
      pages.push({ page: pages.length + 1, startByte: offset, endByte, rasterDetected: !text && rasterDetected });
      texts.push(text);
      offset = endByte + 2;
    }
    if (texts.some(Boolean)) return { status: "text", text: texts.join("\n\n"), pages };
    for (const page of pages) page.startByte = page.endByte = 0;
    return { status: pages.length > 0 && pages.every((page) => page.rasterDetected) ? "image-only" : "no-text", text: "", pages };
  } catch {
    return { status: "failed", reason: "extractor" };
  }
}

export async function extractPdfEvidence(input: Uint8Array, executor?: PdfExtractor): Promise<PdfEvidence> {
  const extractor = executor ? { ...executor.identity } : null;
  if (input.byteLength > PDF_EVIDENCE_LIMITS.inputBytes) {
    return { original: null, extractor, extraction: { status: "over-budget", reason: "input-bytes" } };
  }
  const bytes = Buffer.from(input);
  const original = { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  if (!/^%PDF-(?:1\.[0-7]|2\.0)[\r\n]/u.test(bytes.toString("latin1", 0, 9))) {
    return { original, extractor, extraction: { status: "unsupported", reason: "header" } };
  }
  let end = bytes.length;
  while (end > 0 && "\0\t\n\f\r ".includes(String.fromCharCode(bytes[end - 1] ?? -1))) end--;
  if (end < 5 || bytes.toString("latin1", end - 5, end) !== "%%EOF") {
    return { original, extractor, extraction: { status: "truncated", reason: "missing-final-eof" } };
  }
  if (!executor) return { original, extractor, extraction: { status: "unsupported", reason: "isolated-extractor-unavailable" } };
  return { original, extractor, extraction: await runExtraction(bytes, executor) };
}
