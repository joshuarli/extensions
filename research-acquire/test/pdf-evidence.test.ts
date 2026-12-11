import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { extractPdfEvidence, PDF_EVIDENCE_LIMITS as limits, type PdfExtractor } from "../src/pdf-evidence.ts";

const textPdf = readFileSync(new URL("./fixtures/pdf-text.pdf", import.meta.url));
const identity = { name: "synthetic test extractor", version: "1", sha256: "0".repeat(64) };
const extractor = (result: Awaited<ReturnType<PdfExtractor["run"]>>): PdfExtractor => ({
  identity, run: async () => result,
});
const textHash = "68fc7de3e781103eca630ef98a592d2fe2bfc476b53dde622b887c4c2319a997";

test("retains original bytes and locates page ranges in UTF-8 extraction text", async () => {
  const result = await extractPdfEvidence(textPdf, {
    identity,
    async run(copy, budgets) {
      assert.deepEqual(copy, Uint8Array.from(textPdf));
      assert.deepEqual(budgets, limits);
      copy.fill(0);
      return {
        status: "pages",
        pages: [{ text: "Café field notes.", rasterDetected: false }, { text: "Second page.", rasterDetected: false }],
      };
    },
  });
  assert.deepEqual(result.original, { bytes: textPdf, sha256: textHash });
  assert.notEqual(result.original?.bytes, textPdf);
  assert.deepEqual(result.extractor, identity);
  assert.deepEqual(result.extraction, {
    status: "text", text: "Café field notes.\n\nSecond page.",
    pages: [
      { page: 1, startByte: 0, endByte: 18, rasterDetected: false },
      { page: 2, startByte: 20, endByte: 32, rasterDetected: false },
    ],
  });
});

test("preserves bounded input and fails closed without an isolated extractor", async () => {
  const result = await extractPdfEvidence(textPdf);
  assert.deepEqual(result.original, { bytes: textPdf, sha256: textHash });
  assert.equal(result.extractor, null);
  assert.deepEqual(result.extraction, { status: "unsupported", reason: "isolated-extractor-unavailable" });
});

test("rejects unsupported, truncated, or oversized input before running an extractor", async () => {
  const stopped: PdfExtractor = { identity, run: () => assert.fail("Invalid input reached the extractor") };
  const truncated = textPdf.subarray(0, -4);
  const result = await extractPdfEvidence(truncated, stopped);
  assert.deepEqual(result.original?.bytes, truncated);
  assert.deepEqual(result.extraction, { status: "truncated", reason: "missing-final-eof" });
  assert.deepEqual((await extractPdfEvidence(Buffer.from("%PDF-3.0\n%%EOF"), stopped)).extraction,
    { status: "unsupported", reason: "header" });
  const oversized = await extractPdfEvidence(new Uint8Array(limits.inputBytes + 1), stopped);
  assert.equal(oversized.original, null);
  assert.deepEqual(oversized.extraction, { status: "over-budget", reason: "input-bytes" });
});

test("requires a raster signal on every page for an image-only outcome", async () => {
  const raster = { text: "", rasterDetected: true };
  for (const [pages, expected] of [
    [[raster], "image-only"],
    [[raster, { text: "", rasterDetected: false }], "no-text"],
    [[], "no-text"],
  ] as const) {
    const result = await extractPdfEvidence(textPdf, extractor({ status: "pages", pages }));
    assert.equal(result.extraction.status, expected);
  }
});

test("keeps timeout and failure distinct and rejects over-budget extractor output", async () => {
  const timeout = await extractPdfEvidence(textPdf, extractor({ status: "timeout", reason: "wall-clock" }));
  assert.deepEqual(timeout.extraction, { status: "timeout", reason: "wall-clock" });
  assert.equal(timeout.original?.sha256, textHash);
  const failure = await extractPdfEvidence(textPdf, { identity, run: () => { throw new Error("private diagnostics"); } });
  assert.deepEqual(failure.extraction, { status: "failed", reason: "extractor" });
  const malformed = await extractPdfEvidence(textPdf, extractor({
    status: "pages", pages: [{ text: "\uD800", rasterDetected: false }],
  }));
  assert.deepEqual(malformed.extraction, { status: "failed", reason: "invalid-extractor-output" });
  for (const [pages, reason] of [
    [Array.from({ length: limits.pages + 1 }, () => ({ text: "", rasterDetected: false })), "pages"],
    [[{ text: "é".repeat(limits.textBytes / 2 + 1), rasterDetected: false }], "text-bytes"],
  ] as const) {
    const result = await extractPdfEvidence(textPdf, extractor({ status: "pages", pages }));
    assert.deepEqual(result.extraction, { status: "over-budget", reason });
  }
});
