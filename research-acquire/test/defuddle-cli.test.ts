import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { buildPolyglot } from "../../onefile-core/src/polyglot.ts";
import { EVIDENCE_DERIVATIVE_LIMITS as limits, type DecodeEvidencePng } from "../src/evidence-derivative.ts";
import {
  extractOnefileEvidence, MAX_DEFUDDLE_ARCHIVE_BYTES, type ExecuteDefuddle,
} from "../src/onefile-evidence.ts";

import { OnefileToolPinError, readBounded, withPinnedCliExecutor } from "../src/defuddle-cli.ts";

const binary = process.env["R3_DEFUDDLE"];
const binarySha256 = process.env["R3_DEFUDDLE_SHA256"];
const fixture = process.env["R3_ONEFILE_FIXTURE"];
const pandoc = process.env["R3_PANDOC"];
const pandocSha256 = process.env["R3_PANDOC_SHA256"];
const sharpModule = process.env["R3_SHARP"];
const enabled = [binary, binarySha256, fixture, pandoc, pandocSha256, sharpModule].some((value) => value !== undefined);
const fixtureSha256 = "720fbe11974ff2036a8de9f4f1c9d0adfd257a828b1093d45dbf699ea053bdd4";
interface SharpImage {
  metadata(): Promise<{ format: string; width: number; height: number }>;
  toColourspace(space: "srgb"): SharpImage;
  ensureAlpha(): SharpImage;
  raw(): SharpImage;
  toBuffer(options: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number } }>;
}

test("runs the pinned Defuddle on Onefile bytes and renders only validated local raster pixels", {
  skip: !enabled && "Set the R3 executable paths, approved SHA-256 pins, fixture path, and Sharp module",
}, async () => {
  assert(binary && binarySha256 && fixture && pandoc && pandocSha256 && sharpModule &&
    [binary, fixture, pandoc, sharpModule].every(isAbsolute));
  const upstream = readBounded(fixture, MAX_DEFUDDLE_ARCHIVE_BYTES);
  assert.equal(createHash("sha256").update(upstream).digest("hex"), fixtureSha256);
  const pins = { defuddle: { path: binary, sha256: binarySha256 }, pandoc: { path: pandoc, sha256: pandocSha256 } };
  const refuse = () => assert.fail("The executor should not start when any pin fails");
  await assert.rejects(withPinnedCliExecutor({
    ...pins, pandoc: { ...pins.pandoc, sha256: "0".repeat(64) },
  }, refuse), { message: /Pandoc.*approved/u });
  await assert.rejects(withPinnedCliExecutor({
    defuddle: { ...pins.defuddle, path: pandoc }, pandoc: { ...pins.pandoc, path: binary },
  }, refuse), /Defuddle.*approved/u);
  const root = await mkdtemp(join(tmpdir(), "r3-tool-swap-"));
  try {
    const original = join(root, "original");
    const moved = join(root, "moved");
    await mkdir(original);
    const path = join(original, "defuddle");
    await copyFile(binary, path);
    await withPinnedCliExecutor({ ...pins, defuddle: { path, sha256: binarySha256 } }, async (execute, version) => {
      assert.equal(version, createHash("sha256").update(binarySha256).update(pandocSha256).digest("hex"));
      await rename(original, moved);
      await mkdir(original);
      await copyFile("/usr/bin/true", path);
      await exerciseFixture(upstream, execute, sharpModule);
      await chmod(join(moved, "defuddle"), 0o500);
      await assert.rejects(execute(upstream), OnefileToolPinError);
    });
    assert.deepEqual(readBounded(fixture, MAX_DEFUDDLE_ARCHIVE_BYTES), upstream);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function exerciseFixture(upstream: Buffer, execute: ExecuteDefuddle, sharpModule: string): Promise<void> {
  const extractions: Awaited<ReturnType<ExecuteDefuddle>>[] = [];
  const sharp = createRequire(import.meta.url)(sharpModule) as
    (input: Uint8Array, options: { limitInputPixels: number; failOn: "warning" }) => SharpImage;
  const decodePng: DecodeEvidencePng = async (bytes, { maxDimension, maxPixels }) => {
    const image = sharp(bytes, { limitInputPixels: maxPixels, failOn: "warning" });
    const { format, width, height } = await image.metadata();
    if (format !== "png" || Math.max(width, height) > maxDimension) return null;
    const { data, info } = await image.toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, rgba: data };
  };
  const requestedUrl = "https://archive.example.test/request";
  const options = {
    requestedUrl, decodePng,
    execute: async (bytes: Uint8Array) => {
      const extraction = await execute(bytes);
      extractions.push(extraction);
      return extraction;
    },
  };

  const owner = await extractOnefileEvidence(upstream, options);
  assert(owner.ok);
  const [extraction] = extractions;
  assert(extraction);
  assert.equal(extraction.title, "Offline archive field notes");
  assert.match(extraction.text ?? "", /the relative resource references written by Onefile/u);
  assert.doesNotMatch(extraction.text ?? "", /<article>|<img|https:\/\//u);
  assert.deepEqual(extraction.media.map(({ path }) => path), ["images/image-1.png", "images/image-1.png"]);
  for (const { bytes } of extraction.media) {
    assert(bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"),
      "a4bcd7b80c65e14e3809783fc4c587ce66a995dcc142e25bf61c9337ef6f3443");
    for (const entry of owner.value.archive.localizedMedia) {
      const archived: unknown = entry.data;
      assert(archived instanceof Uint8Array);
      assert.equal(Buffer.compare(bytes, archived), 0);
    }
  }
  assert.deepEqual(owner.value.derivative.provenance, {
    requestedUrl, finalUrl: "https://archive.example.test/guides/article", capturedAtMs: 1_776_009_600_000,
  });
  assert.deepEqual(owner.value.archive.deferredResources, [{
    url: "https://archive.example.test/images/missing.png", reason: "Fixture resource missing",
  }]);
  assert.equal(owner.value.derivative.unresolvedAtCapture, 1);
  assert.deepEqual(owner.value.derivative.media, []);
  assert.equal(owner.value.derivative.deferredMedia.length, 2);
  assert(owner.value.derivative.deferredMedia.every(({ reason }) => reason === "invalid PNG raster or dimensions"));
  assert.equal(Buffer.compare(owner.value.archive.archiveBytes, upstream), 0);

  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOwbvoGAAKvAbS3T615AAAAAElFTkSuQmCC", "base64");
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  const { fileBytes } = buildPolyglot({
    pageHtml: '<!doctype html><html><head><title>Field notes</title></head><body><article>' +
      '<p>The garden record has a blue marker and a historical icon. Both entries were included in the capture.</p>' +
      '<p><img src="resources/0.png" alt="Blue marker"></p>' +
      '<p>The second entry tests the explicit deferred path for this raster format.</p>' +
      '<p><img src="resources/1.gif" alt="Historical icon"></p>' +
      '<p><img src="https://media.example.test/missing.png"></p>' +
      '<script>ARCHIVED_ACTIVE_MARKER</script></article></body></html>',
    loaderSource: "throw new Error('ARCHIVED_LOADER_MARKER');",
    sourceUrl: "https://archive.example.test/article",
    capturedAtMs: 1_700_000_000_123,
    resources: [
      { name: "resources/0.png", mime: "image/png", data: png },
      { name: "resources/1.gif", mime: "image/gif", data: gif },
    ],
    unresolved: [{ url: "https://media.example.test/missing.png", reason: "Not captured" }],
  });
  const original = Uint8Array.from(fileBytes);
  const outcome = await extractOnefileEvidence(fileBytes, options);
  assert(outcome.ok);
  const { archive, derivative } = outcome.value;
  assert.deepEqual(fileBytes, original);
  assert.deepEqual(archive.archiveBytes, original);
  assert.deepEqual(derivative.provenance, {
    requestedUrl, finalUrl: "https://archive.example.test/article", capturedAtMs: 1_700_000_000_123,
  });
  assert.equal(derivative.unresolvedAtCapture, 1);
  assert.deepEqual(derivative.deferredMedia, [{ entryName: "resources/1.gif", reason: "unsupported raster format" }]);
  assert.equal(derivative.media.length, 1);
  const asset = derivative.media[0];
  assert(asset);
  assert.match(asset.path, /^media\/[a-f0-9]{64}\.png$/u);
  assert.deepEqual(await decodePng(asset.bytes, limits), await decodePng(png, limits));
  assert.notDeepEqual(Buffer.from(asset.bytes), png);
  assert(derivative.markdown.includes("![Blue marker](" + asset.path + ")"));
  assert.match(derivative.markdown, /The garden record has a blue marker/u);
  assert.doesNotMatch(derivative.markdown, /ARCHIVED_|<img|https:\/\/|images\/image-/u);
}
