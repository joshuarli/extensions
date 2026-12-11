import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { test } from "vitest";
import { renderEvidence, type RenderInput } from "../src/evidence/render.ts";
import { verifyEvidence, type EvidenceSource, type EvidenceReference } from "../src/evidence/verify.ts";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const make = (sourceId: string, origin: string, value: string): EvidenceSource => {
  const bytes = new TextEncoder().encode(value);
  return { sourceId, revisionId: sourceId + "-raw", derivativeId: sourceId + "-text", origin, bytes, sha256: hash(bytes), rawSha256: hash(bytes) };
};
const author = make("author", "author", "Released April 12. Each block has a checksum. <img src=https://example.test/x onerror=alert(1)>");
const mirror = make("mirror", "author", "Released April 12. Each block has a checksum. <img src=https://example.test/x onerror=alert(1)>");
const chronicle = make("chronicle", "chronicle", "Released April 13.");
const expansion = make("decoder", "decoder", "A checksum exists.");
const sources = [author, mirror, chronicle, expansion];
const identity = (item: Readonly<EvidenceSource>) => sources.some(source => source.sourceId === item.sourceId && source.revisionId === item.revisionId && source.derivativeId === item.derivativeId && source.rawSha256 === item.rawSha256 && source.sha256 === item.sha256);
const ref = (source: EvidenceSource, relation: EvidenceReference["relation"]): EvidenceReference => ({ sourceId: source.sourceId, revisionId: source.revisionId, derivativeId: source.derivativeId, rawSha256: source.rawSha256, sha256: source.sha256, startByte: 0, endByte: source.bytes.length, passage: new TextDecoder().decode(source.bytes), relation });
const initialRefs = [ref(author, "supports"), ref(mirror, "supports"), ref(chronicle, "opposes")];
const description = [{ id: "release", text: "Fenpack released April 12", eventDate: "2001-04-12" }, { id: "checksum", text: "Each block has a checksum", eventDate: null }];
const dates = [{ revisionId: author.revisionId, publicationDate: "2001-04-14", retrievalDate: "2026-01-15" }, { revisionId: chronicle.revisionId, publicationDate: "2002-02-01", retrievalDate: "2026-01-15" }];
const snapshot = (resumed = false): RenderInput => ({
  verification: verifyEvidence({ sources: resumed ? sources : sources.slice(0, 3), claims: [{ id: "release", references: initialRefs }, { id: "checksum", references: resumed ? [ref(author, "supports"), ref(expansion, "supports")] : [ref(author, "supports")] }] }, hash, identity),
  claims: description, revisions: dates,
});

test("projects contradiction, origins, distinct dates and escaped archived markup deterministically", () => {
  const input = snapshot();
  const result = renderEvidence(input);
  assert.ok(result.ok);
  assert.deepEqual(renderEvidence(input), result);
  const reordered = verifyEvidence({ sources: sources.slice(0, 3).reverse(), claims: [{ id: "release", references: initialRefs }, { id: "checksum", references: [ref(author, "supports")] }] }, hash, identity);
  assert.deepEqual(renderEvidence({ ...input, verification: reordered }), result);
  for (const output of [result.report, result.timeline]) {
    assert.match(output, /semantic review unreviewed/);
    assert.match(output, /relation=supports/);
    assert.match(output, /relation=opposes/);
    assert.match(output, /event=2001-04-12/);
    assert.match(output, /publication=2001-04-14 retrieval=2026-01-15/);
    assert.match(output, /publication=unknown retrieval=unknown/);
    assert.match(output, /source="mirror"/);
    assert.match(output, /origin="author"/);
    assert.doesNotMatch(output, /<img|onerror=|https:\/\//);
    assert.match(output, /\\u003cimg/);
  }
});

test("resume retains the old locator rows and adds the independently sourced record", () => {
  const before = renderEvidence(snapshot());
  const after = renderEvidence(snapshot(true));
  assert.ok(before.ok && after.ok);
  for (const row of before.report.split("\n").filter(row => row.startsWith("claim="))) assert.ok(after.report.includes(row));
  assert.match(after.report, /source="decoder"/);
});

test("renders failed verification explicitly and rejects missing claims and bad dates", () => {
  const bad = { ...snapshot(), verification: { ok: false as const, code: "digest-mismatch", at: "author-text" } };
  const result = renderEvidence(bad);
  assert.ok(result.ok);
  assert.match(result.report, /unverified="digest-mismatch at author-text"/);
  assert.doesNotMatch(result.report, /relation=supports/);
  assert.deepEqual(renderEvidence({ ...snapshot(), claims: [] }), { ok: false, reason: "invalid-verification" });
  assert.deepEqual(renderEvidence({ ...snapshot(), claims: [{ ...description[0]!, eventDate: "2026-02-30" }] }), { ok: false, reason: "invalid-claim" });
});

test("bounds rendered output without truncating evidence", () => {
  const large = make("large", "large", "A".repeat(4096));
  const item = ref(large, "supports");
  const verification = verifyEvidence({ sources: [large], claims: [{ id: "large", references: Array.from({ length: 256 }, () => item) }] }, hash, source => source.derivativeId === large.derivativeId && source.sha256 === large.sha256);
  assert.ok(verification.ok);
  assert.deepEqual(renderEvidence({ verification, claims: [{ id: "large", text: "large", eventDate: null }], revisions: [] }), { ok: false, reason: "output-limit" });
});
