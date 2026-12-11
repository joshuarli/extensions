import { inspectOnefileArchive, type ExplodedFile, type OnefileReadLimits } from "../../onefile-core/src/explode.ts";
import type { ArchiveLayout, PolyglotUnresolved } from "../../onefile-core/src/polyglot.ts";
import { ArchiveLimitError } from "../../onefile-core/src/zip.ts";
import { EVIDENCE_DERIVATIVE_LIMITS } from "./evidence-derivative.ts";

export const MAX_ONEFILE_ARCHIVE_BYTES = 8 * 1024 * 1024;
const archiveLimits: OnefileReadLimits = {
  maxEntries: 1024,
  maxStoredBytes: MAX_ONEFILE_ARCHIVE_BYTES,
  maxMetadataBytes: 512 * 1024,
};

export interface IngestedOnefileArchive {
  /** An owned copy of the original archive, including any active content. */
  archiveBytes: Uint8Array;
  layout: ArchiveLayout;
  provenance: {
    requestedUrl: string | null;
    finalUrl: string;
    capturedAtMs: number;
  };
  /** Stored media with archive-declared names and MIME types, and exact entry bytes. */
  localizedMedia: ExplodedFile[];
  /** Null means the archive did not record this metadata. */
  deferredResources: PolyglotUnresolved[] | null;
}

export type OnefileIngestionResult =
  | { ok: true; value: IngestedOnefileArchive }
  | { ok: false; kind: "missing-artifact" | "malformed-artifact" | "invalid-requested-url" | "archive-limit"; message: string };

/**
 * Ingest bytes read by the caller. Undefined means no artifact was acquired.
 * Onefile records the saved tab URL. Only the caller can supply the original request URL.
 * Deferred resources are the recorded capture failures and are never fetched here.
 * The returned bytes are evidence and may contain executable or remotely linked content.
 */
export function ingestOnefileArchive(bytes: Uint8Array | undefined, requestedUrl?: string): OnefileIngestionResult {
  if (bytes === undefined) {
    return { ok: false, kind: "missing-artifact", message: "No Onefile archive was supplied" };
  }
  if (bytes.byteLength > MAX_ONEFILE_ARCHIVE_BYTES) {
    return { ok: false, kind: "archive-limit", message: "Onefile exceeds the input byte limit" };
  }
  if (requestedUrl !== undefined && !URL.canParse(requestedUrl)) {
    return { ok: false, kind: "invalid-requested-url", message: "Requested URL must be absolute" };
  }

  try {
    const archiveBytes = Uint8Array.from(bytes);
    const { files, layout, metadata: { sourceUrl, capturedAtMs, unresolved } } = inspectOnefileArchive(archiveBytes, archiveLimits);
    if (!URL.canParse(sourceUrl)) throw new Error("Onefile source URL must be absolute");
    if (!Number.isSafeInteger(capturedAtMs) || !Number.isFinite(new Date(capturedAtMs).getTime())) {
      throw new Error("Onefile capture timestamp is invalid");
    }

    const media = files.filter(({ name, mime }) => name.startsWith("resources/") && /^(?:image|audio|video)\//iu.test(mime));
    if (media.length > EVIDENCE_DERIVATIVE_LIMITS.archiveMedia) {
      throw new ArchiveLimitError("Onefile media count exceeds the archive limit");
    }
    for (const { name } of media) {
      if (name.includes("\\") || name.includes("\0") ||
          name.split("/").some((part) => part === "" || part === "." || part === "..")) {
        throw new Error("Onefile archive has an invalid localized media name");
      }
    }
    const retained = new Set(media);
    for (const file of files) {
      if (!retained.has(file)) file.verify();
    }
    const localizedMedia = media.map(({ name, mime, read }) => ({ name, mime, data: read() }));

    return {
      ok: true,
      value: {
        archiveBytes,
        layout,
        provenance: { requestedUrl: requestedUrl ?? null, finalUrl: sourceUrl, capturedAtMs },
        localizedMedia,
        deferredResources: unresolved,
      },
    };
  } catch (error) {
    return {
      ok: false,
      kind: error instanceof ArchiveLimitError ? "archive-limit" : "malformed-artifact",
      message: error instanceof Error ? error.message : "Could not read the Onefile archive",
    };
  }
}
