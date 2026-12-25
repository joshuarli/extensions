import { parseContextTweet, type ConversationPage } from "./conversation.ts";
import { normalizeTweetResult, type RawBookmark } from "./parser.ts";

function parseCreatedMs(raw: unknown): number {
  if (typeof raw !== "string" || !raw) {
    const id = Number(raw);
    return Number.isFinite(id) ? id : 0;
  }
  const twitter = /^[A-Za-z]{3} [A-Za-z]{3} \d{1,2} \d{2}:\d{2}:\d{2} [+-]\d{4} \d{4}$/u.test(raw);
  const ms = twitter ? Date.parse(raw.replace(/ ([+-])(\d{2})(\d{2}) /u, " $1$2:$3 ")) : Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

export function includesPost(page: ConversationPage, id: string): boolean {
  return page.tweets.some((tweet) => tweet["rest_id"] === id);
}

export interface CollectedConversation {
  readonly page: ConversationPage;
  readonly missingReplies: string | null;
}

export async function collectReplies(
  first: ConversationPage,
  fetchPage: (cursor: string) => Promise<ConversationPage>,
  maxPages: number,
): Promise<CollectedConversation> {
  const tweets = new Map(first.tweets.map((tweet) => [tweet["rest_id"], tweet]));
  const queue = [...first.cursors];
  const seen = new Set(queue);
  let missingReplies: string | null = null;
  for (let pages = 0, cursor = queue.shift(); cursor !== undefined; pages++, cursor = queue.shift()) {
    if (pages === maxPages) {
      missingReplies = `stopped after ${maxPages} more pages of replies`;
      break;
    }
    let page: ConversationPage;
    try {
      page = await fetchPage(cursor);
    } catch (error) {
      missingReplies = error instanceof Error ? error.message : String(error);
      break;
    }
    const before = tweets.size;
    for (const tweet of page.tweets) tweets.set(tweet["rest_id"], tweet);
    if (tweets.size === before) continue;
    for (const next of page.cursors) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return { page: { tweets: [...tweets.values()], cursors: queue }, missingReplies };
}

function conversationIdOf(tweet: Record<string, unknown> | undefined): string | null {
  const id = (tweet?.["legacy"] as Record<string, unknown> | undefined)?.["conversation_id_str"];
  return typeof id === "string" ? id : null;
}

export function postsFromConversation(
  page: ConversationPage,
  focalId: string,
  observedAt: string,
): RawBookmark[] {
  const conversationId = focalId;
  const byId = new Map<string, RawBookmark>();
  const focalConversation = conversationIdOf(page.tweets.find((tweet) => tweet["rest_id"] === focalId));
  for (const tweet of page.tweets) {
    const tweetConversation = conversationIdOf(tweet);
    if (focalConversation && tweetConversation && tweetConversation !== focalConversation) continue;
    const context = parseContextTweet(tweet, conversationId, observedAt);
    const legacy = normalizeTweetResult(tweet, observedAt, "", null);
    const chosen =
      context?.status === "available"
        ? context
        : legacy?.status === "available"
          ? legacy
          : context ?? legacy;
    if (!chosen?.tweet_id || chosen.status !== "available") continue;
    byId.set(chosen.tweet_id, chosen);
  }
  return [...byId.values()].sort((left, right) => {
    const delta = parseCreatedMs(left.created_at) - parseCreatedMs(right.created_at);
    if (delta !== 0) return delta;
    return BigInt(left.tweet_id) < BigInt(right.tweet_id) ? -1 : 1;
  });
}
