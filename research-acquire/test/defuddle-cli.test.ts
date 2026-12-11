import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { buildPolyglot } from "../../onefile-core/src/polyglot.ts";
import { EVIDENCE_DERIVATIVE_LIMITS as limits, type DecodeEvidencePng } from "../src/evidence-derivative.ts";
import {
  DEFUDDLE_SIDECAR_PATH, extractOnefileEvidence, MAX_DEFUDDLE_ARCHIVE_BYTES, type ExecuteDefuddle,
} from "../src/onefile-evidence.ts";

const binary = process.env["R3_DEFUDDLE"];
const fixture = process.env["R3_ONEFILE_FIXTURE"];
const pandoc = process.env["R3_PANDOC"];
const sharpModule = process.env["R3_SHARP"];
const enabled = [binary, fixture, pandoc, sharpModule].some((value) => value !== undefined);
const fixtureSha256 = "720fbe11974ff2036a8de9f4f1c9d0adfd257a828b1093d45dbf699ea053bdd4";
const jsonBytes = 2 * 1024 * 1024;

function readBounded(path: string, maxBytes: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stats = fstatSync(fd);
    assert(stats.isFile() && stats.size <= maxBytes, "Expected a bounded regular file");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function* nodes(value: unknown, depth = 0): Generator<{ t: string; c?: unknown }> {
  assert(depth < 128, "Pandoc document nesting exceeds the test executor limit");
  if (Array.isArray(value)) {
    for (const item of value as unknown[]) yield* nodes(item, depth + 1);
  } else if (typeof value === "object" && value !== null && "t" in value && typeof value.t === "string") {
    const c = "c" in value ? value.c : undefined;
    yield { t: value.t, c };
    yield* nodes(c, depth + 1);
  }
}

function cliExecutor(defuddle: string, pandocPath: string): ExecuteDefuddle {
  return async (archiveBytes) => {
    const cwd = mkdtempSync(join(tmpdir(), "r3-defuddle-"));
    try {
      const run = (file: string, args: string[], input?: string) => execFileSync(file, args, {
        cwd, input, env: { LC_ALL: "C.UTF-8" }, timeout: 10_000, killSignal: "SIGKILL",
        maxBuffer: jsonBytes, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
      });
      writeFileSync(join(cwd, "archive.u.zip.html"), archiveBytes, { flag: "wx", mode: 0o600 });
      run(defuddle, ["--json", "--output", "extracted.json", "--images-out", "images", "archive.u.zip.html"]);
      assert.deepEqual(Uint8Array.from(readBounded(join(cwd, "archive.u.zip.html"), MAX_DEFUDDLE_ARCHIVE_BYTES)), archiveBytes);
      const extracted: unknown = JSON.parse(readBounded(join(cwd, "extracted.json"), jsonBytes).toString("utf8"));
      assert(typeof extracted === "object" && extracted !== null && "title" in extracted && "content" in extracted);
      assert(typeof extracted.title === "string" && typeof extracted.content === "string");

      // Pandoc parses only Defuddle's extracted fragment in sandboxed HTML-reader mode.
      const doc: unknown = JSON.parse(run(pandocPath, ["--sandbox", "-f", "html", "-t", "json"], extracted.content));
      assert(typeof doc === "object" && doc !== null && "blocks" in doc && Array.isArray(doc.blocks));
      const media = [];
      const sidecars = new Map<string, Uint8Array | null>();
      for (const node of nodes(doc.blocks)) {
        if (node.t !== "Image") continue;
        assert(Array.isArray(node.c) && Array.isArray(node.c[2]));
        const path: unknown = node.c[2][0];
        if (typeof path !== "string" || path.length > limits.fieldBytes || !DEFUDDLE_SIDECAR_PATH.test(path)) continue;
        assert(media.length < limits.selectedMedia, "Defuddle image reference limit exceeded");
        if (!sidecars.has(path)) {
          try {
            sidecars.set(path, readBounded(join(cwd, path), limits.pngInputBytes));
          } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
            sidecars.set(path, null);
          }
        }
        const alt = Array.from(nodes(node.c[1]), (part) =>
          part.t === "Str" && typeof part.c === "string" ? part.c : part.t === "Space" ? " " : "").join("");
        media.push({ path, alt, bytes: sidecars.get(path) ?? null });
      }
      const plain = run(pandocPath, ["--sandbox", "-f", "html", "-t", "plain", "--wrap=none"], extracted.content);
      return { title: extracted.title, text: plain.trim() || null, media };
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  };
}

interface SharpImage {
  metadata(): Promise<{ format: string; width: number; height: number }>;
  toColourspace(space: "srgb"): SharpImage;
  ensureAlpha(): SharpImage;
  raw(): SharpImage;
  toBuffer(options: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number } }>;
}

test("runs the pinned Defuddle on Onefile bytes and renders only validated local raster pixels", {
  skip: !enabled && "Set R3_DEFUDDLE, R3_ONEFILE_FIXTURE, R3_PANDOC and R3_SHARP to run the real CLI",
}, async () => {
  assert(binary && fixture && pandoc && sharpModule && [binary, fixture, pandoc, sharpModule].every(isAbsolute));
  const upstream = readBounded(fixture, MAX_DEFUDDLE_ARCHIVE_BYTES);
  assert.equal(createHash("sha256").update(upstream).digest("hex"), fixtureSha256);
  const execute = cliExecutor(binary, pandoc);
  let extraction: Awaited<ReturnType<ExecuteDefuddle>> | undefined;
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
    execute: async (bytes: Uint8Array) => extraction = await execute(bytes),
  };

  const owner = await extractOnefileEvidence(upstream, options);
  assert(owner.ok);
  assert(extraction);
  assert.equal(extraction.title, "Offline archive field notes");
  assert.match(extraction.text ?? "", /the relative resource references written by Onefile/u);
  assert.doesNotMatch(extraction.text ?? "", /<article>|<img|https:\/\//u);
  assert.deepEqual(extraction.media.map(({ path }) => path), ["images/image-1.png", "images/image-1.png"]);
  for (const { bytes } of extraction.media) {
    assert(bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"),
      "a4bcd7b80c65e14e3809783fc4c587ce66a995dcc142e25bf61c9337ef6f3443");
    for (const entry of owner.value.archive.localizedMedia) assert.equal(Buffer.compare(bytes, entry.data), 0);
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
  assert.deepEqual(readBounded(fixture, MAX_DEFUDDLE_ARCHIVE_BYTES), upstream);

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
});
