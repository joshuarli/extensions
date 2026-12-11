import { explodeArchive, type ExplodedFile } from "../../onefile-core/src/explode.ts";
import type { PolyglotUnresolved } from "../../onefile-core/src/polyglot.ts";

export interface IngestedOnefileArchive {
  /** An owned copy of the original archive, including any active content. */
  archiveBytes: Uint8Array;
  provenance: {
    requestedUrl: string | null;
    finalUrl: string;
    capturedAtMs: number;
  };
  /** Stored media with archive-declared names and MIME types, and exact entry bytes. */
  localizedMedia: ExplodedFile[];
  deferredResources: PolyglotUnresolved[];
}

export type OnefileIngestionResult =
  | { ok: true; value: IngestedOnefileArchive }
  | { ok: false; kind: "missing-artifact" | "malformed-artifact" | "invalid-requested-url"; message: string };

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
  if (requestedUrl !== undefined && !URL.canParse(requestedUrl)) {
    return { ok: false, kind: "invalid-requested-url", message: "Requested URL must be absolute" };
  }

  try {
    const archiveBytes = Uint8Array.from(bytes);
    const { files, metadata: { sourceUrl, capturedAtMs, unresolved } } = explodeArchive(archiveBytes);
    if (!URL.canParse(sourceUrl)) throw new Error("Onefile source URL must be absolute");
    if (!Number.isSafeInteger(capturedAtMs) || !Number.isFinite(new Date(capturedAtMs).getTime())) {
      throw new Error("Onefile capture timestamp is invalid");
    }

    const localizedMedia: ExplodedFile[] = [];
    const entryNames = new Set<string>();
    for (const file of files) {
      if (entryNames.has(file.name)) throw new Error("Onefile archive has duplicate entry names");
      entryNames.add(file.name);
      if (file.name.startsWith("resources/") && /^(?:image|audio|video)\//iu.test(file.mime)) {
        if (file.name.includes("\\") || file.name.includes("\0") ||
            file.name.split("/").some((part) => part === "" || part === "." || part === "..")) {
          throw new Error("Onefile archive has an invalid localized media name");
        }
        localizedMedia.push(file);
      }
    }

    return {
      ok: true,
      value: {
        archiveBytes,
        provenance: { requestedUrl: requestedUrl ?? null, finalUrl: sourceUrl, capturedAtMs },
        localizedMedia,
        deferredResources: unresolved,
      },
    };
  } catch (error) {
    return {
      ok: false,
      kind: "malformed-artifact",
      message: error instanceof Error ? error.message : "Could not read the Onefile archive",
    };
  }
}
