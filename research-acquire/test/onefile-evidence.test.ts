import assert from "node:assert/strict";
import { test } from "node:test";
import { buildInlinePolyglot, buildPolyglot } from "../../onefile-core/src/polyglot.ts";
import { EVIDENCE_DERIVATIVE_LIMITS as limits } from "../src/evidence-derivative.ts";
import { extractOnefileEvidence, MAX_DEFUDDLE_ARCHIVE_BYTES, type ExecuteDefuddle } from "../src/onefile-evidence.ts";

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
