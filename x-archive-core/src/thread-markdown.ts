import type { RawBookmark } from "./parser.ts";

export type Post = RawBookmark & { full_text: string };

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function escapeText(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");
}

function escapeLines(value: string): string {
  return value.split("\n").map((line) => escapeText(line)).join("\n");
}

function markdownLink(label: string, href: string): string {
  return `[${escapeText(label)}](<${href}>)`;
}

export function decodeEntities(value: string): string {
  return value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

const LINK_PLACE = "\u{F0000}";

export function postUrl(post: Post): string {
  const author = record(post.author);
  const handle = text(author["screen_name"]) || "i/web";
  return `https://x.com/${handle}/status/${post.repost_of ?? post.tweet_id}`;
}

export function authorName(post: Post): string {
  const author = record(post.author);
  return text(author["name"]).trim() || text(author["screen_name"]) || "Unknown author";
}

function facts(label: string, post: Post): string {
  const author = record(post.author);
  const handle = text(author["screen_name"]);
  const handleText = handle ? ` (@${escapeText(handle)})` : "";
  const postedAt = parseCreatedMs(post.created_at);
  const date = postedAt > 0 ? new Date(postedAt).toISOString().slice(0, 10) : "";
  return [
    markdownLink(label, postUrl(post)),
    escapeText(authorName(post)) + handleText,
    date,
  ].filter((part) => part.length > 0).join(" · ");
}

export function parseCreatedMs(raw: unknown): number {
  if (typeof raw !== "string" || !raw) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

function mediaUrlForMarkdown(
  rawUrl: string | null,
  replacements: ReadonlyMap<string, string>,
): string | null {
  if (!rawUrl) return null;
  return replacements.get(rawUrl) ?? rawUrl;
}

function postText(post: Post): string {
  const entities = record(post.entities);
  const urls = Array.isArray(entities["urls"]) ? entities["urls"] as unknown[] : [];
  const links = new Map(
    urls.map((entry) => {
      const row = record(entry);
      return [text(row["url"]), row] as const;
    }).filter(([url]) => url.length > 0),
  );
  const media = Array.isArray(post.media) ? post.media : [];
  const parts = decodeEntities(post.full_text ?? "").split(/(https:\/\/t\.co\/\w+)/u);
  const placeholders: string[] = [];
  const body = parts.map((part, index) => {
    if (index % 2 === 0) return part;
    const link = links.get(part);
    if (!link) return media.length > 0 ? "" : part;
    const expanded = text(record(link)["expanded_url"]);
    const display = text(record(link)["display_url"]) || expanded;
    if (!expanded) return part;
    placeholders.push(markdownLink(display || expanded, expanded));
    return LINK_PLACE;
  }).join("");
  return escapeLines(body).replaceAll(LINK_PLACE, () => placeholders.shift() ?? "");
}

function mediaBlock(
  media: unknown,
  replacements: ReadonlyMap<string, string>,
): string {
  const row = record(media);
  const type = text(row["type"]);
  const url = mediaUrlForMarkdown(text(row["url"]), replacements);
  if (!url) return "";
  const alt = escapeText(text(row["alt_text"]));
  const variants = Array.isArray(row["variants"]) ? row["variants"] as unknown[] : [];
  const video = variants.map((variant) => text(record(variant)["url"])).find((entry) => entry.length > 0);
  const picture = `![${alt}](<${url}>)`;
  return type === "photo" || !video ? picture : `${picture}\n\n${markdownLink("Watch the video", video)}`;
}

function cardBlock(post: Post): string {
  const card = record(post.card);
  const title = text(card["title"]);
  const url = text(card["url"]);
  if (!title || !url) return "";
  const entities = record(post.entities);
  const urls = Array.isArray(entities["urls"]) ? entities["urls"] as unknown[] : [];
  const expanded = urls.map((entry) => record(entry)).find((entry) => text(entry["url"]) === url);
  const href = expanded ? text(expanded["expanded_url"]) || url : url;
  const heading = markdownLink(title, href);
  const description = text(card["description"]);
  return description ? `${heading}\n${escapeText(description)}` : heading;
}

function quotedBlock(value: unknown, replacements: ReadonlyMap<string, string>): string | undefined {
  if (value === null || value === undefined) return undefined;
  const quoted = value as RawBookmark;
  if (quoted.status !== "available" || typeof quoted.full_text !== "string") {
    return "> The quoted post is unavailable.";
  }
  const lines = [
    facts("Quoted post", quoted as Post),
    ...postBlocks(quoted as Post, replacements),
  ].join("\n\n");
  return lines.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
}

function postBlocks(post: Post, replacements: ReadonlyMap<string, string>): string[] {
  const media = Array.isArray(post.media) ? post.media : [];
  return [
    postText(post),
    cardBlock(post),
    ...media.map((entry) => mediaBlock(entry, replacements)),
  ].filter((block) => block.length > 0);
}

function shortTitle(text: string): string {
  const normalized = text.replaceAll(/\s+/gu, " ").trim();
  if (normalized.length <= 120) return normalized;
  return `${normalized.slice(0, 117)}…`;
}

export function availablePosts(posts: readonly RawBookmark[]): Post[] {
  return posts.filter((post): post is Post => post.status === "available" && typeof post.full_text === "string");
}

export function threadTitle(post: Post): string {
  const words = decodeEntities(post.full_text).replaceAll(/https:\/\/t\.co\/\w+/gu, " ").trim();
  return shortTitle(words ? `${authorName(post)}: ${words}` : `${authorName(post)} on X`);
}

export function renderThreadMarkdown(
  posts: readonly RawBookmark[],
  replacements: ReadonlyMap<string, string> = new Map(),
): string {
  const available = availablePosts(posts);
  if (available.length === 0) return "# X thread\n\nNo posts were captured.\n";
  const title = threadTitle(available[0]!);
  const blocks = available.flatMap((post, index) => {
    const heading = index === 0 ? `# ${escapeText(title)}` : `## ${facts("Reply", post)}`;
    return [heading, ...postBlocks(post, replacements), quotedBlock(post.quoted_tweet, replacements)].filter(
      (block): block is string => typeof block === "string" && block.length > 0,
    );
  });
  return `${blocks.join("\n\n")}\n`;
}