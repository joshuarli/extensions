import { buildThreadPageHtml } from "./thread-html.ts";
import type { RawBookmark } from "./parser.ts";

export interface ThreadArchiveRender {
  readonly markdown: string;
  readonly html: string;
  readonly bytes: number;
}

export function renderThreadArchive(
  posts: readonly RawBookmark[],
  sourceUrl: string,
  capturedAtIso: string,
): ThreadArchiveRender {
  const { markdown, html } = buildThreadPageHtml(posts, sourceUrl, capturedAtIso);
  return { markdown, html, bytes: new TextEncoder().encode(html).byteLength };
}