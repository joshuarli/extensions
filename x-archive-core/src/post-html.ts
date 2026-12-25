import { unwrapTweet, type RawBookmark } from "./parser.ts";
import {
  authorName,
  availablePosts,
  decodeEntities,
  parseCreatedMs,
  postUrl,
  record,
  text,
  type Post,
} from "./thread-markdown.ts";

export type ImageSource = (url: string) => string;

export function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function escapeScriptText(value: string): string {
  return value.replaceAll(/<(?=\/script|!--)/giu, "<\\");
}

export function link(href: string, content: string, className = ""): string {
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

export function authorKey(post: Post): string {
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

function mediaHtml(post: Post, imageSource: ImageSource): string {
  const figures = rows(post.media).flatMap((media) => {
    const url = text(media["url"]);
    if (!url) return [];
    const alt = escapeHtml(text(media["alt_text"]));
    const { width, height } = media;
    const size = typeof width === "number" && typeof height === "number" && width > 0 && height > 0
      ? ` width="${width}" style="aspect-ratio:${width}/${height}"` : "";
    const image = `<img ${imageSource(url)} alt="${alt}"${size}>`;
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

export function contentHtml(post: Post, imageSource: ImageSource): string {
  return textHtml(post) + mediaHtml(post, imageSource) + cardHtml(post) + quoteHtml(post.quoted_tweet, imageSource);
}

function quoteHtml(value: unknown, imageSource: ImageSource): string {
  if (value === null || value === undefined) return "";
  const [quoted] = availablePosts([value as RawBookmark]);
  if (!quoted) return '<blockquote class="unavailable">The quoted post is unavailable.</blockquote>';
  return `<blockquote><header>${bylineHtml(quoted)}${timeHtml(quoted, true)}</header>${contentHtml(quoted, imageSource)}</blockquote>`;
}

export function bylineHtml(post: Post): string {
  const handle = handleOf(post);
  return `<span class="name">${escapeHtml(authorName(post))}</span>`
    + (handle ? link(`https://x.com/${handle}`, `@${escapeHtml(handle)}`, "handle") : "");
}

export function dayOf(post: Post): string {
  const ms = parseCreatedMs(post.created_at);
  return ms > 0 ? new Date(ms).toLocaleDateString("en-US", { dateStyle: "medium" }) : "";
}

export function timeHtml(post: Post, withDay: boolean): string {
  const ms = parseCreatedMs(post.created_at);
  if (ms <= 0) return link(postUrl(post), "View post", "time");
  const date = new Date(ms);
  const time = date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const label = withDay ? `${dayOf(post)}, ${time}` : time;
  return link(postUrl(post), `<time datetime="${date.toISOString()}">${label}</time>`, "time");
}

export function avatarHtml(post: Post, imageSource: ImageSource): string {
  const url = text(record(post.author)["profile_image_url"]).replace(/_normal(\.[A-Za-z0-9]+)$/u, "_x96$1");
  if (url) return `<img class="avatar" ${imageSource(url)} alt="">`;
  const initial = [...authorName(post)][0] ?? "";
  return `<span class="avatar" aria-hidden="true">${escapeHtml(initial)}</span>`;
}

export function replyContextHtml(post: Post, previous: Post | undefined, byId: ReadonlyMap<string, Post>): string {
  const parentId = post.in_reply_to_tweet_id;
  if (!parentId || parentId === previous?.tweet_id) return "";
  const parent = byId.get(parentId);
  if (parent) {
    const name = handleOf(parent) ? `@${handleOf(parent)}` : authorName(parent);
    return `<a class="context" href="#post-${escapeHtml(parentId)}">Replying to ${escapeHtml(name)}</a>`;
  }
  const mention = rows(record(post.entities)["mentions"]).find((row) => text(row["user_id"]) === post.in_reply_to_user_id);
  const handle = text(record(unwrapTweet(post.raw_tweet)?.["legacy"])["in_reply_to_screen_name"]) || text(mention?.["screen_name"]);
  return link(`https://x.com/i/status/${parentId}`, handle ? `Replying to @${escapeHtml(handle)}` : "Replying to a post", "context");
}
