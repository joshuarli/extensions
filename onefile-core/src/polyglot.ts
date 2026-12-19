import { buildStoredZip } from "./zip.ts";
import { crc32 } from "./crc32.ts";
import { encodeBase64 } from "./base64.ts";

export interface PolyglotResource {
  name: string;
  mime: string;
  data: Uint8Array;
}

export interface PolyglotUnresolved {
  url: string;
  reason: string;
}

export interface PolyglotRequest {
  pageHtml: string;
  loaderSource: string;
  resources: PolyglotResource[];
  sourceUrl: string;
  capturedAtMs: number;
  unresolved: PolyglotUnresolved[];
}

export type ArchiveLayout = "appended" | "inline";

interface PolyglotMetadata {
  generator: string;
  sourceUrl: string;
  capturedAtMs: number;
  layout: ArchiveLayout;
  prefixLength?: number;
  entries: { name: string; mime: string; size: number; crc32: number }[];
  unresolved: PolyglotUnresolved[];
}

export interface PolyglotArchive {
  fileBytes: Uint8Array;
  prefixLength: number;
  metadata: PolyglotMetadata;
}

const textEncoder = new TextEncoder();

const bodyClosePattern = /<\/body\s*>/iu,
  htmlClosePattern = /<\/html\s*>/iu,
  headOpenPattern = /<head[^>]*>/iu,
  metadataElementId = "onefile-metadata";

export interface EmbeddedArchiveIndex {
  sourceUrl: string;
  capturedAtMs: number;
  unresolvedTotal: number;
  unresolvedSample: PolyglotUnresolved[];
  entries: { name: string; mime: string }[];
}

export function injectMetadataSlot(pageHtml: string, index: EmbeddedArchiveIndex): string {
  const jsonText = JSON.stringify(index).replace(/</g, "\\u003c"),
    slot = `<script id="${metadataElementId}" type="application/json">${jsonText}</script>`,
    headOpen = pageHtml.match(headOpenPattern);
  if (headOpen?.index !== undefined) {
    const insertAt = headOpen.index + headOpen[0].length;
    return `${pageHtml.slice(0, insertAt)}${slot}${pageHtml.slice(insertAt)}`;
  }
  return `${slot}${pageHtml}`;
}

export function injectLoaderSlot(pageHtml: string): string {
  const markers = '<div id="onefile-banner" hidden="hidden"></div><script id="onefile-loader"></script>',
    bodyClose = pageHtml.match(bodyClosePattern);
  if (bodyClose?.index !== undefined) {
    return `${pageHtml.slice(0, bodyClose.index)}${markers}${pageHtml.slice(bodyClose.index)}`;
  }
  const htmlClose = pageHtml.match(htmlClosePattern);
  if (htmlClose?.index !== undefined) {
    return `${pageHtml.slice(0, htmlClose.index)}${markers}${pageHtml.slice(htmlClose.index)}`;
  }
  return `${pageHtml}${markers}`;
}

export function fillLoaderSlot(slottableHtml: string, loaderSource: string): string {
  return slottableHtml.replace(
    '<script id="onefile-loader"></script>',
    () => `<script id="onefile-loader">\n${loaderSource}\n</script>`,
  );
}

export interface ZipWrapper {
  open: string;
  close: string;
}

const zipWrappers: { open: string; close: string; forbidden: string[] }[] = [
  { open: "<!--", close: "-->", forbidden: ["<!--", "-->", "--!>"] },
  { open: '<script type="onefile-data">', close: "</script>", forbidden: ["</script"] },
  { open: '<style type="onefile-data">', close: "</style>", forbidden: ["</style"] },
  { open: "<noframes>", close: "</noframes>", forbidden: ["</noframes"] },
  { open: "<noembed>", close: "</noembed>", forbidden: ["</noembed"] },
  { open: "<iframe>", close: "</iframe>", forbidden: ["</iframe"] },
];

export function containsAsciiInsensitive(haystack: Uint8Array, needle: string): boolean {
  const folded = needle.toLowerCase();
  outer: for (let index = 0; index + needle.length <= haystack.length; index++) {
    for (let offset = 0; offset < needle.length; offset++) {
      if (String.fromCharCode(haystack[index + offset] ?? 0).toLowerCase() !== folded[offset]) {
        continue outer;
      }
    }
    return true;
  }
  return false;
}

export function selectZipWrapper(zipBytes: Uint8Array): ZipWrapper | null {
  for (const wrapper of zipWrappers) {
    if (wrapper.forbidden.every((pattern) => !containsAsciiInsensitive(zipBytes, pattern))) {
      return { open: wrapper.open, close: wrapper.close };
    }
  }
  return null;
}

export const inlinePayloadElementId = "onefile-payload";

function resourceEntries(request: PolyglotRequest): { name: string; mime: string; size: number; crc32: number }[] {
  return request.resources.map((resource) => ({
    name: resource.name,
    mime: resource.mime,
    size: resource.data.length,
    crc32: crc32(resource.data),
  }));
}

function embeddedIndex(request: PolyglotRequest): EmbeddedArchiveIndex {
  return {
    sourceUrl: request.sourceUrl,
    capturedAtMs: request.capturedAtMs,
    unresolvedTotal: request.unresolved.length,
    unresolvedSample: request.unresolved.slice(0, 25),
    entries: request.resources.map((resource) => ({ name: resource.name, mime: resource.mime })),
  };
}

function archiveMetadata(
  request: PolyglotRequest,
  layout: ArchiveLayout,
): Omit<PolyglotMetadata, "prefixLength"> {
  return {
    generator: "extension-onefile",
    sourceUrl: request.sourceUrl,
    capturedAtMs: request.capturedAtMs,
    layout,
    entries: resourceEntries(request),
    unresolved: request.unresolved,
  };
}

export async function buildPolyglot(request: PolyglotRequest): Promise<PolyglotArchive> {
  const baseMetadata = archiveMetadata(request, "appended"),
    resourceFiles = request.resources.map((resource) => ({
      name: resource.name,
      data: resource.data,
      modifiedMs: request.capturedAtMs,
      mime: resource.mime,
    })),
    pageWithSlots = fillLoaderSlot(
      injectMetadataSlot(injectLoaderSlot(request.pageHtml), embeddedIndex(request)),
      request.loaderSource,
    );
  for (const wrapper of zipWrappers) {
    const prefixBytes = textEncoder.encode(`${pageWithSlots}${wrapper.open}`),
      prefixLength = prefixBytes.length,
      metadataBytes = textEncoder.encode(JSON.stringify({ ...baseMetadata, prefixLength })),
      zipBytes = await buildStoredZip({
        files: [...resourceFiles, { name: "metadata.json", data: metadataBytes, modifiedMs: request.capturedAtMs, mime: "application/json" }],
        archiveStartOffset: prefixLength,
      });
    if (wrapper.forbidden.every((pattern) => !containsAsciiInsensitive(zipBytes, pattern))) {
      const withPrefix = new Uint8Array(prefixBytes.length + zipBytes.length);
      withPrefix.set(prefixBytes, 0);
      withPrefix.set(zipBytes, prefixBytes.length);
      const fileBytes = new Uint8Array(withPrefix.length + wrapper.close.length);
      fileBytes.set(withPrefix, 0);
      fileBytes.set(textEncoder.encode(wrapper.close), withPrefix.length);
      return {
        fileBytes,
        prefixLength: prefixBytes.length,
        metadata: { ...baseMetadata, prefixLength: prefixBytes.length },
      };
    }
  }
  throw new Error("No HTML wrapper hides this archive without breaking parsing.");
}

const payloadLineWidth = 76;

function wrapPayload(text: string): string {
  const lines: string[] = [];
  for (let offset = 0; offset < text.length; offset += payloadLineWidth) {
    lines.push(text.slice(offset, offset + payloadLineWidth));
  }
  return lines.join("\n");
}

export async function buildInlinePolyglot(request: PolyglotRequest): Promise<PolyglotArchive> {
  const metadata = archiveMetadata(request, "inline"),
    zipBytes = await buildStoredZip({
      files: [
        ...request.resources.map((resource) => ({
          name: resource.name,
          data: resource.data,
          modifiedMs: request.capturedAtMs,
          mime: resource.mime,
        })),
        { name: "metadata.json", data: textEncoder.encode(JSON.stringify(metadata)), modifiedMs: request.capturedAtMs, mime: "application/json" },
      ],
      archiveStartOffset: 0,
    }),
    pageWithSlots = fillLoaderSlot(
      injectMetadataSlot(injectLoaderSlot(request.pageHtml), embeddedIndex(request)),
      request.loaderSource,
    ),
    prefixBytes = textEncoder.encode(pageWithSlots),
    payloadBytes = textEncoder.encode(
      `<script id="${inlinePayloadElementId}" type="application/base64">\n${wrapPayload(encodeBase64(zipBytes))}\n</script>`,
    ),
    fileBytes = new Uint8Array(prefixBytes.length + payloadBytes.length);
  fileBytes.set(prefixBytes, 0);
  fileBytes.set(payloadBytes, prefixBytes.length);
  return { fileBytes, prefixLength: prefixBytes.length, metadata };
}
