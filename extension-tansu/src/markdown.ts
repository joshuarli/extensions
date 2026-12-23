export function escapeText(text: string): string {
  return text.replaceAll(/\s+/gu, " ").trim().replaceAll(/[\\`*_[\]<]/gu, String.raw`\$&`);
}
