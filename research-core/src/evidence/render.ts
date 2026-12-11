import type { EvidenceResult, VerifiedClaim } from "./verify.ts";

/** Metadata is supplied by the caller; dates and text are not semantically verified. */
export type ClaimDescription = { id: string; text: string; eventDate: string | null };
export type RevisionDates = { revisionId: string; publicationDate: string | null; retrievalDate: string | null };
export type RenderInput = {
  verification: EvidenceResult;
  claims: readonly ClaimDescription[];
  revisions: readonly RevisionDates[];
  copyWitnesses?: ReadonlySet<string>;
  captures?: ReadonlyMap<string, string>;
};
export type RenderResult = { ok: true; report: string; timeline: string } | { ok: false; reason: string };

const MAX_CLAIMS = 128;
const MAX_REVISIONS = 256;
const MAX_REFERENCES = 1024;
const MAX_FIELD = 4096;
export const MAX_VIEW_BYTES = 1024 * 1024;
const viewHeaderSuffix = "; semantic review unreviewed. Dates and origins are caller supplied.\n";
export const VERIFIED_VIEW_HEADER = "Mechanical integrity: verified" + viewHeaderSuffix;
const isArray = (value: unknown): value is readonly unknown[] => Array.isArray(value);
const text = (value: string): boolean => typeof value === "string" && value.length > 0 && value.length <= MAX_FIELD;
const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
export const isEvidenceDate = (value: string | null): boolean => {
  if (value === null) return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
};
// Encode all untrusted punctuation and non-ASCII as literal escapes. Output is
// inert plain text even if a consumer mistakenly inserts it into HTML/Markdown.
const safe = (value: string): string => '"' + value.replace(/[^A-Za-z0-9 .,;:-]/g, ch => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0")) + '"';
const showDate = (value: string | null): string => value ?? "unknown";
const isCaptureInstant = (value: string): boolean => {
  if (typeof value !== "string" || !/^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString() === value;
};
const fail = (reason: string): RenderResult => ({ ok: false, reason });

/** A deterministic view only; neither records nor semantic judgments are created. */
export function renderEvidence(input: RenderInput): RenderResult {
  if (!input || !input.verification || !isArray(input.claims) || !isArray(input.revisions)) return fail("invalid-input");
  if (input.claims.length > MAX_CLAIMS || input.revisions.length > MAX_REVISIONS) return fail("limit");
  const claims = new Map<string, ClaimDescription>();
  for (const claim of input.claims) {
    if (!claim || !text(claim.id) || !text(claim.text) || !isEvidenceDate(claim.eventDate)) return fail("invalid-claim");
    if (claims.has(claim.id)) return fail("duplicate-claim");
    claims.set(claim.id, { ...claim });
  }
  const revisions = new Map<string, RevisionDates>();
  for (const revision of input.revisions) {
    if (!revision || !text(revision.revisionId) || !isEvidenceDate(revision.publicationDate) || !isEvidenceDate(revision.retrievalDate)) return fail("invalid-revision-dates");
    if (revisions.has(revision.revisionId)) return fail("duplicate-revision");
    revisions.set(revision.revisionId, { ...revision });
  }
  const verified = new Map<string, VerifiedClaim>();
  let count = 0;
  if (input.verification.ok) {
    if (input.verification.mechanicalIntegrity !== "verified" || !isArray(input.verification.claims)) return fail("invalid-verification");
    for (const claim of input.verification.claims) {
      if (!claim || !text(claim.id) || claim.semanticReview !== "unreviewed" || !isArray(claim.references) || claim.references.length === 0 || !claims.has(claim.id) || verified.has(claim.id)) return fail("invalid-verification");
      count += claim.references.length;
      if (count > MAX_REFERENCES) return fail("limit");
      verified.set(claim.id, claim);
    }
    if (verified.size !== claims.size) return fail("missing-claim-verification");
  } else if (!text(input.verification.code) || !text(input.verification.at)) return fail("invalid-verification");
  if (claims.size === 0) return fail("no-claims");

  const rows: { event: string | null; claim: string; rendered: string }[] = [];
  for (const claim of [...claims.values()].sort((a, b) => compare(a.id, b.id))) {
    const result = verified.get(claim.id);
    if (!result) {
      if (input.verification.ok) return fail("missing-claim-verification");
      rows.push({ event: claim.eventDate, claim: claim.id, rendered: `claim=${safe(claim.id)} text=${safe(claim.text)} event=${showDate(claim.eventDate)} unverified=${safe(input.verification.code + " at " + input.verification.at)}` });
      continue;
    }
    for (const ref of result.references) {
      if (!ref || !text(ref.sourceId) || !text(ref.revisionId) || !text(ref.derivativeId) || !/^[a-f0-9]{64}$/.test(ref.rawSha256) || !text(ref.origin) || !text(ref.group) || !text(ref.passage) || !/^[a-f0-9]{64}$/.test(ref.sha256) || !Number.isSafeInteger(ref.startByte) || !Number.isSafeInteger(ref.endByte) || ref.startByte < 0 || ref.startByte >= ref.endByte || (ref.relation !== "supports" && ref.relation !== "opposes")) return fail("invalid-verification");
      const dates = revisions.get(ref.revisionId);
      const copyWitness = input.copyWitnesses?.has(ref.derivativeId) ? "verified" : "unknown";
      const capture = input.captures?.get(ref.derivativeId);
      if (capture !== undefined && !isCaptureInstant(capture)) return fail("invalid-capture");
      const rendered = `claim=${safe(claim.id)} text=${safe(claim.text)} event=${showDate(claim.eventDate)} relation=${ref.relation} source=${safe(ref.sourceId)} revision=${safe(ref.revisionId)} derivative=${safe(ref.derivativeId)} raw-sha256=${ref.rawSha256} sha256=${ref.sha256} bytes=[${ref.startByte},${ref.endByte}) origin=${safe(ref.origin)} copy-group=${safe(ref.group)} copy-witness=${copyWitness} publication=${showDate(dates?.publicationDate ?? null)} retrieval=${showDate(dates?.retrievalDate ?? null)} capture=${capture ?? "unknown"} passage=${safe(ref.passage)}`;
      rows.push({ event: claim.eventDate, claim: claim.id, rendered });
    }
  }
  const header = input.verification.ok
    ? VERIFIED_VIEW_HEADER + "Copy groups are mechanical. Editorial independence remains unreviewed.\n" +
      "Publication is source-asserted. Capture records the archive's timestamp. Retrieval requires separate evidence. Event is the claim's topic date.\n"
    : "Mechanical integrity: unverified" + viewHeaderSuffix;
  const report = header + [...rows].sort((a, b) => compare(a.claim, b.claim) || compare(a.rendered, b.rendered)).map(row => row.rendered).join("\n") + "\n";
  const timeline = header + [...rows].sort((a, b) => compare(a.event ?? "9999-99-99", b.event ?? "9999-99-99") || compare(a.claim, b.claim) || compare(a.rendered, b.rendered)).map(row => row.rendered).join("\n") + "\n";
  const encoder = new TextEncoder();
  if (encoder.encode(report).length > MAX_VIEW_BYTES || encoder.encode(timeline).length > MAX_VIEW_BYTES) return fail("output-limit");
  return { ok: true, report, timeline };
}
