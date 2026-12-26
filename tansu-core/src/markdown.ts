const MAX_TITLE_CHARACTERS = 120;

export function escapeText(text: string): string {
  return escapeInline(text.replaceAll(/\s+/gu, " ").trim());
}

/** Keeps the line breaks of plain text and stops each line from becoming Markdown. */
export function escapeLines(text: string): string {
  return text.split("\n").map(escapeLine).join("\n").replaceAll(/\n{3,}/gu, "\n\n").trim();
}

export function markdownLink(text: string, url: string): string {
  return isWebAddress(url) ? `[${escapeText(text)}](<${new URL(url).href}>)` : escapeText(text);
}

export function isWebAddress(url: string): boolean {
  return URL.canParse(url) && ["http:", "https:"].includes(new URL(url).protocol);
}

/** A title that stays under the server's limit of 500 bytes. */
export function shortTitle(text: string): string {
  const characters = [...text.replaceAll(/\s+/gu, " ").trim()];
  return characters.length <= MAX_TITLE_CHARACTERS
    ? characters.join("")
    : `${characters.slice(0, MAX_TITLE_CHARACTERS - 1).join("").trimEnd()}…`;
}

function escapeLine(line: string): string {
  return escapeInline(line.trim())
    .replace(/^(#{1,6}(?=\s|$)|>|[-+](?=\s|$)|-{2,}|=+$|~{3,})/u, String.raw`\$&`)
    .replace(/^(\d+)([.)])(?=\s|$)/u, String.raw`$1\$2`);
}

export function escapeInline(text: string): string {
  return text.replaceAll(/[\\`*_[\]<]/gu, String.raw`\$&`);
}
