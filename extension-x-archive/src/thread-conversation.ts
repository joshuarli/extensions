import { Effect } from "effect";
import { graphqlRequest, RequestFailure } from "../../x-archive-core/src/api.ts";
import {
  extractConversationTweets,
  extractConversationTweetsFromGraphql,
  extractReplyPage,
  type ConversationPage,
} from "../../x-archive-core/src/conversation.ts";
import { collectReplies, includesPost, type CollectedConversation } from "../../x-archive-core/src/thread-posts.ts";
import { forgetCapturedOperation } from "./background.ts";
import { currentUserId, readCredentials } from "./capture.ts";

const MAX_REPLY_PAGES = 20;
const RELOAD_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 400;

const TWEET_DETAIL_VARIABLES = {
  with_rux_injections: false,
  rankingMode: "Relevance",
  includePromotedContent: true,
  withCommunity: true,
  withQuickPromoteEligibilityTweetFields: true,
  withBirdwatchNotes: true,
  withVoice: true,
} as const;

export async function readXSession() {
  const [userId, csrf] = await Promise.all([
    currentUserId(),
    chrome.cookies.get({ url: "https://x.com/", name: "ct0" }),
  ]);
  return { userId, csrfToken: csrf?.value ?? null };
}

async function requestTweetDetail(focalId: string, cursor: string | null, signal: AbortSignal): Promise<unknown> {
  const userId = await currentUserId();
  if (!userId) throw new RequestFailure("auth", "Sign in to X in this browser first.");
  return Effect.runPromise(
    graphqlRequest(
      userId,
      await readCredentials(userId),
      "TweetDetail",
      { focalTweetId: focalId, ...TWEET_DETAIL_VARIABLES, ...(cursor ? { cursor, referrer: "tweet" } : {}) },
      signal,
      readXSession,
    ),
  );
}

async function requestConversation(focalId: string, signal: AbortSignal): Promise<ConversationPage> {
  const page = extractConversationTweetsFromGraphql(await requestTweetDetail(focalId, null, signal));
  if (!includesPost(page, focalId)) throw new Error("X did not return this post. It may be deleted or protected.");
  return page;
}

async function readEmbeddedConversation(tabId: number, focalId: string): Promise<ConversationPage | null> {
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => document.documentElement.outerHTML,
    });
    if (typeof injection?.result !== "string") return null;
    const page = extractConversationTweets(injection.result);
    return includesPost(page, focalId) ? page : null;
  } catch {
    return null;
  }
}

async function hasCapturedTweetDetail(userId: string): Promise<boolean> {
  const { authorization, queryIds } = await readCredentials(userId);
  return Boolean(authorization && queryIds["TweetDetail"]);
}

async function loadFirstPage(
  tabId: number,
  focalId: string,
  signal: AbortSignal,
  onReload: () => void,
): Promise<ConversationPage> {
  const embedded = await readEmbeddedConversation(tabId, focalId);
  if (embedded) return embedded;
  const userId = await currentUserId();
  if (!userId) throw new Error("Sign in to X in this browser first.");
  if (await hasCapturedTweetDetail(userId)) {
    try {
      return await requestConversation(focalId, signal);
    } catch (error) {
      const outdated = error instanceof RequestFailure && (error.kind === "auth" || error.kind === "query");
      if (!outdated) throw error;
      await forgetCapturedOperation(userId, "TweetDetail");
    }
  }
  onReload();
  await chrome.tabs.reload(tabId);
  const deadline = Date.now() + RELOAD_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    if (await hasCapturedTweetDetail(userId)) return requestConversation(focalId, signal);
    const reloaded = await readEmbeddedConversation(tabId, focalId);
    if (reloaded) return reloaded;
  }
  throw new Error("X did not load this post's replies after a reload. Check that the post opens, then try again.");
}

export async function loadConversation(
  tabId: number,
  focalId: string,
  signal: AbortSignal,
  onReload: () => void,
): Promise<CollectedConversation> {
  const first = await loadFirstPage(tabId, focalId, signal, onReload);
  return collectReplies(
    first,
    async (cursor) => extractReplyPage(await requestTweetDetail(focalId, cursor, signal)),
    MAX_REPLY_PAGES,
  );
}
