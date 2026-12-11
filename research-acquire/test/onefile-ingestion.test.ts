import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { buildInlinePolyglot, buildPolyglot, type PolyglotRequest } from "../../onefile-core/src/polyglot.ts";
import { ingestOnefileArchive } from "../src/onefile-ingestion.ts";

const article = await readFile(new URL("./fixtures/article.html", import.meta.url), "utf8");
const image = Uint8Array.from(Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOwbvoGAAKvAbS3T615AAAAAElFTkSuQmCC",
  "base64",
));
const requestedUrl = "https://news.example.test/garden";
const finalUrl = "https://news.example.test/articles/spring-garden";
const capturedAtMs = 1_700_000_000_123;
const deferred = Array.from({ length: 26 }, (_, index) => ({
  url: `https://media.example.test/garden/${index}.png`,
  reason: "HTTP 404",
}));
const request: PolyglotRequest = {
  pageHtml: article,
  loaderSource: "throw new Error('archive scripts must never execute during ingestion');",
  resources: [
    { name: "resources/0.png", mime: "image/png", data: image },
    { name: "resources/1.css", mime: "text/css", data: new TextEncoder().encode("article { color: green }") },
    { name: "garden.js", mime: "text/javascript", data: new TextEncoder().encode("document.title = 'Changed';") },
  ],
  sourceUrl: finalUrl,
  capturedAtMs,
  unresolved: deferred,
};

for (const [layout, build] of [["appended", buildPolyglot], ["inline", buildInlinePolyglot]] as const) {
  test(`ingests an ordinary ${layout} archive and preserves its bytes and provenance`, () => {
    const expected = build(request).fileBytes;
    const input = Buffer.from(expected);
    const result = ingestOnefileArchive(input, requestedUrl);
    assert(result.ok, result.ok ? undefined : result.message);
    input.fill(0);
    assert.deepEqual(result.value.archiveBytes, expected);
    assert.deepEqual(result.value.provenance, { requestedUrl, finalUrl, capturedAtMs });
    assert.equal(new Date(result.value.provenance.capturedAtMs).toISOString(), "2023-11-14T22:13:20.123Z");
    assert.deepEqual(result.value.localizedMedia, [{ name: "resources/0.png", mime: "image/png", data: image }]);
    assert.deepEqual(result.value.deferredResources, deferred);
  });
}

test("leaves the requested URL unknown when no request context was supplied", () => {
  const result = ingestOnefileArchive(buildPolyglot(request).fileBytes);
  assert(result.ok);
  assert.deepEqual(result.value.provenance, { requestedUrl: null, finalUrl, capturedAtMs });
});

test("distinguishes an absent artifact from present bytes that are not a Onefile archive", () => {
  const missing = ingestOnefileArchive(undefined);
  assert(!missing.ok);
  assert.equal(missing.kind, "missing-artifact");

  for (const bytes of [new Uint8Array(), new TextEncoder().encode(article)]) {
    const malformed = ingestOnefileArchive(bytes);
    assert(!malformed.ok);
    assert.equal(malformed.kind, "malformed-artifact");
  }
});

test("reports corruption caught by the Onefile reader instead of returning partial media", () => {
  const bytes = Buffer.from(buildPolyglot(request).fileBytes);
  const offset = bytes.indexOf(image);
  assert(offset >= 0);
  bytes[offset] = 0;
  const result = ingestOnefileArchive(bytes);
  assert(!result.ok);
  assert.equal(result.kind, "malformed-artifact");
  assert.match(result.message, /failed integrity check/u);
});

test("rejects unusable provenance and ambiguous media entry names", () => {
  const media = request.resources[0];
  assert(media);
  for (const { override, reason } of [
    { override: { capturedAtMs: 8_640_000_000_000_001 }, reason: /timestamp is invalid/u },
    { override: { sourceUrl: "a relative page" }, reason: /source URL must be absolute/u },
    { override: { resources: [media, media] }, reason: /duplicate entry names/u },
    { override: { resources: [{ ...media, name: "resources/../outside.png" }] }, reason: /invalid localized media name/u },
  ]) {
    const result = ingestOnefileArchive(buildInlinePolyglot({ ...request, ...override }).fileBytes);
    assert(!result.ok);
    assert.equal(result.kind, "malformed-artifact");
    assert.match(result.message, reason);
  }
  const result = ingestOnefileArchive(buildPolyglot(request).fileBytes, "/relative");
  assert(!result.ok);
  assert.equal(result.kind, "invalid-requested-url");
});
