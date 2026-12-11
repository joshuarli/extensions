import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { extractPdfEvidence, PDF_EVIDENCE_LIMITS as limits, PDF_EXTRACTOR } from "../src/pdf-evidence.ts";

const textFixture = readFileSync(new URL("./fixtures/pdf-text.pdf", import.meta.url));
const imageFixture = readFileSync(new URL("./fixtures/pdf-image-only.pdf", import.meta.url));
const textHash = "68fc7de3e781103eca630ef98a592d2fe2bfc476b53dde622b887c4c2319a997";
const imageHash = "11eb7b00cd29741e46ebfc13227d65b4a1b6c0e2050e3a02da5d0fb29dfd4eb8";

// Synthetic ordinary PDF for page count, output size, and blank-page controls.
function makePdf(pageCount: number, text = ""): Buffer {
  const stream = text ? "BT /F1 12 Tf 20 30 Td (" + text + ") Tj ET\n" : "";
  const children = Array.from({ length: pageCount }, (_, i) => (i + 5) + " 0 R").join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count " + pageCount + " /Kids [" + children + "] >>",
    "<< /Length " + Buffer.byteLength(stream) + " >>\nstream\n" + stream + "endstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...Array.from({ length: pageCount }, () =>
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 3 0 R /Resources << /Font << /F1 4 0 R >> >> >>"),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f \n"];
  for (const [i, object] of objects.entries()) {
    offsets.push(String(Buffer.byteLength(pdf)).padStart(10, "0") + " 00000 n \n");
    pdf += (i + 1) + " 0 obj\n" + object + "\nendobj\n";
  }
  return Buffer.from(pdf + "xref\n0 " + offsets.length + "\n" + offsets.join("") +
    "trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + Buffer.byteLength(pdf) + "\n%%EOF\n");
}

test("preserves the synthetic PDF and emits page locators in UTF-8 bytes", async () => {
  const copy = Uint8Array.from(textFixture);
  const result = await extractPdfEvidence(copy);
  copy.fill(0);
  assert(textFixture.includes("/S /JavaScript") && textFixture.includes("SYNTHETIC\\137OPEN\\137ACTION"));
  assert.deepEqual(result.original, { bytes: textFixture, sha256: textHash });
  assert.deepEqual(result.extractor, PDF_EXTRACTOR);
  assert.deepEqual(result.extraction, {
    status: "text",
    text: "Café field notes.\n\nSecond page.",
    pages: [
      { page: 1, startByte: 0, endByte: 18, rasterDetected: false },
      { page: 2, startByte: 20, endByte: 32, rasterDetected: false },
    ],
  });
  assert.equal(readFileSync(new URL("./fixtures/pdf-text.pdf", import.meta.url)).compare(textFixture), 0);
});

test("reports raster-only evidence and keeps blank page detection separate", async () => {
  const image = await extractPdfEvidence(imageFixture);
  assert.deepEqual(image.original, { bytes: imageFixture, sha256: imageHash });
  assert.deepEqual(image.extraction, {
    status: "image-only", text: "", pages: [{ page: 1, startByte: 0, endByte: 0, rasterDetected: true }],
  });
  const blank = await extractPdfEvidence(makePdf(1));
  assert.deepEqual(blank.extraction, {
    status: "no-text", text: "", pages: [{ page: 1, startByte: 0, endByte: 0, rasterDetected: false }],
  });
});

test("preserves bounded originals when input is truncated, unsupported, or fails to parse", async () => {
  const cases = [
    [textFixture.subarray(0, -4), { status: "truncated", reason: "missing-final-eof" }],
    [Buffer.from("%PDF-3.0\n%%EOF\n"), { status: "unsupported", reason: "header" }],
    [Buffer.from("%PDF-1.4\n%%EOF\n"), { status: "failed", reason: "parse" }],
  ] as const;
  for (const [input, expected] of cases) {
    const result = await extractPdfEvidence(input);
    assert.deepEqual(result.extraction, expected);
    assert.deepEqual(result.original?.bytes, input);
  }
});

test("reports input, page, and text budgets without returning partial extraction", async () => {
  const input = await extractPdfEvidence(new Uint8Array(limits.inputBytes + 1));
  assert.equal(input.original, null);
  assert.deepEqual(input.extraction, { status: "over-budget", reason: "input-bytes" });
  for (const [fixture, reason] of [
    [makePdf(limits.pages + 1), "pages"],
    [makePdf(2, "text ".repeat(Math.floor(limits.textBytes / 8))), "text-bytes"],
  ] as const) {
    const result = await extractPdfEvidence(fixture);
    assert.deepEqual(result.original?.bytes, fixture);
    assert.deepEqual(result.extraction, { status: "over-budget", reason });
  }
});
