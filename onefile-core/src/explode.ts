import { decodeBase64 } from "./base64.ts";
import { inlinePayloadElementId, type PolyglotUnresolved } from "./polyglot.ts";
import { extractStoredEntry, readStoredArchive, type ZipCentralDirectory } from "./zip.ts";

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

async function readStoredMetadata(directory: ZipCentralDirectory): Promise<StoredMetadata> {
  const parsed: unknown = JSON.parse(textDecoder.decode(await extractStoredEntry(directory, metadataName)));
  if (typeof parsed !== "object" || parsed === null) throw new Error("Archive metadata is unreadable");
  return parsed as StoredMetadata;
}

function archiveMetadata(stored: StoredMetadata): ExplodedMetadata {
  if (typeof stored.sourceUrl !== "string" || typeof stored.capturedAtMs !== "number") {
    throw new Error("Archive metadata is unreadable");
  }
  const unresolved = Array.isArray(stored.unresolved)
    ? stored.unresolved.flatMap((entry): PolyglotUnresolved[] => {
        if (typeof entry !== "object" || entry === null) return [];
        const candidate = entry as { url?: unknown; reason?: unknown };
        return typeof candidate.url === "string" && typeof candidate.reason === "string"
          ? [{ url: candidate.url, reason: candidate.reason }]
          : [];
      })
    : [];
  return { sourceUrl: stored.sourceUrl, capturedAtMs: stored.capturedAtMs, unresolved };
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

async function filesFrom(directory: ZipCentralDirectory, stored: StoredMetadata): Promise<ExplodedFile[]> {
  const mimes = storedMimes(stored);
  const files: ExplodedFile[] = [];
  for (const entry of directory.entries.filter((candidate) => candidate.name !== metadataName)) {
    files.push({
      name: entry.name,
      mime: mimes.get(entry.name) ?? fallbackMime,
      data: await extractStoredEntry(directory, entry.name),
    });
  }
  return files;
}

function payloadOffset(stored: StoredMetadata): number {
  const offset = stored.prefixLength;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset <= 0) {
    throw new Error("Archive metadata does not record a payload offset");
  }
  return offset;
}

async function explodeAppended(fileBytes: Uint8Array): Promise<ExplodedArchive | null> {
  let directory: ZipCentralDirectory;
  try {
    directory = readStoredArchive(fileBytes);
  } catch {
    return null;
  }
  const stored = await readStoredMetadata(directory);
  const offset = payloadOffset(stored);
  const markup = textDecoder.decode(fileBytes.subarray(0, offset));
  const wrapper = wrapperOpens.find((open) => markup.endsWith(open));
  if (wrapper === undefined) throw new Error("Archive payload is not preceded by a known wrapper");
  return {
    html: textEncoder.encode(stripRuntime(markup.slice(0, -wrapper.length))),
    files: await filesFrom(directory, stored),
    metadata: archiveMetadata(stored),
  };
}

async function explodeInline(fileBytes: Uint8Array): Promise<ExplodedArchive> {
  const text = textDecoder.decode(fileBytes),
    pattern = new RegExp(
      `<script id="${inlinePayloadElementId}" type="application/base64">([\\s\\S]*?)<\\/script>`,
    ),
    match = pattern.exec(text);
  if (!match) throw new Error("Archive holds neither an appended ZIP nor an inline payload");
  const directory = readStoredArchive(decodeBase64(match[1] ?? "")),
    stored = await readStoredMetadata(directory);
  return {
    html: textEncoder.encode(
      stripRuntime(text.slice(0, match.index) + text.slice(match.index + match[0].length)),
    ),
    files: await filesFrom(directory, stored),
    metadata: archiveMetadata(stored),
  };
}

export async function explodeArchive(fileBytes: Uint8Array): Promise<ExplodedArchive> {
  return (await explodeAppended(fileBytes)) ?? explodeInline(fileBytes);
}
