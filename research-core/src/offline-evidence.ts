import { Schema } from "effect";
import { provenanceUrl } from "../../research-search/src/url.ts";
import { maxCodePoints } from "./contract.ts";
import { renderEvidence, type ClaimDescription, type RevisionDates } from "./evidence/render.ts";
import { EVIDENCE_LIMITS, verifyEvidence, type EvidenceSource, type VerifiedClaim } from "./evidence/verify.ts";
import { DateOnly, Digest, line, OfflineError, readRecord, RecordId, sha256, writeRecord } from "./offline-records.ts";
import { maxDerivativeBytes, maxDerivativePassageBytes, readSourceDerivative, sourceExtractorSchema } from "./store/source-revisions.ts";

const byteOffset = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: maxDerivativeBytes }));
export const Range = Schema.Struct({ derivativeId: Digest, startByte: byteOffset, endByte: byteOffset });
const Locator = {
  ...Range.fields,
  sourceId: Digest,
  revisionId: Digest,
  rawSha256: Digest,
  sha256: Digest,
  passage: Schema.String.check(Schema.isMinLength(1), maxCodePoints(maxDerivativePassageBytes)),
};
export const Passage = Schema.Struct({
  ...Locator, passageId: Digest, sourceUrl: Schema.String, extractor: sourceExtractorSchema,
});
const Citation = Schema.Struct({ ...Locator, relation: Schema.Literals(["supports", "opposes"]) });
export const Claim = Schema.Struct({
  id: RecordId,
  text: line(2048),
  eventDate: Schema.NullOr(DateOnly),
  references: Schema.Array(Citation).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
});
const ClaimReceipt = Schema.Struct({ version: Schema.Literal(1), ...Claim.fields });

export const Verified = Schema.Struct({
  id: RecordId,
  mechanicalIntegrity: Schema.Literal("verified"),
  semanticReview: Schema.Literal("unreviewed"),
  distinctGroups: Schema.Int,
  supportingGroups: Schema.Int,
  opposingGroups: Schema.Int,
});
export const Report = Schema.Struct({ report: Schema.String, timeline: Schema.String });

type ClaimInput = typeof Claim.Type;

function badEvidence(message: string): never {
  throw new OfflineError({ kind: "execution", code: "evidence-invalid", message });
}

export function checkPassageProvenance(passage: typeof Passage.Type): typeof Passage.Type {
  const sourceUrl = provenanceUrl(passage.sourceUrl);
  if (sourceUrl === undefined) badEvidence("The recorded source URL is outside the provenance policy.");
  return { ...passage, sourceUrl };
}

async function verify(directory: string, claim: ClaimInput) {
  const sources = new Map<string, EvidenceSource>();
  const dates = new Map<string, RevisionDates>();
  let bytes = 0;
  for (const { derivativeId } of claim.references) {
    if (sources.has(derivativeId)) continue;
    const loaded = await readSourceDerivative(directory, derivativeId).catch(() => badEvidence(
      "A cited revision or derivative is missing, corrupt, or no longer matches its recorded identity.",
    ));
    if (loaded === null) badEvidence("A cited derivative is missing.");
    const { source, derivative } = loaded;
    bytes += loaded.bytes.byteLength;
    if (bytes > EVIDENCE_LIMITS.totalBytes) badEvidence("The cited derivatives exceed the verification budget.");
    const originUrl = provenanceUrl(source.sourceUrl);
    if (originUrl === undefined) badEvidence("A cited source URL is outside the provenance policy.");
    sources.set(derivativeId, {
      sourceId: source.sourceId,
      revisionId: source.revisionId,
      rawSha256: source.sha256,
      derivativeId,
      sha256: derivative.sha256,
      bytes: loaded.bytes,
      origin: new URL(originUrl).origin,
    });
    dates.set(source.revisionId, { revisionId: source.revisionId, publicationDate: null, retrievalDate: null });
  }

  // Every source in this closed map was checked against the canonical R4 records and blobs.
  const verification = verifyEvidence({ sources: [...sources.values()], claims: [claim] }, sha256, (source) => {
    const checked = sources.get(source.derivativeId);
    return checked !== undefined && checked.sourceId === source.sourceId &&
      checked.revisionId === source.revisionId && checked.rawSha256 === source.rawSha256 &&
      checked.sha256 === source.sha256;
  });
  if (!verification.ok) badEvidence(`A claim citation failed mechanical verification (${verification.code}).`);
  return { verification, dates: [...dates.values()] };
}

function summarize(row: VerifiedClaim): typeof Verified.Type {
  const { id, semanticReview, distinctGroups, supportingGroups, opposingGroups } = row;
  return { id, mechanicalIntegrity: "verified", semanticReview, distinctGroups, supportingGroups, opposingGroups };
}

export async function saveClaim(directory: string, claim: ClaimInput): Promise<typeof Verified.Type> {
  const { verification } = await verify(directory, claim);
  const row = verification.claims[0];
  if (row === undefined) badEvidence("No claim was verified.");
  await writeRecord(directory, "claims", claim.id, { version: 1, ...claim });
  return summarize(row);
}

async function resumeClaim(directory: string, id: string) {
  const receipt = await readRecord(directory, "claims", id, ClaimReceipt);
  if (receipt === null) throw new OfflineError({ kind: "execution", code: "record-not-found",
    message: "Select an existing claim ID." });
  if (receipt.id !== id) badEvidence("The stored claim does not match its ID.");
  return { receipt, ...await verify(directory, receipt) };
}

export async function verifyClaim(directory: string, id: string): Promise<typeof Verified.Type> {
  const { verification } = await resumeClaim(directory, id);
  const row = verification.claims[0];
  if (row === undefined) badEvidence("No claim was verified.");
  return summarize(row);
}

export async function exportClaim(directory: string, id: string): Promise<typeof Report.Type> {
  const { receipt: { text, eventDate }, verification, dates } = await resumeClaim(directory, id);
  const claim: ClaimDescription = { id, text, eventDate };
  const rendered = renderEvidence({ verification, claims: [claim], revisions: dates });
  if (!rendered.ok) badEvidence(`Could not render verified evidence (${rendered.reason}).`);
  const { report, timeline } = rendered;
  return { report, timeline };
}
