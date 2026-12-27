import { encodeBase64 } from "../../onefile-core/src/base64.ts";
import type { FetchedResource } from "../../onefile-core/src/fetch-resource.ts";
import type { ProfileInfo, RawBookmark } from "./parser.ts";
import {
  avatarHtml,
  bylineHtml,
  contentHtml,
  escapeHtml,
  link,
  replyContextHtml,
  timeHtml,
  type ImageSource,
} from "./post-html.ts";
import { availablePosts, parseCreatedMs, postUrl, type Post } from "./thread-markdown.ts";
import pageAssets from "./page-assets.json" with { type: "json" };

export interface ProfileSnapshot {
  readonly profile: ProfileInfo;
  readonly posts: readonly RawBookmark[];
  readonly context: readonly RawBookmark[];
  readonly capturedAtIso: string;
  readonly stoppedEarly: boolean;
}

export type ReadImage = (url: string) => Promise<FetchedResource | null>;

interface Conversation {
  readonly posts: readonly Post[];
  readonly year: number;
}

const FIRST_SNOWFLAKE_ID = 30_000_000_000n;
const SNOWFLAKE_EPOCH_MS = 1_288_834_974_657n;
const IMAGES_IN_FLIGHT = 8;

function publishedMs(post: Post): number {
  if (post.repost_of && /^\d+$/u.test(post.tweet_id)) {
    const id = BigInt(post.tweet_id);
    if (id > FIRST_SNOWFLAKE_ID) return Number((id >> 22n) + SNOWFLAKE_EPOCH_MS);
  }
  return parseCreatedMs(post.created_at);
}

function groupConversations(own: readonly Post[], byId: ReadonlyMap<string, Post>): Conversation[] {
  const ownIds = new Set(own.map((post) => post.tweet_id));
  const replies = new Map<string, Post[]>();
  const roots: Post[] = [];
  for (const post of byId.values()) {
    const parentId = post.repost_of ? undefined : post.in_reply_to_tweet_id;
    if (!parentId || !byId.has(parentId)) {
      roots.push(post);
      continue;
    }
    const siblings = replies.get(parentId);
    if (siblings) siblings.push(post);
    else replies.set(parentId, [post]);
  }
  return roots.flatMap((root) => {
    const posts: Post[] = [];
    const pending = [root];
    for (let post = pending.pop(); post; post = pending.pop()) {
      posts.push(post);
      const children = replies.get(post.tweet_id) ?? [];
      pending.push(...children.toSorted((a, b) => publishedMs(b) - publishedMs(a)));
    }
    const latestMs = Math.max(...posts.filter((post) => ownIds.has(post.tweet_id)).map(publishedMs));
    return Number.isFinite(latestMs) ? [{ posts, latestMs }] : [];
  }).toSorted((a, b) => b.latestMs - a.latestMs)
    .map(({ posts, latestMs }) => ({ posts, year: new Date(latestMs).getFullYear() }));
}

function shortDate(ms: number, shownYear: number): string {
  const date = new Date(ms);
  const year = date.getFullYear() === shownYear ? {} : { year: "numeric" } as const;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...year });
}

function gutterTimeHtml(post: Post, previous: Post | undefined, shownYear: number): string {
  const ms = parseCreatedMs(post.created_at);
  if (ms <= 0) return timeHtml(post, false);
  const day = shortDate(ms, shownYear);
  if (previous && shortDate(parseCreatedMs(previous.created_at), shownYear) === day) return timeHtml(post, false);
  const date = new Date(ms);
  const full = date.toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" });
  return link(postUrl(post), `<time datetime="${date.toISOString()}" title="${full}">${day}</time>`, "time");
}

function conversationHtml(
  { posts, year }: Conversation,
  ownIds: ReadonlySet<string>,
  byId: ReadonlyMap<string, Post>,
  imageSource: ImageSource,
): string {
  const articles = posts.map((post, index) => {
    const previous = posts[index - 1];
    const id = `post-${escapeHtml(post.tweet_id)}`;
    const content = replyContextHtml(post, previous, byId) + contentHtml(post, imageSource);
    if (ownIds.has(post.tweet_id) && !post.repost_of) {
      return `<article class="post own" id="${id}">${gutterTimeHtml(post, previous, year)}<div class="content">${content}</div></article>`;
    }
    const repost = post.repost_of
      ? `<span class="context">Reposted ${shortDate(publishedMs(post), year)}</span>` : "";
    return `<article class="post" id="${id}">${avatarHtml(post, imageSource)}<header>${bylineHtml(post)}${timeHtml(post, true)}</header><div class="content">${repost}${content}</div></article>`;
  });
  return `<section class="conversation">${articles.join("")}</section>\n`;
}

function plural(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "post" : "posts"}`;
}

function profileHeaderHtml(
  { profile, capturedAtIso, stoppedEarly }: ProfileSnapshot,
  own: readonly Post[],
  years: readonly number[],
  imageSource: ImageSource,
): string {
  const handle = profile.screen_name ?? "";
  const name = profile.name?.trim() || handle || "X profile";
  const picture = profile.profile_image_url?.replace(/_normal(\.[A-Za-z0-9]+)$/u, "_400x400$1");
  const avatar = picture
    ? `<img class="avatar" ${imageSource(picture)} alt="">`
    : `<span class="avatar" aria-hidden="true">${escapeHtml([...name][0] ?? "")}</span>`;
  const month = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const dates = own.map(publishedMs).filter((ms) => ms > 0).toSorted((a, b) => a - b);
  const first = dates[0], last = dates.at(-1);
  const range = first !== undefined && last !== undefined
    ? month(first) === month(last) ? ` from ${month(first)}` : ` from ${month(first)} to ${month(last)}` : "";
  const absent = (profile.posts_count ?? 0) - own.length;
  const gap = absent > 0
    ? ` X counts ${plural(own.length + absent)} on this account, so ${absent === 1 ? "1 is" : `${absent.toLocaleString("en-US")} are`} not in this file.` : "";
  const saved = new Date(capturedAtIso).toLocaleDateString("en-US", { dateStyle: "long" });
  return `<header class="profile">${avatar}<div>
<h1>${escapeHtml(name)}</h1>
${handle ? link(`https://x.com/${handle}`, `@${escapeHtml(handle)}`, "handle") : ""}
${profile.description ? `<p>${escapeHtml(profile.description)}</p>` : ""}
<p class="facts">${plural(own.length)}${range}, saved ${saved}.${stoppedEarly ? " The download was stopped before the end." : ""}${gap}</p>
${years.length > 1 ? `<nav aria-label="Years">${years.map((year) => `<a href="#year-${year}">${year}</a>`).join("")}</nav>` : ""}
</div></header>`;
}

export function pictureUrl(url: string): string {
  return url.replace(/([?&]name=)orig$/u, "$1medium");
}

export function profilePageTitle({ screen_name: handle, name }: ProfileInfo): string {
  return handle ? `${name?.trim() || handle} (@${handle}) on X` : "X profile";
}

async function imageElementHtml(url: string, index: number, readImage: ReadImage): Promise<string> {
  const image = await readImage(url);
  return image
    ? `<script type="text/plain" id="image-${index}" data-type="${escapeHtml(image.mime)}">${encodeBase64(image.data)}</script>\n`
    : "";
}

export async function* profilePageHtml(snapshot: ProfileSnapshot, readImage: ReadImage): AsyncGenerator<string> {
  const own = availablePosts(snapshot.posts);
  const byId = new Map([...availablePosts(snapshot.context), ...own].map((post) => [post.tweet_id, post]));
  const ownIds = new Set(own.map((post) => post.tweet_id));
  const conversations = groupConversations(own, byId);
  const years = [...new Set(conversations.map(({ year }) => year))];
  const imageIndexes = new Map<string, number>();
  const imageSource: ImageSource = (url) => {
    const index = imageIndexes.get(url) ?? imageIndexes.size;
    imageIndexes.set(url, index);
    return `src="${pageAssets.blank_image}" data-image="${index}"`;
  };

  yield `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(profilePageTitle(snapshot.profile))}</title>
<style>${pageAssets.thread_css.join("\n")}${pageAssets.profile_css.join("\n")}</style>
</head>
<body>
${profileHeaderHtml(snapshot, own, years, imageSource)}
<main class="thread">
`;
  let shownYear: number | undefined;
  for (const conversation of conversations) {
    if (conversation.year !== shownYear) yield `<h2 class="year" id="year-${conversation.year}">${conversation.year}</h2>\n`;
    shownYear = conversation.year;
    yield conversationHtml(conversation, ownIds, byId, imageSource);
  }
  yield "</main>\n";

  const urls = [...imageIndexes.keys()];
  const loading: Promise<string>[] = [];
  for (const [index, url] of urls.entries()) {
    const oldest = loading.length === IMAGES_IN_FLIGHT ? loading.shift() : undefined;
    if (oldest) yield await oldest;
    loading.push(imageElementHtml(url, index, readImage));
  }
  for (const element of loading) yield await element;
  yield `<script>${pageAssets.image_loader.join("\n")}</script>
</body>
</html>
`;
}
