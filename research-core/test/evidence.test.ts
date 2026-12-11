import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { test } from "vitest";
import { EVIDENCE_LIMITS, verifyEvidence, type EvidenceClaim, type EvidenceInput, type EvidenceSource } from "../src/evidence/verify.ts";

const encode = (text: string) => new TextEncoder().encode(text);
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const source = (id: string, origin: string, text: string): EvidenceSource => {
  const bytes = encode(text);
  return { sourceId: id, revisionId: id + "-revision", derivativeId: id + "-derivative", rawSha256: digest(bytes), origin, bytes, sha256: digest(bytes) };
};
const author = source("author", "author", "Café released in May.");
const mirror = source("mirror", "mirror-label", "Café released in May.");
const revision = { ...source("revision", "another-origin-label", "A different edition."), sourceId: "author" };
const chronicler = source("chronicle", "chronicle", "Released in June.");
const claim: EvidenceClaim = { id: "date", references: [
  { sourceId: author.sourceId, revisionId: author.revisionId, derivativeId: author.derivativeId, rawSha256: author.rawSha256, sha256: author.sha256, startByte: 0, endByte: 5, passage: "Café", relation: "supports" },
  { sourceId: mirror.sourceId, revisionId: mirror.revisionId, derivativeId: mirror.derivativeId, rawSha256: mirror.rawSha256, sha256: mirror.sha256, startByte: 0, endByte: 5, passage: "Café", relation: "supports" },
  { sourceId: revision.sourceId, revisionId: revision.revisionId, derivativeId: revision.derivativeId, rawSha256: revision.rawSha256, sha256: revision.sha256, startByte: 0, endByte: 1, passage: "A", relation: "supports" },
  { sourceId: chronicler.sourceId, revisionId: chronicler.revisionId, derivativeId: chronicler.derivativeId, rawSha256: chronicler.rawSha256, sha256: chronicler.sha256, startByte: 0, endByte: 8, passage: "Released", relation: "opposes" },
] };
const known = [author, mirror, revision, chronicler];
const identity = (value: Readonly<EvidenceSource>) => known.some(item => item.sourceId === value.sourceId && item.revisionId === value.revisionId && item.derivativeId === value.derivativeId && item.rawSha256 === value.rawSha256 && item.sha256 === value.sha256);
const input = (): EvidenceInput => ({ sources: [author, mirror, revision, chronicler], claims: [claim] });
const withRef = (patch: Partial<EvidenceClaim["references"][number]>): EvidenceInput => ({ ...input(), claims: [{ id: "date", references: [{ ...claim.references[0]!, ...patch }] }] });
const code = (value: EvidenceInput, expected: string) => {
  const result = verifyEvidence(value, digest, source => source.derivativeId === "invalid-derivative" || identity(source));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, expected);
};

test("verifies byte passages and conservatively groups copies and origins", () => {
  const result = verifyEvidence(input(), digest, identity);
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
  code(withRef({ derivativeId: "absent" }), "unknown-derivative");
  code(withRef({ sourceId: "another-source" }), "source-revision-mismatch");
  code(withRef({ sha256: "0".repeat(64) }), "stale-reference");
  code({ ...input(), sources: [{ ...author, bytes: encode("changed") }] }, "digest-mismatch");
  code({ ...input(), claims: [{ id: "unlinked", references: [] }] }, "unlinked-claim");
  code({ ...input(), sources: [author, author] }, "duplicate-derivative");
  code({ ...input(), claims: [claim, claim] }, "duplicate-claim");
  assert.deepEqual(verifyEvidence(input(), () => { throw new Error("failed"); }, identity), { ok: false, code: "source-verification-failed", at: "author-derivative" });
});

test("rejects invalid UTF-8, ranges, quotations, relation and limits", () => {
  for (const [startByte, endByte] of [[-1, 1], [0, 0], [0, 999], [0.5, 1], [0, Number.MAX_SAFE_INTEGER + 1]] as const) code(withRef({ startByte, endByte }), "invalid-range");
  code(withRef({ startByte: 3, endByte: 4, passage: "é" }), "invalid-utf8-range");
  code(withRef({ passage: "Cafe" }), "passage-mismatch");
  code(withRef({ relation: "neutral" as "supports" }), "invalid-reference");
  const invalid = new Uint8Array([255]);
  code({ sources: [{ sourceId: "invalid", revisionId: "invalid-revision", derivativeId: "invalid-derivative", rawSha256: digest(invalid), origin: "invalid", bytes: invalid, sha256: digest(invalid) }], claims: [claim] }, "source-verification-failed");
  code({ ...input(), claims: [] }, "no-claims");
  code({ ...input(), claims: Array.from({ length: EVIDENCE_LIMITS.claims + 1 }, () => claim) }, "limit");
});

test("retains BOM bytes and snapshots Buffer inputs before digest callbacks", () => {
  const bytes = Buffer.from("\ufeffword");
  const bom = { sourceId: "bom", revisionId: "bom-revision", derivativeId: "bom-derivative", rawSha256: digest(bytes), origin: "origin", bytes, sha256: digest(bytes) };
  const value: EvidenceInput = { sources: [bom], claims: [{ id: "bom-claim", references: [{ sourceId: "bom", revisionId: "bom-revision", derivativeId: "bom-derivative", rawSha256: bom.rawSha256, sha256: bom.sha256, startByte: 0, endByte: 7, passage: "\ufeffword", relation: "supports" }] }] };
  const result = verifyEvidence(value, copy => { const hash = digest(copy); copy.fill(0); bytes.fill(0); return hash; }, s => s.derivativeId === "bom-derivative" && s.sha256 === bom.sha256);
  assert.equal(result.ok, true);
});

test("two derivatives of one revision retain independent locators across resume", () => {
  const extra = { ...source("second", "author", "Another extraction."), sourceId: author.sourceId, revisionId: author.revisionId, rawSha256: author.rawSha256 };
  const canonical = (item: Readonly<EvidenceSource>) => identity(item) || (item.derivativeId === extra.derivativeId && item.revisionId === extra.revisionId && item.sourceId === extra.sourceId && item.rawSha256 === extra.rawSha256 && item.sha256 === extra.sha256);
  const original = verifyEvidence(input(), digest, canonical);
  const extraRef = { sourceId: extra.sourceId, revisionId: extra.revisionId, derivativeId: extra.derivativeId, rawSha256: extra.rawSha256, sha256: extra.sha256, startByte: 0, endByte: 7, passage: "Another", relation: "supports" as const };
  const resumed = verifyEvidence({ sources: [...input().sources, extra], claims: [{ ...claim, references: [...claim.references, extraRef] }] }, digest, canonical);
  assert.ok(original.ok && resumed.ok);
  assert.deepEqual(resumed.claims[0]!.references.slice(0, 4), original.claims[0]!.references);
  assert.equal(resumed.claims[0]!.references[4]!.group, resumed.claims[0]!.references[0]!.group);
  assert.equal(resumed.claims[0]!.distinctGroups, 2);
  const wrong = { ...extra, revisionId: "not-the-real-revision" };
  assert.deepEqual(verifyEvidence({ sources: [wrong], claims: [{ id: "x", references: [extraRef] }] }, digest, canonical), { ok: false, code: "invalid-identity", at: extra.derivativeId });
  const mixed = { ...extraRef, derivativeId: author.derivativeId };
  assert.deepEqual(verifyEvidence({ sources: [...input().sources, extra], claims: [{ id: "x", references: [mixed] }] }, digest, canonical), { ok: false, code: "stale-reference", at: author.sourceId });
});
