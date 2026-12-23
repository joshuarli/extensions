import type { PageMetadata } from "./types.ts";

function yamlString(value: string): string {
  return JSON.stringify(String(value));
}

export function buildFrontmatter(metadata: PageMetadata): string {
  const lines = ["---"],
    add = (key: string, value: string | undefined | null): void => {
      if (value !== undefined && value !== null && String(value).trim() !== "") {
        lines.push(`${key}: ${yamlString(value)}`);
      }
    };

  add("title", metadata.title);
  if (metadata.author) {
    lines.push("author:", `  - ${yamlString(`[[${metadata.author}]]`)}`);
  }
  add("published", metadata.published);
  add("source", metadata.source);
  add("image", metadata.image);
  add("site", metadata.site);
  add("description", metadata.description);
  add("language", metadata.language);
  lines.push("---");
  return lines.join("\n");
}

export function buildMarkdown(metadata: PageMetadata, transcript: string): string {
  return `${buildFrontmatter(metadata)}\n\n${transcript.trim()}\n`;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

export function metadataFromPlayer(playerResponse: unknown, source: string, language?: string): PageMetadata {
  const player = record(playerResponse),
    details = record(player["videoDetails"]),
    microformat = record(player["microformat"]),
    renderer = record(microformat["playerMicroformatRenderer"]);
  return {
    title: text(details["title"]),
    author: text(details["author"]),
    description: text(details["shortDescription"]),
    published: text(renderer["publishDate"]),
    source,
    site: "YouTube",
    ...(language ? { language } : {}),
  };
}
