import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { test } from "vitest";
import { EVIDENCE_LIMITS, verifyEvidence, type EvidenceClaim, type EvidenceInput, type EvidenceSource } from "../src/evidence/verify.ts";

const encode = (text: string) => new TextEncoder().encode(text);
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const source = (id: string, origin: string, text: string): EvidenceSource => {
  const bytes = encode(text);
  return { sourceId: id, revisionId: id + "-revision", origin, bytes, sha256: digest(bytes) };
};
const author = source("author", "author", "Café released in May.");
const mirror = source("mirror", "mirror-label", "Café released in May.");
const revision = { ...source("revision", "another-origin-label", "A different edition."), sourceId: "author" };
const chronicler = source("chronicle", "chronicle", "Released in June.");
const claim: EvidenceClaim = { id: "date", references: [
  { sourceId: author.sourceId, revisionId: author.revisionId, sha256: author.sha256, startByte: 0, endByte: 5, passage: "Café", relation: "supports" },
  { sourceId: mirror.sourceId, revisionId: mirror.revisionId, sha256: mirror.sha256, startByte: 0, endByte: 5, passage: "Café", relation: "supports" },
  { sourceId: revision.sourceId, revisionId: revision.revisionId, sha256: revision.sha256, startByte: 0, endByte: 1, passage: "A", relation: "supports" },
  { sourceId: chronicler.sourceId, revisionId: chronicler.revisionId, sha256: chronicler.sha256, startByte: 0, endByte: 8, passage: "Released", relation: "opposes" },
] };
const input = (): EvidenceInput => ({ sources: [author, mirror, revision, chronicler], claims: [claim] });
const withRef = (patch: Partial<EvidenceClaim["references"][number]>): EvidenceInput => ({ ...input(), claims: [{ id: "date", references: [{ ...claim.references[0]!, ...patch }] }] });
const code = (value: EvidenceInput, expected: string) => {
  const result = verifyEvidence(value, digest);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, expected);
};

test("verifies byte passages and conservatively groups copies and origins", () => {
  const result = verifyEvidence(input(), digest);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const verified = result.claims[0]!;
  assert.equal(result.mechanicalIntegrity, "verified");
  assert.equal(verified.semanticReview, "unreviewed");
  assert.equal(verified.distinctGroups, 2);
  assert.equal(verified.supportingGroups, 1);
  assert.equal(verified.opposingGroups, 1);
  assert.deepEqual(verified.references.map(ref => ref.relation), ["supports", "supports", "supports", "opposes"]);
  assert.equal(verified.references[0]!.group, verified.references[1]!.group);
  assert.equal(verified.references[1]!.group, verified.references[2]!.group);
  assert.equal(verified.references[1]!.origin, "mirror-label");
  assert.deepEqual(verified.references[0], { ...claim.references[0], origin: "author", group: verified.references[0]!.group });
});

test("rejects unknown, stale, changed and unlinked evidence", () => {
  code(withRef({ revisionId: "absent" }), "unknown-revision");
  code(withRef({ sourceId: "another-source" }), "source-revision-mismatch");
  code(withRef({ sha256: "0".repeat(64) }), "stale-reference");
  code({ ...input(), sources: [{ ...author, bytes: encode("changed") }] }, "digest-mismatch");
  code({ ...input(), claims: [{ id: "unlinked", references: [] }] }, "unlinked-claim");
  code({ ...input(), sources: [author, author] }, "duplicate-revision");
  code({ ...input(), claims: [claim, claim] }, "duplicate-claim");
  assert.deepEqual(verifyEvidence(input(), () => { throw new Error("failed"); }), { ok: false, code: "source-verification-failed", at: "author-revision" });
});

test("rejects invalid UTF-8, ranges, quotations, relation and limits", () => {
  for (const [startByte, endByte] of [[-1, 1], [0, 0], [0, 999], [0.5, 1], [0, Number.MAX_SAFE_INTEGER + 1]] as const) code(withRef({ startByte, endByte }), "invalid-range");
  code(withRef({ startByte: 3, endByte: 4, passage: "é" }), "invalid-utf8-range");
  code(withRef({ passage: "Cafe" }), "passage-mismatch");
  code(withRef({ relation: "neutral" as "supports" }), "invalid-reference");
  const invalid = new Uint8Array([255]);
  code({ sources: [{ sourceId: "invalid", revisionId: "invalid-revision", origin: "invalid", bytes: invalid, sha256: digest(invalid) }], claims: [claim] }, "source-verification-failed");
  code({ ...input(), claims: [] }, "no-claims");
  code({ ...input(), claims: Array.from({ length: EVIDENCE_LIMITS.claims + 1 }, () => claim) }, "limit");
});

test("retains BOM bytes and snapshots Buffer inputs before digest callbacks", () => {
  const bytes = Buffer.from("\ufeffword");
  const bom = { sourceId: "bom", revisionId: "bom-revision", origin: "origin", bytes, sha256: digest(bytes) };
  const value: EvidenceInput = { sources: [bom], claims: [{ id: "bom-claim", references: [{ sourceId: "bom", revisionId: "bom-revision", sha256: bom.sha256, startByte: 0, endByte: 7, passage: "\ufeffword", relation: "supports" }] }] };
  const result = verifyEvidence(value, copy => { const hash = digest(copy); copy.fill(0); bytes.fill(0); return hash; });
  assert.equal(result.ok, true);
});
