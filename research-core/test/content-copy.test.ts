import { strict as assert } from "node:assert";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { buildPolyglot } from "../../onefile-core/src/polyglot.ts";
import { extractOnefileEvidence } from "../../research-acquire/src/onefile-evidence.ts";
import { readContentCopy, writeContentCopy } from "../src/content-copy.ts";
import { verifyEvidence, type EvidenceSource } from "../src/evidence/verify.ts";
import { sha256 } from "../src/offline-records.ts";
import { createPacket } from "../src/packet.ts";
import { archiveSourceDerivative, archiveSourceRevision, readSourceDerivative, readSourceDerivativePassage } from "../src/store/source-revisions.ts";

const quote = "Café opened in May";
const prose = quote + ". The east hall was used for rehearsals.";

async function archive(packet: string, name: string, text: string, writeWitness = true) {
  const url = "https://" + name + ".example.test/notes";
  const { fileBytes } = buildPolyglot({
    pageHtml: "<article><p>" + text + "</p></article>", loaderSource: "", sourceUrl: url,
    capturedAtMs: Date.UTC(2026, 0, name.length), resources: [],
    unresolved: [{ url: url + "/missing.png", reason: "fixture unavailable" }],
  });
  const extracted = await extractOnefileEvidence(fileBytes, {
    execute: async () => ({ title: name, text, media: [] }),
  });
  assert(extracted.ok);
  const { archive: original, derivative: { contentCopy, markdown } } = extracted.value;
  const revision = await archiveSourceRevision(packet, { sourceUrl: url, bytes: original.archiveBytes });
  const bytes = Buffer.from(markdown);
  const derivative = await archiveSourceDerivative(packet, {
    revisionId: revision.revisionId, rawSha256: revision.sha256, expectedSha256: sha256(bytes),
    bytes, extractor: { name: "defuddle-pandoc", version: "fixture" },
  });
  if (writeWitness) await writeContentCopy(packet, derivative, contentCopy);
  const loaded = await readSourceDerivative(packet, derivative.derivativeId);
  assert(loaded);
  const { sourceId, revisionId, derivativeId, rawSha256 } = derivative;
  const source: EvidenceSource = { sourceId, revisionId, derivativeId, rawSha256, origin: new URL(url).origin,
    sha256: derivative.sha256, bytes: loaded.bytes };
  const startByte = loaded.bytes.indexOf(quote);
  assert(startByte >= 0);
  const endByte = startByte + Buffer.byteLength(quote);
  const ref = { sourceId, revisionId, derivativeId, rawSha256, sha256: derivative.sha256, startByte, endByte,
    passage: quote, relation: "supports" as const };
  assert.equal(revision.sha256, sha256(fileBytes));
  return { source, ref, loaded, contentCopy };
}

async function verify(packet: string, rows: readonly Awaited<ReturnType<typeof archive>>[]) {
  const witnesses = new Map(await Promise.all(rows.map(async ({ loaded }) =>
    [loaded.derivative.derivativeId, await readContentCopy(packet, loaded)] as const)));
  const refs = rows.map(({ ref }) => ref);
  const verified = verifyEvidence({ sources: rows.map(({ source }) => source), claims: [{ id: "date", references: refs }] }, sha256, (source) => {
    const checked = rows.find((row) => row.source.derivativeId === source.derivativeId)?.source;
    if (!checked || checked.sourceId !== source.sourceId || checked.revisionId !== source.revisionId ||
        checked.rawSha256 !== source.rawSha256 || checked.sha256 !== source.sha256) return false;
    const contentSha256 = witnesses.get(source.derivativeId);
    return contentSha256 ? { contentSha256 } : true;
  });
  assert(verified.ok);
  const result = verified.claims[0];
  assert(result);
  assert.deepEqual(result.references.map(({ origin: _origin, group: _group, ...ref }) => ref), refs);
  return result;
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
      archive(packet, "legacy", prose, false),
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
    const result = await verify(packet, rows);
    assert.equal(result.supportingGroups, 4);
    assert.equal(result.references[0]?.group, result.references[1]?.group);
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

test("ignores a conflicting record, a foreign binding, and a shared-quote-only range", async () => {
  const root = await mkdtemp(join(tmpdir(), "r6-prose-conflict-"));
  const packet = join(root, "packet");
  try {
    await createPacket(packet, "Check the café opening.");
    const author = await archive(packet, "author", prose);
    const other = await archive(packet, "other", prose.replace("east", "west"));
    const path = join(packet, "sources", "content-copies", other.source.derivativeId + ".json");
    const record: object = JSON.parse(await readFile(path, "utf8")) as object;
    for (const patch of [
      { contentSha256: author.contentCopy?.contentSha256 },
      { revisionId: author.source.revisionId },
      { startByte: other.ref.startByte, endByte: other.ref.endByte, contentSha256: sha256(Buffer.from(quote)) },
    ]) {
      await writeFile(path, JSON.stringify({ ...record, ...patch }) + "\n");
      assert.equal(await readContentCopy(packet, other.loaded), null);
      assert.equal((await verify(packet, [author, other])).supportingGroups, 2);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
