import {
  extractConversationTweets,
  extractConversationTweetsFromGraphql,
  parseContextTweet,
  type ConversationPage,
} from "./conversation.ts";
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

export function postsFromConversation(
  page: ConversationPage,
  focalId: string,
  observedAt: string,
): RawBookmark[] {
  const conversationId = focalId;
  const byId = new Map<string, RawBookmark>();
  for (const tweet of page.tweets) {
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

export function conversationFromHtml(html: string): ConversationPage {
  return extractConversationTweets(html);
}

export function conversationFromGraphql(body: unknown): ConversationPage {
  return extractConversationTweetsFromGraphql(body);
}