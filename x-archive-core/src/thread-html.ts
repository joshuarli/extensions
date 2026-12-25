import { unwrapTweet, type RawBookmark } from "./parser.ts";
import {
  authorName,
  availablePosts,
  decodeEntities,
  parseCreatedMs,
  postUrl,
  record,
  renderThreadMarkdown,
  text,
  threadTitle,
  type Post,
} from "./thread-markdown.ts";
import { THREAD_CSS } from "./thread-style.ts";

type ImageHref = (url: string) => string;

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeScriptText(value: string): string {
  return value.replaceAll(/<(?=\/script|!--)/giu, "<\\");
}

function link(href: string, content: string, className = ""): string {
  if (!/^https?:\/\//iu.test(href)) return content;
  const classAttribute = className ? ` class="${className}"` : "";
  return `<a${classAttribute} href="${escapeHtml(href)}" rel="noreferrer">${content}</a>`;
}

function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}

function handleOf(post: Post): string {
  return text(record(post.author)["screen_name"]);
}

function authorKey(post: Post): string {
  return text(record(post.author)["user_id"]) || handleOf(post);
}

function expandedUrl(post: Post, shortUrl: string): string {
  const entity = rows(record(post.entities)["urls"]).find((row) => text(row["url"]) === shortUrl);
  return text(entity?.["expanded_url"]);
}

function withoutReplyMentions(post: Post): string {
  const tweet = unwrapTweet(post.raw_tweet);
  const source = [record(tweet?.["legacy"]), record(tweet?.["details"])]
    .find((candidate) => candidate["full_text"] === post.full_text);
  const range = source?.["display_text_range"];
  const visibleFrom: unknown = Array.isArray(range) ? range[0] : 0;
  if (typeof visibleFrom !== "number") return post.full_text;
  let start = 0;
  while (start < visibleFrom) {
    const mention = /^@\w+\s*/u.exec(post.full_text.slice(start));
    if (!mention) break;
    start += mention[0].length;
  }
  return post.full_text.slice(start);
}

function withoutTrailingAttachmentLink(body: string, post: Post): string {
  const trailing = /\s*(https:\/\/t\.co\/\w+)\s*$/u.exec(body);
  const shortUrl = trailing?.[1];
  if (!trailing || !shortUrl) return body;
  const card = record(post.card);
  const quotedId = text(record(post.quoted_tweet)["tweet_id"]);
  const isCard = text(card["title"]) !== "" && text(card["url"]) === shortUrl;
  const isQuote = quotedId !== "" && expandedUrl(post, shortUrl).includes(`/status/${quotedId}`);
  return isCard || isQuote ? body.slice(0, trailing.index) : body;
}

function textHtml(post: Post): string {
  const entities = record(post.entities);
  const links = new Map(rows(entities["urls"]).map((row) => [text(row["url"]), row] as const));
  const mentions = new Set(rows(entities["mentions"]).map((row) => text(row["screen_name"]).toLowerCase()));
  const hasMedia = rows(post.media).length > 0;
  const body = decodeEntities(withoutTrailingAttachmentLink(withoutReplyMentions(post), post));
  const html = body.split(/(https:\/\/t\.co\/\w+)/u).map((part, index) => {
    if (index % 2 === 1) {
      const entity = links.get(part);
      if (!entity) return hasMedia ? "" : link(part, escapeHtml(part));
      const expanded = text(entity["expanded_url"]) || part;
      return link(expanded, escapeHtml(text(entity["display_url"]) || expanded));
    }
    return part.split(/((?<!\w)@\w+)/u).map((piece, pieceIndex) =>
      pieceIndex % 2 === 1 && mentions.has(piece.slice(1).toLowerCase())
        ? link(`https://x.com/${piece.slice(1)}`, escapeHtml(piece), "mention")
        : escapeHtml(piece)
    ).join("");
  }).join("").trim();
  return html ? `<div class="text">${html}</div>` : "";
}

function mediaHtml(post: Post, imageHref: ImageHref): string {
  const figures = rows(post.media).flatMap((media) => {
    const url = text(media["url"]);
    if (!url) return [];
    const alt = escapeHtml(text(media["alt_text"]));
    const image = `<img src="${escapeHtml(imageHref(url))}" alt="${alt}" loading="lazy">`;
    const video = rows(media["variants"]).map((variant) => text(variant["url"])).find((entry) => entry !== "");
    return [video
      ? `<figure>${image}<figcaption>${link(video, "Watch video")}</figcaption></figure>`
      : `<figure>${image}</figure>`];
  });
  if (figures.length === 0) return "";
  return `<div class="${figures.length > 1 ? "media grid" : "media"}">${figures.join("")}</div>`;
}

function cardHtml(post: Post): string {
  const card = record(post.card);
  const title = text(card["title"]);
  const url = text(card["url"]);
  if (!title || !url) return "";
  const href = expandedUrl(post, url) || url;
  const host = URL.canParse(href) ? new URL(href).hostname.replace(/^www\./u, "") : "";
  const description = text(card["description"]);
  return link(href, [
    `<strong>${escapeHtml(title)}</strong>`,
    description ? `<span>${escapeHtml(description)}</span>` : "",
    host ? `<small>${escapeHtml(host)}</small>` : "",
  ].join(""), "card");
}

function contentHtml(post: Post, imageHref: ImageHref): string {
  return textHtml(post) + mediaHtml(post, imageHref) + cardHtml(post) + quoteHtml(post.quoted_tweet, imageHref);
}

function quoteHtml(value: unknown, imageHref: ImageHref): string {
  if (value === null || value === undefined) return "";
  const [quoted] = availablePosts([value as RawBookmark]);
  if (!quoted) return '<blockquote class="unavailable">The quoted post is unavailable.</blockquote>';
  return `<blockquote><header>${bylineHtml(quoted)}${timeHtml(quoted, true)}</header>${contentHtml(quoted, imageHref)}</blockquote>`;
}

function bylineHtml(post: Post): string {
  const handle = handleOf(post);
  return `<span class="name">${escapeHtml(authorName(post))}</span>`
    + (handle ? link(`https://x.com/${handle}`, `@${escapeHtml(handle)}`, "handle") : "");
}

function dayOf(post: Post): string {
  const ms = parseCreatedMs(post.created_at);
  return ms > 0 ? new Date(ms).toLocaleDateString("en-US", { dateStyle: "medium" }) : "";
}

function timeHtml(post: Post, withDay: boolean): string {
  const ms = parseCreatedMs(post.created_at);
  if (ms <= 0) return link(postUrl(post), "View post", "time");
  const date = new Date(ms);
  const time = date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const label = withDay ? `${dayOf(post)}, ${time}` : time;
  return link(postUrl(post), `<time datetime="${date.toISOString()}">${label}</time>`, "time");
}

function avatarHtml(post: Post, imageHref: ImageHref): string {
  const url = text(record(post.author)["profile_image_url"]).replace(/_normal(\.[A-Za-z0-9]+)$/u, "_400x400$1");
  if (url) return `<img class="avatar" src="${escapeHtml(imageHref(url))}" alt="">`;
  const initial = [...authorName(post)][0] ?? "";
  return `<span class="avatar" aria-hidden="true">${escapeHtml(initial)}</span>`;
}

function replyContextHtml(post: Post, previous: Post | undefined, byId: ReadonlyMap<string, Post>): string {
  const parentId = post.in_reply_to_tweet_id;
  const parent = parentId && parentId !== previous?.tweet_id ? byId.get(parentId) : undefined;
  return parent
    ? `<a class="context" href="#post-${escapeHtml(parent.tweet_id)}">Replying to ${escapeHtml(handleOf(parent) ? `@${handleOf(parent)}` : authorName(parent))}</a>`
    : "";
}

function postHtml(
  post: Post,
  previous: Post | undefined,
  byId: ReadonlyMap<string, Post>,
  imageHref: ImageHref,
): string {
  const context = replyContextHtml(post, previous, byId);
  const newDay = !previous || dayOf(previous) !== dayOf(post);
  const continues = previous !== undefined && !newDay && !context && authorKey(previous) === authorKey(post);
  const classes = ["post", previous ? "" : "opening", continues ? "continued" : ""].filter(Boolean).join(" ");
  const time = timeHtml(post, newDay);
  const lead = continues
    ? time
    : `${avatarHtml(post, imageHref)}<header>${bylineHtml(post)}${time}</header>`;
  return `<article class="${classes}" id="post-${escapeHtml(post.tweet_id)}">${lead}<div class="content">${context}${contentHtml(post, imageHref)}</div></article>`;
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
  imageHref: ImageHref,
  missingReplies: boolean,
): string {
  const available = availablePosts(posts);
  const byId = new Map(available.map((post) => [post.tweet_id, post]));
  const thread = available.map((post, index) => postHtml(post, available[index - 1], byId, imageHref)).join("\n");
  const count = available.length === 1 ? "1 post" : `${available.length} posts`;
  const saved = new Date(capturedAtIso).toLocaleDateString("en-US", { dateStyle: "long" });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(threadArchiveTitle(posts))}</title>
<style>${THREAD_CSS}</style>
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
