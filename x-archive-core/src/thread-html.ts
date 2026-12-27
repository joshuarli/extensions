import type { RawBookmark } from "./parser.ts";
import {
  authorKey,
  avatarHtml,
  bylineHtml,
  contentHtml,
  dayOf,
  escapeHtml,
  escapeScriptText,
  link,
  replyContextHtml,
  timeHtml,
  type ImageSource,
} from "./post-html.ts";
import { availablePosts, renderThreadMarkdown, threadTitle, type Post } from "./thread-markdown.ts";
import pageAssets from "./page-assets.json" with { type: "json" };

function postHtml(
  post: Post,
  previous: Post | undefined,
  byId: ReadonlyMap<string, Post>,
  imageSource: ImageSource,
): string {
  const context = replyContextHtml(post, previous, byId);
  const newDay = !previous || dayOf(previous) !== dayOf(post);
  const continues = previous !== undefined && !newDay && !context && authorKey(previous) === authorKey(post);
  const classes = ["post", previous ? "" : "opening", continues ? "continued" : ""].filter(Boolean).join(" ");
  const time = timeHtml(post, newDay);
  const lead = continues
    ? time
    : `${avatarHtml(post, imageSource)}<header>${bylineHtml(post)}${time}</header>`;
  return `<article class="${classes}" id="post-${escapeHtml(post.tweet_id)}">${lead}<div class="content">${context}${contentHtml(post, imageSource)}</div></article>`;
}

export function threadArchiveTitle(posts: readonly RawBookmark[]): string {
  const [opening] = availablePosts(posts);
  if (opening) return `X thread — ${threadTitle(opening)}`;
  const id = posts[0]?.tweet_id;
  return id ? `X thread ${id}` : "X thread";
}

export function buildThreadPageHtml(
  posts: readonly RawBookmark[],
  sourceUrl: string,
  capturedAtIso: string,
  imageSource: ImageSource,
  missingReplies: boolean,
): string {
  const available = availablePosts(posts);
  const byId = new Map(available.map((post) => [post.tweet_id, post]));
  const thread = available.map((post, index) => postHtml(post, available[index - 1], byId, imageSource)).join("\n");
  const count = available.length === 1 ? "1 post" : `${available.length} posts`;
  const saved = new Date(capturedAtIso).toLocaleDateString("en-US", { dateStyle: "long" });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(threadArchiveTitle(posts))}</title>
<style>${pageAssets.thread_css.join("\n")}</style>
</head>
<body>
<main class="thread">
${thread}
</main>
<footer>${count}, saved <time datetime="${escapeHtml(capturedAtIso)}">${saved}</time>.${missingReplies ? " Some replies are missing." : ""} ${link(sourceUrl, "View on X")}</footer>
<script id="x-thread-markdown" type="text/plain">${escapeScriptText(renderThreadMarkdown(posts))}</script>
</body>
</html>`;
}
