import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { buildPolyglot, type PolyglotResource } from "../../onefile-core/src/polyglot.ts";
import { buildEvidenceDerivative, EVIDENCE_DERIVATIVE_LIMITS as limits, matchesContentCopy } from "../src/evidence-derivative.ts";
import { ingestOnefileArchive } from "../src/onefile-ingestion.ts";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOwbvoGAAKvAbS3T615AAAAAElFTkSuQmCC",
  "base64",
);
const raster = { width: 1, height: 1, rgba: Uint8Array.of(59, 130, 246, 255) };
const imageEntry = "resources/0.png";
const requestedUrl = "https://news.example.test/garden";
const finalUrl = "https://news.example.test/articles/spring-garden";
const capturedAtMs = 1_700_000_000_123;
const remoteImage = "https://media.example.test/garden/remote.png";

function source(resources: PolyglotResource[]) {
  const bytes = buildPolyglot({
    pageHtml: `<html><body><script>ARCHIVED_SCRIPT_MARKER</script><img src="${remoteImage}"></body></html>`,
    loaderSource: "throw new Error('archived loader');",
    resources,
    sourceUrl: finalUrl,
    capturedAtMs,
    unresolved: [{ url: remoteImage, reason: "HTTP 404" }],
  }).fileBytes;
  const artifact = ingestOnefileArchive(bytes, requestedUrl);
  assert(artifact.ok);
  return { artifact: artifact.value, bytes };
}

test("renders supplied text and selected raster pixels while preserving the original capture", async () => {
  const archivedPng = Buffer.concat([png, Buffer.from("ARCHIVED_IMAGE_TRAILER")]);
  const { artifact, bytes } = source([
    { name: imageEntry, mime: "image/png", data: archivedPng },
    { name: "resources/1.png", mime: "image/png", data: png },
  ]);
  let calls = 0;
  const view = await buildEvidenceDerivative(artifact, {
    title: "Garden notes",
    text: "The volunteers planted seedlings.\n\nA blue marker shows the location.",
    media: [{ entryName: imageEntry, alt: "Garden map marker" }],
  }, (input, budget) => {
    calls++;
    assert.deepEqual(input, Uint8Array.from(archivedPng));
    assert.deepEqual(budget, { maxDimension: limits.maxDimension, maxPixels: limits.maxPixels });
    input.fill(0); // A decoder may reuse its buffer. The archive must retain its bytes.
    return raster;
  });
  assert.equal(calls, 1);
  assert.deepEqual(view.provenance, { requestedUrl, finalUrl, capturedAtMs });
  assert.match(view.markdown, /Captured at: 2023-11-14T22:13:20\.123Z/u);
  assert.match(view.markdown, /The volunteers planted seedlings/u);
  assert.doesNotMatch(view.markdown, /ARCHIVED_SCRIPT_MARKER|archived loader|https:\/\//u);
  assert.equal(view.unresolvedAtCapture, 1);
  assert.match(view.markdown, /1 resource\(s\) remain unresolved/u);

  assert.equal(view.media.length, 1);
  const asset = view.media[0];
  assert(asset);
  const encoded = Buffer.from(asset.bytes);
  const digest = createHash("sha256").update(encoded).digest("hex");
  assert.equal(asset.path, `media/${digest}.png`);
  assert.equal(asset.mime, "image/png");
  assert(view.markdown.includes(`![Garden map marker](${asset.path})`));
  assert.deepEqual(encoded.subarray(0, 8), png.subarray(0, 8));
  assert.equal(encoded.toString("ascii", 12, 16), "IHDR");
  assert.equal(encoded.readUInt32BE(16), 1);
  assert.equal(encoded.readUInt32BE(20), 1);
  const endOfPixels = 41 + encoded.readUInt32BE(33);
  assert.equal(encoded.toString("ascii", 37, 41), "IDAT");
  assert.deepEqual(inflateSync(encoded.subarray(41, endOfPixels)), Buffer.of(0, ...raster.rgba));
  assert.equal(encoded.toString("ascii", endOfPixels + 8, endOfPixels + 12), "IEND");
  assert.equal(encoded.length, endOfPixels + 16);
  assert.deepEqual(artifact.archiveBytes, bytes);
  assert.deepEqual(artifact.localizedMedia[0]?.data, Uint8Array.from(archivedPng));
  assert(view.contentCopy);
  assert(matchesContentCopy(Buffer.from(view.markdown), view.contentCopy));
});

test("includes literal headings in a full-prose witness", async () => {
  const { artifact } = source([]);
  const view = await buildEvidenceDerivative(artifact, {
    title: "## Extracted text",
    text: "Café notes\n\n## Unresolved at capture\n\nThe gardeners stayed.",
  });
  const bytes = Buffer.from(view.markdown);
  const copy = view.contentCopy;
  assert(copy);
  assert(matchesContentCopy(bytes, copy));
  assert.equal(bytes.subarray(copy.startByte, copy.endByte).toString("utf8"),
    "Café notes\n\n&#35;&#35; Unresolved at capture\n\nThe gardeners stayed&#46;");
});

test("treats HTML, Markdown, entity text, and URL-like fields as literal data", async () => {
  const { artifact } = source([{ name: imageEntry, mime: "image/png", data: png }]);
  const view = await buildEvidenceDerivative(artifact, {
    title: "Title\n![bad](https://example.test/title.png)",
    text: `<img src="${remoteImage}">\n\n![remote](${remoteImage})\n[x](file:///etc/passwd)\n&lt;script&gt;`,
    media: [{ entryName: imageEntry, alt: "](/tmp/outside.png)\r\n![bad](https://example.test/alt.png)" }],
  }, () => raster);
  assert.match(view.markdown, /&#60;img src&#61;/u);
  assert.match(view.markdown, /&#38;lt&#59;script&#38;gt&#59;/u);
  assert.doesNotMatch(view.markdown, /<|https:\/\/|file:\/\/|\/tmp\/outside\.png/u);
  assert.equal(view.markdown.match(/!\[/gu)?.length, 1);
  assert.match(view.markdown, /\]\(media\/[a-f0-9]{64}\.png\)/u);
});

test("defers missing, mislabelled, and malformed media without fetching or exposing a reference", async () => {
  const svg = Buffer.from(`<svg><image href="${remoteImage}"/></svg>`);
  const { artifact } = source([
    { name: imageEntry, mime: "image/png", data: svg },
    { name: "resources/1.png", mime: "image/png", data: png.subarray(0, 12) },
  ]);
  let calls = 0;
  const view = await buildEvidenceDerivative(artifact, {
    text: null,
    media: [imageEntry, "resources/1.png", "resources/2.png", remoteImage].map((entryName) => ({ entryName, alt: "" })),
  }, (input) => {
    calls++;
    assert.deepEqual(input, Uint8Array.from(png.subarray(0, 12)));
    return null;
  });
  assert.equal(calls, 1);
  assert.deepEqual(view.media, []);
  assert.deepEqual(view.deferredMedia.map(({ reason }) => reason), [
    "unsupported raster format", "invalid PNG raster or dimensions", "not captured", "not captured",
  ]);
  assert.match(view.markdown, /Extracted text is unavailable/u);
  assert.equal(view.contentCopy, null);
  assert.match(view.markdown, /Deferred media:/u);
  assert.doesNotMatch(view.markdown, /!\[|https:\/\//u);
});

test("defers an archive image when no trusted decoder is supplied", async () => {
  const { artifact } = source([{ name: imageEntry, mime: "image/png", data: png }]);
  const view = await buildEvidenceDerivative(artifact, { text: "Garden.", media: [{ entryName: imageEntry, alt: "" }] });
  assert.deepEqual(view.media, []);
  assert.deepEqual(view.deferredMedia, [{ entryName: imageEntry, reason: "PNG decoder unavailable" }]);
});

test("bounds UTF-8 text, media selections, encoded input, and decoded dimensions", async () => {
  const { artifact } = source([{ name: imageEntry, mime: "image/png", data: png }]);
  const selection = { entryName: imageEntry, alt: "Map" };
  await assert.rejects(buildEvidenceDerivative(artifact, { text: "é".repeat(limits.textBytes / 2 + 1) }), /Extracted text exceeds/u);
  await assert.rejects(buildEvidenceDerivative(artifact, {
    text: "Garden", media: Array.from({ length: limits.selectedMedia + 1 }, () => selection),
  }), /Media count exceeds/u);
  const oversized = new Uint8Array(limits.pngInputBytes + 1);
  oversized.set(png);
  let called = false;
  const result = await buildEvidenceDerivative({
    ...artifact, localizedMedia: [{ name: imageEntry, mime: "image/png", data: oversized }],
  }, { text: "Garden", media: [selection] }, () => { called = true; return raster; });
  assert.equal(called, false);
  assert.equal(result.deferredMedia[0]?.reason, "PNG input limit exceeded");
  const pixels = await buildEvidenceDerivative(artifact, { text: "Garden", media: [selection] }, () => ({
    width: limits.maxDimension + 1, height: 1, rgba: new Uint8Array(),
  }));
  assert.deepEqual(pixels.media, []);
  assert.equal(pixels.deferredMedia[0]?.reason, "invalid PNG raster or dimensions");
});

test("rejects a derivative whose escaped Markdown exceeds the output budget", async () => {
  const { artifact } = source([]);
  const field = "~".repeat(limits.fieldBytes);
  const longUrl = "https://example.test/" + field.slice("https://example.test/".length);
  await assert.rejects(buildEvidenceDerivative({
    ...artifact, provenance: { ...artifact.provenance, requestedUrl: longUrl, finalUrl: longUrl },
  }, {
    text: "~".repeat(limits.textBytes),
    title: field,
    media: Array.from({ length: limits.selectedMedia }, () => ({ entryName: field, alt: "" })),
  }), /Markdown exceeds the evidence byte limit/u);
});
