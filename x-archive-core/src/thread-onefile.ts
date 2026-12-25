import type { CapturePayload } from "../../onefile-core/src/message-contract.ts";
import { resourceTokenPrefix } from "../../onefile-core/src/inject/capture.ts";
import { buildThreadPageHtml, threadArchiveTitle } from "./thread-html.ts";
import type { RawBookmark } from "./parser.ts";

export function buildThreadOnefilePayload(
  posts: readonly RawBookmark[],
  sourceUrl: string,
  capturedAtMs: number,
): CapturePayload {
  const capturedAtIso = new Date(capturedAtMs).toISOString();
  const urlToIndex = new Map<string, number>();
  const { html, imageUrls } = buildThreadPageHtml(posts, sourceUrl, capturedAtIso, (url) => {
    let index = urlToIndex.get(url);
    if (index === undefined) {
      index = urlToIndex.size;
      urlToIndex.set(url, index);
    }
    return `${resourceTokenPrefix}${index}`;
  });
  return {
    pageUrl: sourceUrl,
    title: threadArchiveTitle(posts),
    capturedAtMs,
    pageHtml: html,
    resources: imageUrls.map((url) => ({ url, kind: "image" as const })),
    unresolved: [],
  };
}