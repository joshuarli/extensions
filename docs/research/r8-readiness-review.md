# R8 pre-integration readiness: bounded source review

Reviewed merged campaign `9a1ec6a7d15554931cd1ebbcb37186ed1327af7e`,
Onefile candidate `0352245d05ea07fc6cb57e97ce64fe3c4f6acd8d`, derivative
index candidate `279ce027b51466ec9ae9b6a1e1c8496aa89131fa`, PDF candidate
`9058175e9aa557ab74309a36449f1379e5c9881e`, and R6 view candidate
`5f4062c15f0f2da64b1b849037fffd1c00f5192c`. This is source inspection,
not an exploit reproduction, live capture, runtime test, or R8 pass. The
known R4 false-empty cache and browser/PDF qualification limits remain open
and are not repeated below. R6's canonical-record adapter and transport
integration remain pending.

## 1. URL secrets can enter packet provenance and a derivative

At `9a1ec6a`, [`ingestOnefileArchive`](../../research-acquire/src/onefile-ingestion.ts#L27)
requires requested and saved URLs only to be absolute, then returns both
unchanged. [`buildEvidenceDerivative`](../../research-acquire/src/evidence-derivative.ts#L145)
includes both in its returned provenance and rendered text; its Markdown
escaping prevents active syntax but does not redact values. Separately,
[`sourceUrl`](../../research-core/src/store/source-revisions.ts#L50) rejects
userinfo but preserves query parameters before recording the URL in canonical
revision metadata. The search candidate filter rejects several credential
parameter names, but imported Onefile metadata and redirects are distinct
inputs, not proven to pass through that filter. Sensitive query data or
userinfo in those inputs could therefore be persisted or displayed. This is a
source-level risk; no secret-bearing artifact was used in this review.

**Small gate:** use ordinary synthetic URLs with placeholder credential fields
at requested, saved and source-record boundaries. Show safe non-secret URLs
still round-trip, while sensitive values are rejected before publication or
are removed from every public provenance/report field under an explicit policy.
Do not claim escaped Markdown is redaction. Handle original archive bytes under
the separate archive privacy policy rather than silently changing evidence.

## 2. Resource limits are applied after archive expansion

[`extractOnefileEvidence`](../../research-acquire/src/onefile-evidence.ts#L37)
limits input to 8 MiB but calls ingestion before checking its 512-media limit.
[`explodeArchive`](../../onefile-core/src/explode.ts#L90) materializes every
entry first, and `filesFrom` calls `extractStoredEntry` by name for each entry.
The latter [linearly searches the directory and copies each entry](../../onefile-core/src/zip.ts#L195);
the ZIP reader accepts an entry count from the archive. Consequently the input
byte cap and later selected-media cap do not themselves bound entry count,
aggregate materialization or the quadratic lookup work. Standalone ingestion
also has no local input size limit. This is a static complexity finding, not a
measured denial of service.

**Small gate:** generate a benign stored archive with many small unique entries
in a temporary fixture; assert a documented entry/aggregate-work budget is
applied before per-entry materialization and before the executor is called.
Keep a small valid archive positive control and confirm an over-budget archive
returns a bounded failure. Use deterministic counters rather than a timing or
memory stress test.

## 3. Missing or malformed unresolved-resource metadata becomes zero

[`archiveMetadata`](../../onefile-core/src/explode.ts#L61) turns an absent or
non-array `unresolved` value into `[]` and silently drops malformed entries.
Ingestion forwards that array, and the [evidence derivative](../../research-acquire/src/evidence-derivative.ts#L185)
uses its length as `unresolvedAtCapture`. A malformed or incomplete record can
therefore appear to have zero known unresolved resources, rather than unknown
capture completeness. This does not establish that the underlying page was
complete, and it is distinct from the known search-index omission.

**Small gate:** ordinary fixture metadata with a valid empty list, a missing
list, a non-list and a list containing an invalid record must remain
distinguishable. Require malformed metadata to fail closed or propagate an
explicit unknown/incomplete status through the derivative; confirm a valid
empty list still means zero recorded failures and a valid nonempty list keeps
its count.
