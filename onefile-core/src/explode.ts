import { decodeBase64 } from "./base64.ts";
import { inlinePayloadElementId, type ArchiveLayout, type PolyglotUnresolved } from "./polyglot.ts";
import {
  ArchiveLimitError, readStoredArchive, storedEntryView, StoredArchiveNotFoundError,
  type StoredArchiveLimits, type ZipCentralDirectory, type ZipEntry,
} from "./zip.ts";

export interface ExplodedFile {
  name: string;
  mime: string;
  data: Uint8Array;
}

export interface ExplodedMetadata {
  sourceUrl: string;
  capturedAtMs: number;
  unresolved: PolyglotUnresolved[];
}

export interface ExplodedArchive {
  html: Uint8Array;
  files: ExplodedFile[];
  metadata: ExplodedMetadata;
}

export interface OnefileReadLimits extends StoredArchiveLimits {
  maxMetadataBytes: number;
}

interface InspectedArchive {
  layout: ArchiveLayout;
  html(): Uint8Array;
  files: (Omit<ExplodedFile, "data"> & { read(): Uint8Array; verify(): void })[];
  metadata: Omit<ExplodedMetadata, "unresolved"> & { unresolved: PolyglotUnresolved[] | null };
}

const textEncoder = new TextEncoder(),
  textDecoder = new TextDecoder("utf-8"),
  metadataName = "metadata.json",
  fallbackMime = "application/octet-stream",
  wrapperOpens = [
    "<!--",
    '<script type="onefile-data">',
    '<style type="onefile-data">',
    "<noframes>",
    "<noembed>",
    "<iframe>",
  ],
  runtimePatterns = [
    /<div id="onefile-banner" hidden="hidden"><\/div>/g,
    /<script id="onefile-loader">[\s\S]*?<\/script>/g,
    /<script id="onefile-metadata" type="application\/json">[\s\S]*?<\/script>/g,
  ];
const maxWrapperLength = Math.max(...wrapperOpens.map((open) => open.length));

interface StoredMetadata {
  sourceUrl?: unknown;
  capturedAtMs?: unknown;
  unresolved?: unknown;
  prefixLength?: unknown;
  entries?: unknown;
}

function stripRuntime(html: string): string {
  let result = html;
  for (const pattern of runtimePatterns) result = result.replace(pattern, "");
  return result;
}

function readStoredMetadata(directory: ZipCentralDirectory, member: ZipEntry, limits?: OnefileReadLimits): StoredMetadata {
  if (limits && member.uncompressedSize > limits.maxMetadataBytes) {
    throw new ArchiveLimitError("Onefile metadata exceeds the archive limit");
  }
  const parsed: unknown = JSON.parse(textDecoder.decode(storedEntryView(directory, member)));
  if (typeof parsed !== "object" || parsed === null) throw new Error("Archive metadata is unreadable");
  return parsed as StoredMetadata;
}

function archiveMetadata(stored: StoredMetadata): InspectedArchive["metadata"] {
  if (typeof stored.sourceUrl !== "string" || typeof stored.capturedAtMs !== "number") {
    throw new Error("Archive metadata is unreadable");
  }
  const { sourceUrl, capturedAtMs } = stored;
  if (stored.unresolved === undefined) return { sourceUrl, capturedAtMs, unresolved: null };
  if (!Array.isArray(stored.unresolved)) throw new Error("Onefile unresolved-resource metadata is invalid");
  const unresolved = stored.unresolved.map((entry: unknown) => {
    if (typeof entry !== "object" || entry === null || !("url" in entry) || !("reason" in entry)
      || typeof entry.url !== "string" || typeof entry.reason !== "string") {
      throw new Error("Onefile unresolved-resource metadata contains an invalid record");
    }
    return { url: entry.url, reason: entry.reason };
  });
  return { sourceUrl, capturedAtMs, unresolved };
}

function storedMimes(stored: StoredMetadata): Map<string, string> {
  const mimes = new Map<string, string>();
  if (!Array.isArray(stored.entries)) return mimes;
  for (const entry of stored.entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const candidate = entry as { name?: unknown; mime?: unknown };
    if (typeof candidate.name === "string" && typeof candidate.mime === "string") {
      mimes.set(candidate.name, candidate.mime);
    }
  }
  return mimes;
}

function inspectDirectory(directory: ZipCentralDirectory, limits?: OnefileReadLimits) {
  const byName = new Map<string, ZipEntry>();
  for (const entry of directory.entries) {
    if (byName.has(entry.name)) throw new Error("Onefile archive has duplicate entry names");
    byName.set(entry.name, entry);
  }
  const member = byName.get(metadataName);
  if (member === undefined) throw new Error("Onefile archive has no metadata entry");
  const stored = readStoredMetadata(directory, member, limits);
  const metadata = archiveMetadata(stored);
  const mimes = storedMimes(stored);
  byName.delete(metadataName);
  const files = [...byName.values()]
    .map((entry) => ({
      name: entry.name,
      mime: mimes.get(entry.name) ?? fallbackMime,
      read: () => storedEntryView(directory, entry).slice(),
      verify: () => { storedEntryView(directory, entry); },
    }));
  return { stored, metadata, files };
}

function payloadOffset(stored: StoredMetadata): number {
  const offset = stored.prefixLength;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset <= 0) {
    throw new Error("Archive metadata does not record a payload offset");
  }
  return offset;
}

/** Read the directory and archive metadata before copying any resource. Keep the input bytes stable until reads finish. */
export function inspectOnefileArchive(fileBytes: Uint8Array, limits?: OnefileReadLimits): InspectedArchive {
  let directory: ZipCentralDirectory | undefined;
  try {
    directory = readStoredArchive(fileBytes, limits);
  } catch (error) {
    if (!(error instanceof StoredArchiveNotFoundError)) throw error;
  }

  if (directory !== undefined) {
    const { stored, files, metadata } = inspectDirectory(directory, limits);
    const offset = payloadOffset(stored);
    const suffix = textDecoder.decode(fileBytes.subarray(Math.max(0, offset - maxWrapperLength), offset));
    const wrapper = offset <= directory.centralStart ? wrapperOpens.find((open) => suffix.endsWith(open)) : undefined;
    if (wrapper === undefined) throw new Error("Archive payload is not preceded by a known wrapper");
    return { layout: "appended", files, metadata,
      html: () => textEncoder.encode(stripRuntime(textDecoder.decode(fileBytes.subarray(0, offset - wrapper.length)))) };
  }

  const text = textDecoder.decode(fileBytes);
  const marker = `<script id="${inlinePayloadElementId}" type="application/base64">`;
  const start = text.indexOf(marker);
  const end = start < 0 ? -1 : text.indexOf("</script>", start + marker.length);
  if (end < 0) throw new Error("Archive holds neither an appended ZIP nor an inline payload");
  const inline = readStoredArchive(decodeBase64(text.slice(start + marker.length, end)), limits);
  const { files, metadata } = inspectDirectory(inline, limits);
  return {
    layout: "inline", files, metadata,
    html: () => textEncoder.encode(
      stripRuntime(text.slice(0, start) + text.slice(end + "</script>".length)),
    ),
  };
}

export function explodeArchive(fileBytes: Uint8Array): ExplodedArchive {
  const checked = inspectOnefileArchive(fileBytes);
  return {
    html: checked.html(),
    files: checked.files.map(({ name, mime, read }) => ({ name, mime, data: read() })),
    // Keep the explode/repack metadata shape. Evidence ingestion uses the nullable inspection result.
    metadata: { ...checked.metadata, unresolved: checked.metadata.unresolved ?? [] },
  };
}
