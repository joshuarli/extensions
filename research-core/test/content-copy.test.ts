import { strict as assert } from "node:assert";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { buildPolyglot } from "../../onefile-core/src/polyglot.ts";
import { extractOnefileEvidence } from "../../research-acquire/src/onefile-evidence.ts";
import { readContentCopy, writeCaptureReceipt } from "../src/content-copy.ts";
import { verifyEvidence, type EvidenceSource } from "../src/evidence/verify.ts";
import { sha256, writeRecord } from "../src/offline-records.ts";
import { createPacket } from "../src/packet.ts";
import { archiveSourceDerivative, archiveSourceRevision, readSourceDerivative, readSourceDerivativePassage } from "../src/store/source-revisions.ts";

const quote = "Café opened in May";
const prose = quote + ". The east hall was used for rehearsals.";

async function archive(packet: string, name: string, text: string | null, format: "legacy" | "prototype" | "current" = "current") {
  const url = "https://" + name + ".example.test/notes";
  const { fileBytes } = buildPolyglot({
    pageHtml: "<article><p>" + (text ?? "") + "</p></article>", loaderSource: "", sourceUrl: url,
    capturedAtMs: Date.UTC(2026, 0, name.length), resources: [],
    unresolved: [{ url: url + "/missing.png", reason: "fixture unavailable" }],
  });
  const extracted = await extractOnefileEvidence(fileBytes, {
    execute: async () => ({ title: name, text, media: [] }),
  });
  assert(extracted.ok);
  const { archive: original, derivative: { contentCopy, markdown, provenance } } = extracted.value;
  const revision = await archiveSourceRevision(packet, { sourceUrl: url, bytes: original.archiveBytes });
  const bytes = Buffer.from(markdown);
  const derivative = await archiveSourceDerivative(packet, {
    revisionId: revision.revisionId, rawSha256: revision.sha256, expectedSha256: sha256(bytes),
    bytes, extractor: { name: "defuddle-pandoc", version: "fixture" },
  });
  const capture = { version: 1 as const, ...provenance, completeness: "unknown" as const,
    unresolvedAtCapture: 1, deferredMedia: 0 };
  const { sourceId, revisionId, derivativeId, rawSha256 } = derivative;
  if (format === "current") {
    await writeCaptureReceipt(packet, derivative, capture, contentCopy);
  } else {
    await writeRecord(packet, "captures", derivativeId, capture);
    if (format === "prototype" && contentCopy) {
      await writeRecord(packet, "content-copies", derivativeId, {
        version: 1, sourceId, revisionId, derivativeId, rawSha256, sha256: derivative.sha256, ...contentCopy,
      });
    }
  }
  const loaded = await readSourceDerivative(packet, derivative.derivativeId);
  assert(loaded);
  const source: EvidenceSource = { sourceId, revisionId, derivativeId, rawSha256, origin: new URL(url).origin,
    sha256: derivative.sha256, bytes: loaded.bytes };
  const passage = text === null ? "Extracted text is unavailable." : quote;
  const startByte = loaded.bytes.indexOf(passage);
  assert(startByte >= 0);
  const endByte = startByte + Buffer.byteLength(passage);
  const ref = { sourceId, revisionId, derivativeId, rawSha256, sha256: derivative.sha256, startByte, endByte,
    passage, relation: "supports" as const };
  assert.equal(revision.sha256, sha256(fileBytes));
  return { source, ref, loaded, contentCopy, capture };
}

async function verify(packet: string, rows: readonly Awaited<ReturnType<typeof archive>>[]) {
  const witnesses = new Map(await Promise.all(rows.map(async ({ loaded }) =>
    [loaded.derivative.derivativeId, await readContentCopy(packet, loaded)] as const)));
  const refs = rows.map(({ ref }) => ref);
  const verified = verifyEvidence({ sources: rows.map(({ source }) => source), claims: [{ id: "date", references: refs }] }, sha256, (source) => {
    const checked = rows.find((row) => row.source.derivativeId === source.derivativeId)?.source;
    if (!checked || checked.sourceId !== source.sourceId || checked.revisionId !== source.revisionId ||
        checked.rawSha256 !== source.rawSha256 || checked.sha256 !== source.sha256) return false;
    const witness = witnesses.get(source.derivativeId);
    return typeof witness === "string" ? { contentSha256: witness } : witness ?? true;
  });
  if (verified.ok) {
    const result = verified.claims[0];
    assert(result);
    assert.deepEqual(result.references.map(({ origin: _origin, group: _group, ...ref }) => ref), refs);
  }
  return verified;
}

function supportingGroups(result: Awaited<ReturnType<typeof verify>>): number | undefined {
  assert(result.ok);
  return result.claims[0]?.supportingGroups;
}

test("groups complete prose through different wrappers and preserves exact citations", async () => {
  const root = await mkdtemp(join(tmpdir(), "r6-prose-copy-"));
  const packet = join(root, "packet");
  try {
    await createPacket(packet, "Check the café opening.");
    const [author, mirror, near, shared, legacy] = await Promise.all([
      archive(packet, "author", prose),
      archive(packet, "mirror", prose),
      archive(packet, "near", prose.replace("east", "west")),
      archive(packet, "shared", quote + ", according to the theatre's accounts."),
      archive(packet, "legacy", prose, "legacy"),
    ]);
    assert.notEqual(author.source.rawSha256, mirror.source.rawSha256);
    assert.notEqual(author.source.sha256, mirror.source.sha256);
    assert.notEqual(author.source.derivativeId, mirror.source.derivativeId);
    assert(author.contentCopy && mirror.contentCopy);
    assert.equal(author.contentCopy.contentSha256, mirror.contentCopy.contentSha256);
    assert.notEqual(author.contentCopy.contentSha256, near.contentCopy?.contentSha256);
    assert.notEqual(author.contentCopy.contentSha256, shared.contentCopy?.contentSha256);
    assert.equal(await readContentCopy(packet, legacy.loaded), null);
    const rows = [author, mirror, near, shared, legacy];
    const verified = await verify(packet, rows);
    assert.equal(supportingGroups(verified), 4);
    assert(verified.ok);
    assert.equal(verified.claims[0]?.references[0]?.group, verified.claims[0]?.references[1]?.group);
    for (const { ref } of rows) {
      const loaded = await readSourceDerivativePassage(packet, ref);
      assert(loaded);
      const { passageId: _passageId, sourceUrl: _url, extractor: _extractor, ...locator } = loaded;
      const { relation: _relation, ...expected } = ref;
      assert.deepEqual(locator, expected);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a damaged current receipt stops grouping even when the canonical citation still resolves", async () => {
  const root = await mkdtemp(join(tmpdir(), "r6-prose-conflict-"));
  const packet = join(root, "packet");
  try {
    await createPacket(packet, "Check the café opening.");
    const author = await archive(packet, "author", prose);
    const mirror = await archive(packet, "mirror", prose);
    assert.equal(supportingGroups(await verify(packet, [author, mirror])), 1);
    const path = join(packet, "sources", "captures", mirror.source.derivativeId + ".json");
    const bytes = await readFile(path, "utf8");
    const record = JSON.parse(bytes) as { contentCopy: object };
    const { contentCopy, ...withoutWitness } = record;
    const error = { ok: false, code: "content-copy-indeterminate", at: mirror.source.derivativeId };
    const locator = await readSourceDerivativePassage(packet, mirror.ref);
    for (const [patch, reason] of [
      [withoutWitness, "capture-unreadable"],
      [{ ...record, contentCopy: null }, "witness-mismatch"],
      [{ ...record, revisionId: author.source.revisionId }, "capture-mismatch"],
      [{ ...record, contentCopy: { ...contentCopy, contentSha256: "0".repeat(64) } }, "witness-mismatch"],
      [{ ...record, contentCopy: { contentSha256: sha256(Buffer.from(quote)), startByte: mirror.ref.startByte,
        endByte: mirror.ref.endByte } }, "witness-mismatch"],
    ] as const) {
      await writeFile(path, JSON.stringify(patch) + "\n");
      assert.deepEqual(await readContentCopy(packet, mirror.loaded), { kind: "indeterminate", reason });
      assert.deepEqual(await verify(packet, [author, mirror]), error);
      assert.deepEqual(await readSourceDerivativePassage(packet, mirror.ref), locator);
    }
    await rm(path);
    assert.deepEqual(await readContentCopy(packet, mirror.loaded), { kind: "indeterminate", reason: "capture-missing" });
    assert.deepEqual(await verify(packet, [author, mirror]), error);
    await writeFile(path, bytes);
    assert.equal(supportingGroups(await verify(packet, [author, mirror])), 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("keeps legacy replay and no-prose receipts distinct from a damaged prototype sidecar", async () => {
  const root = await mkdtemp(join(tmpdir(), "r6-prose-legacy-"));
  const packet = join(root, "packet");
  try {
    await createPacket(packet, "Check the café opening.");
    const legacy = await archive(packet, "legacy", prose, "legacy");
    const oldPath = join(packet, "sources", "captures", legacy.source.derivativeId + ".json");
    const oldReceipt = await readFile(oldPath);
    await writeCaptureReceipt(packet, legacy.loaded.derivative, legacy.capture, legacy.contentCopy);
    assert.deepEqual(await readFile(oldPath), oldReceipt);
    assert.equal(await readContentCopy(packet, legacy.loaded), null);

    const noProse = await archive(packet, "no-prose", null);
    assert.equal(await readContentCopy(packet, noProse.loaded), null);
    const prototype = await archive(packet, "prototype", prose, "prototype");
    const author = await archive(packet, "author", prose);
    assert.equal(supportingGroups(await verify(packet, [author, prototype])), 1);
    const directory = join(packet, "sources", "content-copies");
    const path = join(directory, prototype.source.derivativeId + ".json");
    const sidecar = await readFile(path);
    await writeFile(path, "{\n");
    const failure = { kind: "indeterminate", reason: "witness-unreadable" };
    assert.deepEqual(await readContentCopy(packet, prototype.loaded), failure);
    const error = { ok: false, code: "content-copy-indeterminate", at: prototype.source.derivativeId };
    assert.deepEqual(await verify(packet, [author, prototype]), error);

    await rm(path);
    await rm(directory, { recursive: true });
    await writeFile(directory, "An entry at the directory path causes an I/O failure.\n");
    assert.deepEqual(await readContentCopy(packet, prototype.loaded), failure);
    assert.deepEqual(await verify(packet, [author, prototype]), error);
    await rm(directory);
    assert.equal(await readContentCopy(packet, legacy.loaded), null);
    await writeRecord(packet, "content-copies", prototype.source.derivativeId, JSON.parse(sidecar.toString("utf8")) as object);
    assert.equal(supportingGroups(await verify(packet, [author, prototype])), 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
