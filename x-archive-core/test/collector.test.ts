import { describe, expect, it, vi } from "vitest";
import { delay, profileTimelineVariables, requestWithRetry } from "../src/collector.ts";

describe("profile timeline variables", () => {
  it("sends withVoice/withCommunity and fieldToggles defaults for the renamed operations", () => {
    expect(profileTimelineVariables("UserOriginalsTimeline", "100000000000000000", null))
      .toMatchObject({ userId: "100000000000000000", withVoice: true, withQuickPromoteEligibilityTweetFields: true });
    expect(profileTimelineVariables("UserRepliesTimeline", "100000000000000000", null))
      .toMatchObject({ userId: "100000000000000000", withVoice: true, withCommunity: true });
    expect(profileTimelineVariables("UserRepliesTimeline", "100000000000000000", "cursor-x"))
      .toMatchObject({ cursor: "cursor-x" });
    expect(profileTimelineVariables("UserTweets", "100000000000000000", null))
      .toEqual({ userId: "100000000000000000", count: 20, includePromotedContent: false });
  });
});

describe("delay", () => {
  it("immediately cancels an interrupted retry delay", async () => {
    const abort = new AbortController();
    const result = delay(60_000, abort.signal);
    abort.abort();
    await expect(result).rejects.toThrow("Stopped by user");
  });
});

describe("requestWithRetry", () => {
  it("waits out more than five rate limits instead of abandoning the scan", async () => {
    vi.useFakeTimers();
    const originalFetch = globalThis.fetch;
    let attempts = 0;
    (globalThis as Record<string, unknown>)["fetch"] = async () => {
      attempts++;
      if (attempts <= 6) {
        return new Response("{}", {
          status: 429,
          headers: { "x-rate-limit-reset": String(Math.ceil(Date.now() / 1000) + 60) },
        });
      }
      return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
    };
    try {
      const notes: string[] = [];
      const deps = {
        credentials: async () => ({ authorization: "Bearer token", queryIds: { Bookmarks: "AbC_123" }, features: {} }),
        session: async () => ({ userId: "123", csrfToken: "csrf" }),
      };
      const result = requestWithRetry(deps, "123", "Bookmarks", { count: 100 }, new AbortController().signal, (text) => notes.push(text));
      for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(15 * 60_000);
      await expect(result).resolves.toEqual({ data: { ok: true } });
      expect(attempts).toBe(7);
      expect(notes.filter((text) => text.includes("rate_limit"))).toHaveLength(6);
    } finally {
      (globalThis as Record<string, unknown>)["fetch"] = originalFetch;
      vi.useRealTimers();
    }
  });
});
