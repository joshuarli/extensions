import { chromium } from "playwright";
import { extractConversationTweetsFromGraphql, type ConversationPage } from "../../x-archive-core/src/conversation.ts";

export interface ConversationFetcherSession {
  fetchConversation(focalId: string, signal: AbortSignal): Promise<ConversationPage>;
  close(): Promise<void>;
}

export async function openConversationFetcher(cdpUrl: string, timeoutMs: number = 45_000): Promise<ConversationFetcherSession> {
  const browser = await chromium.connectOverCDP(cdpUrl, { timeout: 30_000 });
  const context = browser.contexts()[0];
  if (!context) {
    await browser.close();
    throw new Error("The browser at " + cdpUrl + " has no page context to load conversations.");
  }
  const page = await context.newPage();
  return {
    async fetchConversation(focalId, signal) {
      const response = page.waitForResponse(
        (candidate) => candidate.url().includes("/TweetDetail"),
        { timeout: timeoutMs, signal },
      );
      await page.goto("https://x.com/i/web/status/" + focalId, {
        waitUntil: "domcontentloaded",
        timeout: timeoutMs,
        signal,
      });
      const tweetDetail = await response;
      return extractConversationTweetsFromGraphql(await tweetDetail.json() as unknown);
    },
    async close() {
      await page.close().catch(() => {});
      await browser.close().catch(() => {});
    },
  };
}
