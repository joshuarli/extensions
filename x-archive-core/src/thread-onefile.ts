import type { CapturePayload } from "../../onefile-core/src/message-contract.ts";
import { resourceTokenPrefix } from "../../onefile-core/src/inject/capture.ts";
import { buildThreadPageHtml, threadArchiveTitle } from "./thread-html.ts";
import type { RawBookmark } from "./parser.ts";

export function buildThreadOnefilePayload(
  posts: readonly RawBookmark[],
  sourceUrl: string,
  capturedAtMs: number,
  missingReplies = false,
): CapturePayload {
  const capturedAtIso = new Date(capturedAtMs).toISOString();
  const indexByUrl = new Map<string, number>();
  const pageHtml = buildThreadPageHtml(posts, sourceUrl, capturedAtIso, (url) => {
    const index = indexByUrl.get(url) ?? indexByUrl.size;
    indexByUrl.set(url, index);
    return `src="${resourceTokenPrefix}${index}" loading="lazy"`;
  }, missingReplies);
  return {
    pageUrl: sourceUrl,
    title: threadArchiveTitle(posts),
    capturedAtMs,
    pageHtml,
    resources: [...indexByUrl.keys()].map((url) => ({ url, kind: "image" as const })),
    unresolved: [],
  };
}
