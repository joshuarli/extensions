import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectOnefileArchive } from "../../onefile-core/src/explode.ts";
import { buildInlinePolyglot, buildPolyglot } from "../../onefile-core/src/polyglot.ts";
import { ArchiveLimitError, buildStoredZip, readStoredArchive } from "../../onefile-core/src/zip.ts";
import { EVIDENCE_DERIVATIVE_LIMITS as limits } from "../src/evidence-derivative.ts";
import { extractOnefileEvidence, MAX_DEFUDDLE_ARCHIVE_BYTES, type ExecuteDefuddle } from "../src/onefile-evidence.ts";
import { ingestOnefileArchive } from "../src/onefile-ingestion.ts";

const capture = {
  pageHtml: "<article><p>Field notes.</p></article>",
  loaderSource: "",
  sourceUrl: "https://example.test/article",
  capturedAtMs: 1_700_000_000_000,
  resources: [{ name: "resources/0.gif", mime: "image/gif", data: Uint8Array.of(1, 2, 3) }],
  unresolved: [{ url: "https://example.test/missing.png", reason: "Not captured" }],
};

test("keeps the archive independent of the executor and defers unverified sidecars", async () => {
  const { fileBytes } = buildPolyglot(capture);
  const original = Uint8Array.from(fileBytes);
  const result = await extractOnefileEvidence(fileBytes, {
    requestedUrl: "https://example.test/request",
    async execute(copy) {
      assert.deepEqual(copy, original);
      copy.fill(0);
      return {
        title: "Field notes",
        text: "Readable text.",
        media: [
          { path: "images/image-1.gif", alt: "Unsupported", bytes: Uint8Array.of(1, 2, 3) },
          { path: "images/image-2.png", alt: "Altered", bytes: Uint8Array.of(1, 2, 4) },
          { path: "images/image-3.png", alt: "Missing", bytes: null },
        ],
      };
    },
    decodePng: () => assert.fail("No sidecar is an eligible PNG"),
  });
  assert(result.ok);
  const { archive, derivative } = result.value;
  assert.deepEqual(fileBytes, original);
  assert.deepEqual(archive.archiveBytes, original);
  assert.deepEqual(archive.deferredResources, capture.unresolved);
  assert.deepEqual(derivative.provenance, {
    requestedUrl: "https://example.test/request", finalUrl: capture.sourceUrl, capturedAtMs: capture.capturedAtMs,
  });
  assert.deepEqual(derivative.media, []);
  assert.deepEqual(derivative.deferredMedia, [
    { entryName: "resources/0.gif", reason: "unsupported raster format" },
    { entryName: "images/image-2.png", reason: "Defuddle sidecar absent from archive" },
    { entryName: "images/image-3.png", reason: "Defuddle sidecar missing" },
  ]);
  assert.equal(derivative.unresolvedAtCapture, 1);
});

test("blocks missing, malformed, oversized and inline inputs before running Defuddle", async () => {
  const execute: ExecuteDefuddle = () => assert.fail("Invalid input reached the executor");
  const cases = [
    [undefined, "missing-artifact"],
    [Uint8Array.of(0), "malformed-artifact"],
    [new Uint8Array(MAX_DEFUDDLE_ARCHIVE_BYTES + 1), "archive-limit"],
    [buildInlinePolyglot(capture).fileBytes, "unsupported-archive-format"],
  ] as const;
  for (const [bytes, kind] of cases) {
    const result = await extractOnefileEvidence(bytes, { execute });
    assert(!result.ok);
    assert.equal(result.kind, kind);
  }
});

test("rejects credential-shaped requested and saved provenance before extraction", async () => {
  const original = buildPolyglot(capture).fileBytes;
  const execute: ExecuteDefuddle = () => assert.fail("Invalid provenance reached the executor");
  for (const url of ["https://user:fixture-marker@example.test/article", capture.sourceUrl + "?%61pi_key=fixture-marker"]) {
    const saved = buildPolyglot({ ...capture, sourceUrl: url }).fileBytes;
    for (const result of [
      await extractOnefileEvidence(original, { requestedUrl: url, execute }),
      await extractOnefileEvidence(saved, { execute }),
    ]) {
      assert.deepEqual(result, { ok: false, kind: "invalid-provenance", message: "Onefile URL provenance is invalid" });
    }
  }

  const requestedUrl = "https://example.test/request?view=full";
  const finalUrl = capture.sourceUrl + "?edition=2";
  const saved = buildPolyglot({ ...capture, sourceUrl: finalUrl + "#section" }).fileBytes;
  const result = await extractOnefileEvidence(saved, {
    requestedUrl: requestedUrl + "#section",
    execute: async () => ({ title: "Field notes", text: "Readable text.", media: [] }),
  });
  assert(result.ok);
  assert.deepEqual(result.value.derivative.provenance, { requestedUrl, finalUrl, capturedAtMs: capture.capturedAtMs });
  assert.deepEqual(result.value.archive.archiveBytes, saved);
});

test("checks entry and media counts before copying entries or calling Defuddle", async (context) => {
  const entries = buildPolyglot({ ...capture, resources: Array.from({ length: 1024 }, (_, index) => ({
    name: "resources/" + index + ".css", mime: "text/css", data: Buffer.from("p {}"),
  })) }).fileBytes;
  const media = buildPolyglot({ ...capture, resources: Array.from({ length: limits.archiveMedia + 1 }, (_, index) => ({
    name: "resources/" + index + ".gif", mime: "image/gif", data: Uint8Array.of(1, 2, 3),
  })) }).fileBytes;
  const valid = buildPolyglot({ ...capture, resources: [
    ...capture.resources,
    { name: "resources/1.css", mime: "text/css", data: Buffer.from("p {}") },
  ] }).fileBytes;
  const copies = context.mock.method(Uint8Array.prototype, "slice");
  const execute: ExecuteDefuddle = () => assert.fail("Over-budget archive reached Defuddle");
  for (const [archive, message] of [[entries, /entry count/u], [media, /media count/u]] as const) {
    const result = await extractOnefileEvidence(archive, { execute });
    assert(!result.ok);
    assert.equal(result.kind, "archive-limit");
    assert.match(result.message, message);
    assert.equal(copies.mock.callCount(), 0);
  }
  const accepted = ingestOnefileArchive(valid);
  assert(accepted.ok);
  assert.equal(copies.mock.callCount(), 1);
  assert.deepEqual(accepted.value.archiveBytes, valid);
  assert.deepEqual(accepted.value.localizedMedia, capture.resources);
  const oversized = ingestOnefileArchive(new Uint8Array(MAX_DEFUDDLE_ARCHIVE_BYTES + 1));
  assert(!oversized.ok);
  assert.equal(oversized.kind, "archive-limit");
  assert.equal(copies.mock.callCount(), 1);
});

test("independent declared-byte and metadata budgets run before resource copies", (context) => {
  const bytes = buildPolyglot(capture).fileBytes;
  const members = readStoredArchive(bytes).entries;
  const total = members.reduce((sum, member) => sum + member.uncompressedSize, 0);
  const policy = { maxEntries: 8, maxStoredBytes: total, maxMetadataBytes: total };
  assert(members.every((member) => member.uncompressedSize < total));
  const copies = context.mock.method(Uint8Array.prototype, "slice");
  assert.throws(() => inspectOnefileArchive(bytes, { ...policy, maxStoredBytes: total - 1 }), {
    constructor: ArchiveLimitError, message: /declared bytes/u,
  });
  assert.throws(() => inspectOnefileArchive(bytes, { ...policy, maxMetadataBytes: 1 }), {
    constructor: ArchiveLimitError, message: /metadata exceeds/u,
  });
  const inspected = inspectOnefileArchive(bytes, policy);
  assert.equal(copies.mock.callCount(), 0);
  assert.deepEqual(inspected.files[0]?.read(), capture.resources[0]?.data);
  assert.equal(copies.mock.callCount(), 1);
});

function metadataFixture(fields: { unresolved?: unknown }): Uint8Array {
  const prefix = Buffer.from(capture.pageHtml + "<!--");
  const metadata = Buffer.from(JSON.stringify({
    prefixLength: prefix.length, sourceUrl: capture.sourceUrl, capturedAtMs: capture.capturedAtMs,
    entries: capture.resources.map(({ name, mime }) => ({ name, mime })), ...fields,
  }));
  const zip = buildStoredZip({
    archiveStartOffset: prefix.length,
    files: [
      { name: "metadata.json", data: metadata, modifiedMs: capture.capturedAtMs },
      ...capture.resources.map(({ name, data }) => ({ name, data, modifiedMs: capture.capturedAtMs })),
    ],
  });
  return Uint8Array.from(Buffer.concat([prefix, zip, Buffer.from("-->")]));
}

test("keeps unknown, empty, and invalid unresolved metadata distinct", async (context) => {
  const missing = metadataFixture({});
  const empty = metadataFixture({ unresolved: [] });
  const nonList = metadataFixture({ unresolved: "not recorded" });
  const invalidRecord = metadataFixture({ unresolved: [...capture.unresolved, { url: 42, reason: "Pending" }] });
  const copies = context.mock.method(Uint8Array.prototype, "slice");
  for (const [bytes, message] of [[nonList, /metadata is invalid/u], [invalidRecord, /invalid record/u]] as const) {
    const result = await extractOnefileEvidence(bytes, { execute: () => assert.fail("Invalid metadata reached Defuddle") });
    assert(!result.ok);
    assert.equal(result.kind, "malformed-artifact");
    assert.match(result.message, message);
    assert.equal(copies.mock.callCount(), 0);
  }

  const execute: ExecuteDefuddle = async () => ({ title: "", text: "Field notes.", media: [] });
  const unknown = await extractOnefileEvidence(missing, { execute });
  assert(unknown.ok);
  assert.deepEqual(unknown.value.archive.archiveBytes, missing);
  assert.equal(unknown.value.archive.deferredResources, null);
  assert.equal(unknown.value.derivative.unresolvedAtCapture, null);
  assert.match(unknown.value.derivative.markdown, /Unresolved resources were not recorded/u);
  const known = await extractOnefileEvidence(empty, { execute });
  assert(known.ok);
  assert.deepEqual(known.value.archive.archiveBytes, empty);
  assert.deepEqual(known.value.archive.deferredResources, []);
  assert.equal(known.value.derivative.unresolvedAtCapture, 0);
  assert.doesNotMatch(known.value.derivative.markdown, /were not recorded/u);
});

test("rejects unsafe or excessive sidecar selections", async () => {
  const { fileBytes } = buildPolyglot(capture);
  const media = { path: "images/image-1.png", alt: "", bytes: null };
  for (const path of ["https://example.test/image.png", "images/../image-1.png", "/images/image-1.png", "file:///tmp/a"]) {
    await assert.rejects(extractOnefileEvidence(fileBytes, {
      execute: async () => ({ title: "", text: null, media: [{ ...media, path }] }),
    }), /invalid local sidecar path/u);
  }
  await assert.rejects(extractOnefileEvidence(fileBytes, {
    execute: async () => ({ title: "", text: null, media: Array.from({ length: limits.selectedMedia + 1 }, () => media) }),
  }), /media count exceeds/u);
});
