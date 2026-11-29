import { chromium } from "playwright";
import { describe, expect, it, vi } from "vitest";
import { openConversationFetcher } from "../src/conversation-browser.ts";

describe("openConversationFetcher", () => {
  it("reads conversations from the signed-in browser without any anonymous HTTP fetch", async () => {
    const originalFetch = globalThis.fetch;
    const anonymousFetch = vi.fn();
    (globalThis as Record<string, unknown>)["fetch"] = anonymousFetch;
    const waitForResponse = vi.fn(async (predicate: (response: { url(): string }) => boolean) => {
      expect(predicate({ url: () => "https://x.com/i/api/graphql/abc/TweetDetail?variables=1" })).toBe(true);
      return { json: async () => ({
        data: { threaded_conversation_with_injections_v2: { instructions: [{
          type: "TimelineAddEntries",
          entries: [{ content: { itemContent: { tweet_results: { result: { rest_id: "42", core: {} } } } } }],
        }] } },
      }) };
    });
    const page = {
      waitForResponse,
      goto: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    const browser = {
      contexts: vi.fn(() => [{ newPage: vi.fn(async () => page) }]),
      close: vi.fn(async () => {}),
    };
    const connect = vi.spyOn(chromium, "connectOverCDP").mockResolvedValue(browser as never);
    try {
      const fetcher = await openConversationFetcher("http://127.0.0.1:9222");
      const result = await fetcher.fetchConversation("42", new AbortController().signal);
      expect(result.tweets.map((tweet) => tweet["rest_id"])).toEqual(["42"]);
      expect(page.goto).toHaveBeenCalledWith("https://x.com/i/web/status/42", expect.any(Object));
      expect(anonymousFetch).not.toHaveBeenCalled();
      await fetcher.close();
      expect(page.close).toHaveBeenCalledOnce();
      expect(browser.close).toHaveBeenCalledOnce();
    } finally {
      connect.mockRestore();
      (globalThis as Record<string, unknown>)["fetch"] = originalFetch;
    }
  });
});
