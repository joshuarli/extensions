import { Schema } from "effect";
import { provenanceUrl } from "../../lib/research-provenance.ts";
import { readCaptureEvidence, type ContentCopyRead } from "./content-copy.ts";
import { maxCodePoints } from "./contract.ts";
import { renderEvidence, type ClaimDescription, type RevisionDates } from "./evidence/render.ts";
import { EVIDENCE_LIMITS, verifyEvidence, type EvidenceSource, type VerifiedClaim } from "./evidence/verify.ts";
import { DateOnly, Digest, line, listRecordIds, OfflineError, readRecord, RecordId, sha256, writeRecord } from "./offline-records.ts";
import { writePacketViews } from "./packet-views.ts";
import { readSourcePublicationDate } from "./store/publication-dates.ts";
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
  copyWitnessCoverage: Schema.Literals(["complete", "unknown"]),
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

async function verify(directory: string, claims: readonly ClaimInput[]) {
  const sources = new Map<string, EvidenceSource>();
  const copies = new Map<string, ContentCopyRead>();
  const copyWitnesses = new Set<string>();
  const captures = new Map<string, string>();
  const references = claims.flatMap((claim) => claim.references);
  if (references.length > EVIDENCE_LIMITS.references) badEvidence("The claims exceed the citation limit.");
  let bytes = 0;
  for (const { derivativeId } of references) {
    if (sources.has(derivativeId)) continue;
    if (sources.size === EVIDENCE_LIMITS.sources) badEvidence("The claims exceed the derivative limit.");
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
    const capture = await readCaptureEvidence(directory, loaded);
    if (capture === null || "kind" in capture) {
      copies.set(derivativeId, capture);
    } else {
      captures.set(derivativeId, capture.capturedAt);
      copies.set(derivativeId, capture.contentSha256);
      if (capture.contentSha256 !== null) copyWitnesses.add(derivativeId);
    }
  }

  // Every source in this closed map was checked against the canonical R4 records and blobs.
  const verification = verifyEvidence({ sources: [...sources.values()], claims }, sha256, (source) => {
    const checked = sources.get(source.derivativeId);
    if (checked === undefined || checked.sourceId !== source.sourceId ||
      checked.revisionId !== source.revisionId || checked.rawSha256 !== source.rawSha256 ||
      checked.sha256 !== source.sha256) return false;
    const copy = copies.get(source.derivativeId);
    return typeof copy === "string" ? { contentSha256: copy } : copy === null ? true : copy ?? false;
  });
  if (!verification.ok && verification.code === "content-copy-indeterminate") {
    throw new OfflineError({ kind: "execution", code: verification.code,
      message: "A cited capture or full-prose copy receipt could not be verified. Restore the recorded evidence before grouping." });
  }
  if (!verification.ok) badEvidence(`A claim citation failed mechanical verification (${verification.code}).`);
  return { verification, captures, copyWitnesses };
}

function summarize(row: VerifiedClaim, copyWitnesses: ReadonlySet<string>): typeof Verified.Type {
  const { id, semanticReview, distinctGroups, supportingGroups, opposingGroups } = row;
  const copyWitnessCoverage = row.references.every(({ derivativeId }) => copyWitnesses.has(derivativeId)) ? "complete" : "unknown";
  return { id, mechanicalIntegrity: "verified", semanticReview,
    copyWitnessCoverage, distinctGroups, supportingGroups, opposingGroups };
}

export async function saveClaim(directory: string, claim: ClaimInput): Promise<typeof Verified.Type> {
  const { verification, copyWitnesses } = await verify(directory, [claim]);
  const row = verification.claims[0];
  if (row === undefined) badEvidence("No claim was verified.");
  await writeRecord(directory, "claims", claim.id, { version: 1, ...claim });
  return summarize(row, copyWitnesses);
}

async function loadClaim(directory: string, id: string): Promise<ClaimInput> {
  const receipt = await readRecord(directory, "claims", id, ClaimReceipt);
  if (receipt === null) throw new OfflineError({ kind: "execution", code: "record-not-found",
    message: "Select an existing claim ID." });
  if (receipt.id !== id) badEvidence("The stored claim does not match its ID.");
  return receipt;
}

export async function verifyClaim(directory: string, id: string): Promise<typeof Verified.Type> {
  const { verification, copyWitnesses } = await verify(directory, [await loadClaim(directory, id)]);
  const row = verification.claims[0];
  if (row === undefined) badEvidence("No claim was verified.");
  return summarize(row, copyWitnesses);
}

async function renderClaims(directory: string, claims: readonly ClaimInput[]): Promise<typeof Report.Type> {
  const { verification, captures, copyWitnesses } = await verify(directory, claims);
  const ids = new Set(verification.claims.flatMap((claim) => claim.references.map(({ revisionId }) => revisionId)));
  const dates: RevisionDates[] = [];
  for (const revisionId of ids) {
    const record = await readSourcePublicationDate(directory, revisionId).catch(() => badEvidence(
      "A source-asserted publication date or its canonical passage could not be verified.",
    ));
    dates.push({ revisionId, publicationDate: record?.publicationDate ?? null, retrievalDate: null });
  }
  const descriptions: ClaimDescription[] = claims.map(({ id, text, eventDate }) => ({ id, text, eventDate }));
  const rendered = renderEvidence({ verification, claims: descriptions, revisions: dates, copyWitnesses, captures });
  if (!rendered.ok) badEvidence(`Could not render verified evidence (${rendered.reason}).`);
  const { report, timeline } = rendered;
  return { report, timeline };
}

export async function exportClaim(directory: string, id: string): Promise<typeof Report.Type> {
  return renderClaims(directory, [await loadClaim(directory, id)]);
}

export async function exportPacketViews(directory: string, id?: string): Promise<typeof Report.Type> {
  return writePacketViews(directory, async (root) => {
    const ids = await listRecordIds(root, "claims", EVIDENCE_LIMITS.claims).catch(() => badEvidence(
      "The packet claim inventory could not be read within its limits.",
    ));
    if (id !== undefined && !ids.includes(id)) throw new OfflineError({ kind: "execution", code: "record-not-found",
      message: "Select an existing claim ID or omit the ID for packet views." });
    const claims: ClaimInput[] = [];
    let references = 0;
    for (const claimId of ids) {
      const claim = await loadClaim(root, claimId).catch(() => badEvidence(
        "A stored claim could not be read or validated.",
      ));
      references += claim.references.length;
      if (references > EVIDENCE_LIMITS.references) badEvidence("The claims exceed the citation limit.");
      claims.push(claim);
    }
    return renderClaims(root, claims);
  });
}
