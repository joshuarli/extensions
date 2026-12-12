import { Schema } from "effect";
import { OnefileToolPinError, withPinnedCliExecutor } from "../../research-acquire/src/defuddle-cli.ts";
import { extractOnefileEvidence, MAX_DEFUDDLE_ARCHIVE_BYTES } from "../../research-acquire/src/onefile-evidence.ts";
import { provenanceUrl } from "../../lib/research-provenance.ts";
import { candidateUrl } from "../../research-search/src/url.ts";
import { hostImportSchema, importHostSearch, type SearchResult } from "../../research-search/src/search.ts";
import { CaptureReceipt, writeCaptureReceipt } from "./content-copy.ts";
import { OfflineError, invalidInput, readRecord, sha256, writeRecord } from "./offline-records.ts";
import { archiveSourceDerivative, archiveSourceRevision, derivativeSchema, readBounded, revisionSchema, sourceDirectory } from "./store/source-revisions.ts";

export const IngestResult = Schema.Struct({ revision: revisionSchema, derivative: derivativeSchema, capture: CaptureReceipt });

export async function ingestOffline(directory: string, archive: string, requestedUrl?: string): Promise<typeof IngestResult.Type> {
  if (requestedUrl !== undefined && provenanceUrl(requestedUrl) === undefined) {
    invalidInput("Use an HTTP(S) provenance URL without credentials.");
  }
  await sourceDirectory(directory);
  const { extracted, version } = await withPinnedCliExecutor({
    defuddle: { path: process.env["RESEARCH_DEFUDDLE"] ?? "", sha256: process.env["RESEARCH_DEFUDDLE_SHA256"] ?? "" },
    pandoc: { path: process.env["RESEARCH_PANDOC"] ?? "", sha256: process.env["RESEARCH_PANDOC_SHA256"] ?? "" },
  }, async (execute, version) => {
    const bytes = await readBounded(archive, MAX_DEFUDDLE_ARCHIVE_BYTES).catch(() => {
      throw new OfflineError({ kind: "execution", code: "artifact-invalid",
        message: "Supply a bounded regular Onefile archive." });
    });
    const extracted = await extractOnefileEvidence(bytes ?? undefined, {
      ...(requestedUrl === undefined ? {} : { requestedUrl }),
      execute,
    }).catch((error: unknown) => {
      if (error instanceof OnefileToolPinError) throw error;
      throw new OfflineError({ kind: "execution", code: "artifact-invalid",
        message: "The local Onefile extraction failed. Check the archive and qualified extractor setup." });
    });
    return { extracted, version };
  }).catch((error: unknown) => {
    if (error instanceof OnefileToolPinError) {
      throw new OfflineError({ kind: "execution", code: "capability-unavailable", message: error.message });
    }
    throw error;
  });
  if (!extracted.ok) {
    throw new OfflineError({ kind: "execution", code: "artifact-invalid", message: `The local Onefile archive was rejected (${extracted.kind}).` });
  }

  const { archive: original, derivative: inert } = extracted.value;
  const canonicalText = Buffer.from(inert.markdown, "utf8");
  const revision = await archiveSourceRevision(directory, {
    sourceUrl: inert.provenance.finalUrl, bytes: original.archiveBytes,
  });
  const derivative = await archiveSourceDerivative(directory, {
    revisionId: revision.revisionId, rawSha256: revision.sha256, expectedSha256: sha256(canonicalText),
    bytes: canonicalText, extractor: { name: "defuddle-pandoc", version },
  });
  const capture = {
    version: 1 as const, ...inert.provenance, completeness: "unknown" as const,
    unresolvedAtCapture: inert.unresolvedAtCapture, deferredMedia: inert.deferredMedia.length,
  };
  await writeCaptureReceipt(directory, derivative, capture, inert.contentCopy);
  return { revision, derivative, capture };
}

const HostReceipt = Schema.Struct({ version: Schema.Literal(1), ...hostImportSchema.fields });
export const ImportResult = Schema.Struct({
  importId: hostImportSchema.fields.importId,
  query: hostImportSchema.fields.query,
  source: Schema.Literal("host-agent"),
  calls: Schema.Literal(0),
  kind: Schema.Literals(["complete", "no-results"]),
  candidates: Schema.Array(Schema.Struct({ url: Schema.String, sightings: Schema.Int })),
});

function summarizeImport(importId: string, value: SearchResult): typeof ImportResult.Type {
  if ("error" in value) invalidInput("Use bounded host results with public HTTP(S) candidate URLs and no credentials.");
  return {
    importId, query: value.history.query, source: "host-agent", calls: 0,
    kind: value.candidates.length === 0 ? "no-results" : "complete",
    candidates: value.candidates.map(({ url, sightings }) => ({ url, sightings: sightings.length })),
  };
}

export async function saveHostSearch(directory: string, input: typeof hostImportSchema.Type): Promise<typeof ImportResult.Type> {
  const results = input.results.map((result) => {
    const url = candidateUrl(result.url);
    if (url === undefined) invalidInput("Use public HTTP(S) candidate URLs without credentials.");
    return { ...result, url };
  });
  const normalized = { query: input.query.trim(), importId: input.importId, results };
  const summary = summarizeImport(input.importId, importHostSearch(normalized));
  await writeRecord(directory, "host-imports", input.importId, { version: 1, ...normalized });
  return summary;
}

export async function readHostSearch(directory: string, importId: string): Promise<typeof ImportResult.Type> {
  const stored = await readRecord(directory, "host-imports", importId, HostReceipt);
  if (stored === null) throw new OfflineError({ kind: "execution", code: "record-not-found",
    message: "Select the ID of an imported host-result batch." });
  const { version: _version, ...input } = stored;
  if (input.importId !== importId) throw new OfflineError({ kind: "execution", code: "evidence-invalid",
    message: "The stored host-result batch does not match its ID." });
  return summarizeImport(importId, importHostSearch(input));
}
