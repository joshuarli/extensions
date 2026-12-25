import { describe, expect, it, vi } from "vitest";
import type { ProfileScanState } from "../src/storage.ts";
import { collectProfile, collectTimeline, delay, profileTimelineVariables, requestWithRetry } from "../src/collector.ts";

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

describe("collectTimeline", () => {
  it("drops a saved cursor X rejects and restarts the scan from the newest page", async () => {
    vi.useFakeTimers();
    const originalFetch = globalThis.fetch;
    const seen: string[] = [];
    (globalThis as Record<string, unknown>)["fetch"] = async (input: string | URL | Request) => {
      const stale = String(input).includes("stale-cursor");
      seen.push(stale ? "stale" : "fresh");
      if (stale) return new Response(JSON.stringify({ errors: [{ message: "BadRequest: BadRequest" }] }), { status: 200 });
      return new Response(JSON.stringify({ data: { bookmark_timeline_v2: { timeline: {
        instructions: [{ type: "TimelineAddEntries", entries: [] }],
      } } } }), { status: 200 });
    };
    try {
      const notes: string[] = [];
      const checkpoints: Array<string | null> = [];
      const result = collectTimeline({
        userId: "123",
        store: {
          savePage: async () => {},
          saveFolders: async () => {},
          loadState: async () => null,
          saveState: async () => {},
        },
        deps: {
          credentials: async () => ({ authorization: "Bearer token", queryIds: { Bookmarks: "AbC_123" }, features: {} }),
          session: async () => ({ userId: "123", csrfToken: "csrf" }),
          currentUserId: async () => "123",
          readProfileTarget: async () => null,
          writeProfileTarget: async () => {},
        },
        signal: new AbortController().signal,
        report: (text) => notes.push(text),
        resumeCursors: { Bookmarks: "stale-cursor" },
        checkpoint: async (_key, cursor) => { checkpoints.push(cursor); },
        stopWhenAllKnown: async () => true,
      }, "Bookmarks");
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      await expect(result).resolves.toBe(0);
      expect(notes.some((text) => text.includes("rejected the saved cursor"))).toBe(true);
      expect(checkpoints[0]).toBeNull();
      expect(seen).toEqual(["stale", "stale", "stale", "stale", "stale", "stale", "fresh"]);
    } finally {
      (globalThis as Record<string, unknown>)["fetch"] = originalFetch;
      vi.useRealTimers();
    }
  });
});

describe("collectProfile", () => {
  const lookup = { data: { user: { result: {
    rest_id: "7",
    core: { screen_name: "alice", name: "Alice" },
    avatar: { image_url: "https://pbs.twimg.com/profile_images/1/a_normal.jpg" },
    profile_bio: { description: "Bio" },
    relationship_counts: { followers: 12 },
    tweet_counts: { tweets: 3400 },
  } } } };
  const emptyTimeline = { data: { user: { result: { __typename: "User", timeline: { timeline: { instructions: [] } } } } } };

  const everyTab = { UserByScreenName: "a", UserOriginalsTimeline: "b", UserRepliesTimeline: "c", UserRepostsTimeline: "d" };

  async function collectWith(
    respond: (operation: string) => unknown,
    queryIds: Record<string, string> = everyTab,
  ): Promise<ProfileScanState> {
    const originalFetch = globalThis.fetch;
    (globalThis as Record<string, unknown>)["fetch"] = async (input: string | URL | Request) =>
      new Response(JSON.stringify(respond(new URL(String(input)).pathname.split("/").at(-1) ?? "")), { status: 200 });
    try {
      return await collectProfile({
        userId: "123",
        store: { savePage: async () => {}, loadState: async () => null, saveState: async () => {} },
        deps: {
          credentials: async () => ({
            authorization: "Bearer token",
            queryIds,
            features: {},
          }),
          session: async () => ({ userId: "123", csrfToken: "csrf" }),
          currentUserId: async () => "123",
          readProfileTarget: async () => ({ targetUserId: "7", screenName: "alice", operation: "UserOriginalsTimeline" as const, capturedAt: "" }),
          writeProfileTarget: async () => {},
        },
        signal: new AbortController().signal,
        report: () => {},
      });
    } finally {
      (globalThis as Record<string, unknown>)["fetch"] = originalFetch;
    }
  }

  it("records who the profile belongs to, which X no longer sends with the timeline", async () => {
    const state = await collectWith((operation) => operation === "UserByScreenName" ? lookup : emptyTimeline);
    expect(state).toMatchObject({ posts: "complete", reason: "complete", profile: {
      user_id: "7", screen_name: "alice", name: "Alice", description: "Bio", followers_count: 12, posts_count: 3400,
      profile_image_url: "https://pbs.twimg.com/profile_images/1/a_normal.jpg",
    } });
  });

  it("reads every captured tab and names the ones that are missing", async () => {
    const requested: string[] = [];
    const respond = (operation: string) => {
      requested.push(operation);
      return operation === "UserByScreenName" ? lookup : emptyTimeline;
    };
    await collectWith(respond);
    expect(requested).toEqual(["UserByScreenName", "UserOriginalsTimeline", "UserRepliesTimeline", "UserRepostsTimeline"]);
    const { UserRepostsTimeline: _reposts, ...withoutReposts } = everyTab;
    expect(await collectWith(respond, withoutReposts)).toMatchObject({ reason: "complete_without_reposts" });
  });

  it("still collects the posts when X does not describe the profile", async () => {
    const state = await collectWith((operation) => operation === "UserByScreenName" ? { data: {} } : emptyTimeline);
    expect(state).toMatchObject({ posts: "complete", profile: { user_id: "7", screen_name: null } });
  });
});

describe("requestWithRetry", () => {
  it("retries transient X GraphQL errors before failing the scan", async () => {
    vi.useFakeTimers();
    const originalFetch = globalThis.fetch;
    let attempts = 0;
    (globalThis as Record<string, unknown>)["fetch"] = async () => {
      attempts++;
      if (attempts <= 2) return new Response(JSON.stringify({ errors: [{ message: "Dependency: Unspecified" }] }), { status: 200 });
      return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
    };
    try {
      const deps = {
        credentials: async () => ({ authorization: "Bearer token", queryIds: { Bookmarks: "AbC_123" }, features: {} }),
        session: async () => ({ userId: "123", csrfToken: "csrf" }),
      };
      const result = requestWithRetry(deps, "123", "Bookmarks", { count: 100 }, new AbortController().signal, () => {});
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      await expect(result).resolves.toEqual({ data: { ok: true } });
      expect(attempts).toBe(3);
    } finally {
      (globalThis as Record<string, unknown>)["fetch"] = originalFetch;
      vi.useRealTimers();
    }
  });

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
