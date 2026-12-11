/** Inert inputs only. Origins are caller-provided labels, not verified provenance. */
export type EvidenceSource = {
  sourceId: string;
  revisionId: string;
  origin: string;
  sha256: string;
  bytes: Uint8Array;
};
export type EvidenceReference = {
  sourceId: string;
  revisionId: string;
  sha256: string;
  startByte: number;
  endByte: number;
  passage: string;
  relation: "supports" | "opposes";
};
export type EvidenceClaim = { id: string; references: readonly EvidenceReference[] };
export type EvidenceInput = { sources: readonly EvidenceSource[]; claims: readonly EvidenceClaim[] };
export type VerifiedClaim = {
  id: string;
  semanticReview: "unreviewed";
  references: readonly (EvidenceReference & { origin: string; group: string })[];
  distinctGroups: number;
  supportingGroups: number;
  opposingGroups: number;
};
export type EvidenceResult =
  | { ok: true; mechanicalIntegrity: "verified"; claims: readonly VerifiedClaim[] }
  | { ok: false; code: string; at: string };

export const EVIDENCE_LIMITS = { sources: 256, claims: 128, references: 1024, sourceBytes: 4 * 1024 * 1024, totalBytes: 16 * 1024 * 1024, text: 4096 } as const;
const isArray = (value: unknown): value is readonly unknown[] => Array.isArray(value);
const hashPattern = /^[a-f0-9]{64}$/;
const validLabel = (value: string): boolean => typeof value === "string" && value.length > 0 && value.length <= EVIDENCE_LIMITS.text && value.trim() === value;
const fail = (code: string, at: string): EvidenceResult => ({ ok: false, code, at });

/** sha256 must synchronously return a lowercase hex SHA-256 digest for the supplied bytes.
 * The caller must supply a correct digest implementation; this function cannot attest it.
 * Groups conservatively collapse same-source, same-origin and identical-content revisions transitively;
 * distinct groups do not prove editorial independence or support for a claim.
 */
export function verifyEvidence(input: EvidenceInput, sha256: (bytes: Uint8Array) => string): EvidenceResult {
  if (!input || !isArray(input.sources) || !isArray(input.claims) || typeof sha256 !== "function") return fail("invalid-input", "input");
  if (input.sources.length > EVIDENCE_LIMITS.sources || input.claims.length > EVIDENCE_LIMITS.claims) return fail("limit", "input");
  if (input.claims.length === 0) return fail("no-claims", "claims");
  const sources = new Map<string, { source: EvidenceSource; bytes: Uint8Array }>();
  let totalBytes = 0;
  for (const source of input.sources) {
    if (!source || !validLabel(source.sourceId) || !validLabel(source.revisionId) || !validLabel(source.origin) || typeof source.sha256 !== "string" || !hashPattern.test(source.sha256) || !(source.bytes instanceof Uint8Array)) return fail("invalid-source", "sources");
    if (sources.has(source.revisionId)) return fail("duplicate-revision", source.revisionId);
    totalBytes += source.bytes.byteLength;
    if (source.bytes.byteLength > EVIDENCE_LIMITS.sourceBytes || totalBytes > EVIDENCE_LIMITS.totalBytes) return fail("limit", source.revisionId);
    sources.set(source.revisionId, { source: { sourceId: source.sourceId, revisionId: source.revisionId, origin: source.origin, sha256: source.sha256, bytes: new Uint8Array() }, bytes: Uint8Array.from(source.bytes) });
  }
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const [id, entry] of sources) {
    try {
      if (sha256(Uint8Array.from(entry.bytes)) !== entry.source.sha256) return fail("digest-mismatch", id);
      decoder.decode(entry.bytes);
    } catch { return fail("source-verification-failed", id); }
  }
  const parents = new Map<string, string>();
  for (const id of sources.keys()) parents.set(id, id);
  const root = (id: string): string => {
    let current = id;
    while (parents.get(current) !== current) current = parents.get(current)!;
    return current;
  };
  const seenSources = new Map<string, string>();
  const seenOrigins = new Map<string, string>();
  const seenDigests = new Map<string, string>();
  for (const [id, { source }] of sources) {
    for (const [map, key] of [[seenSources, source.sourceId], [seenOrigins, source.origin], [seenDigests, source.sha256]] as const) {
      const other = map.get(key);
      if (other !== undefined) parents.set(root(id), root(other));
      else map.set(key, id);
    }
  }
  const claimIds = new Set<string>();
  const claims: VerifiedClaim[] = [];
  let referenceCount = 0;
  for (const claim of input.claims) {
    if (!claim || !validLabel(claim.id) || !isArray(claim.references)) return fail("invalid-claim", "claims");
    if (claimIds.has(claim.id)) return fail("duplicate-claim", claim.id);
    claimIds.add(claim.id);
    if (claim.references.length === 0) return fail("unlinked-claim", claim.id);
    referenceCount += claim.references.length;
    if (referenceCount > EVIDENCE_LIMITS.references) return fail("limit", claim.id);
    const references: (EvidenceReference & { origin: string; group: string })[] = [];
    const all = new Set<string>(), supporting = new Set<string>(), opposing = new Set<string>();
    for (const ref of claim.references) {
      if (!ref || !validLabel(ref.sourceId) || !validLabel(ref.revisionId) || typeof ref.sha256 !== "string" || !hashPattern.test(ref.sha256) || (ref.relation !== "supports" && ref.relation !== "opposes") || typeof ref.passage !== "string" || ref.passage.length === 0 || ref.passage.length > EVIDENCE_LIMITS.text) return fail("invalid-reference", claim.id);
      const entry = sources.get(ref.revisionId);
      if (!entry) return fail("unknown-revision", ref.revisionId);
      if (entry.source.sourceId !== ref.sourceId) return fail("source-revision-mismatch", ref.revisionId);
      if (ref.sha256 !== entry.source.sha256) return fail("stale-reference", ref.sourceId);
      if (!Number.isSafeInteger(ref.startByte) || !Number.isSafeInteger(ref.endByte) || ref.startByte < 0 || ref.startByte >= ref.endByte || ref.endByte > entry.bytes.length) return fail("invalid-range", ref.sourceId);
      try {
        if (decoder.decode(entry.bytes.subarray(ref.startByte, ref.endByte)) !== ref.passage) return fail("passage-mismatch", ref.sourceId);
      } catch { return fail("invalid-utf8-range", ref.sourceId); }
      const group = root(ref.revisionId);
      all.add(group);
      (ref.relation === "supports" ? supporting : opposing).add(group);
      references.push({ ...ref, origin: entry.source.origin, group });
    }
    claims.push({ id: claim.id, semanticReview: "unreviewed", references, distinctGroups: all.size, supportingGroups: supporting.size, opposingGroups: opposing.size });
  }
  return { ok: true, mechanicalIntegrity: "verified", claims };
}
