import { decodeBase64 } from "./base64.ts";
import { inlinePayloadElementId } from "./polyglot.ts";
import { extractStoredEntry, readStoredArchive, type ZipCentralDirectory } from "./zip.ts";

export interface ExplodedFile {
  name: string;
  data: Uint8Array;
}

export interface ExplodedArchive {
  html: Uint8Array;
  files: ExplodedFile[];
}

const textEncoder = new TextEncoder(),
  textDecoder = new TextDecoder("utf-8"),
  metadataName = "metadata.json",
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

function stripRuntime(html: string): string {
  let result = html;
  for (const pattern of runtimePatterns) result = result.replace(pattern, "");
  return result;
}

function filesFrom(directory: ZipCentralDirectory): ExplodedFile[] {
  return directory.entries
    .filter((entry) => entry.name !== metadataName)
    .map((entry) => ({ name: entry.name, data: extractStoredEntry(directory, entry.name) }));
}

function payloadOffset(directory: ZipCentralDirectory): number {
  const metadata: unknown = JSON.parse(textDecoder.decode(extractStoredEntry(directory, metadataName))),
    offset =
      typeof metadata === "object" && metadata !== null && "prefixLength" in metadata
        ? (metadata as { prefixLength?: unknown }).prefixLength
        : undefined;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset <= 0) {
    throw new Error("Archive metadata does not record a payload offset");
  }
  return offset;
}

function explodeAppended(fileBytes: Uint8Array): ExplodedArchive | null {
  let directory: ZipCentralDirectory;
  try {
    directory = readStoredArchive(fileBytes);
  } catch {
    return null;
  }
  const offset = payloadOffset(directory),
    markup = textDecoder.decode(fileBytes.subarray(0, offset)),
    wrapper = wrapperOpens.find((open) => markup.endsWith(open));
  if (wrapper === undefined) throw new Error("Archive payload is not preceded by a known wrapper");
  return {
    html: textEncoder.encode(stripRuntime(markup.slice(0, -wrapper.length))),
    files: filesFrom(directory),
  };
}

function explodeInline(fileBytes: Uint8Array): ExplodedArchive {
  const text = textDecoder.decode(fileBytes),
    pattern = new RegExp(
      `<script id="${inlinePayloadElementId}" type="application/base64">([\\s\\S]*?)<\\/script>`,
    ),
    match = pattern.exec(text);
  if (!match) throw new Error("Archive holds neither an appended ZIP nor an inline payload");
  return {
    html: textEncoder.encode(
      stripRuntime(text.slice(0, match.index) + text.slice(match.index + match[0].length)),
    ),
    files: filesFrom(readStoredArchive(decodeBase64(match[1] ?? ""))),
  };
}

export function explodeArchive(fileBytes: Uint8Array): ExplodedArchive {
  return explodeAppended(fileBytes) ?? explodeInline(fileBytes);
}
