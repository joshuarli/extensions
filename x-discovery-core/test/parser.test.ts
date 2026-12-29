import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseUserList } from "../../x-archive-core/src/parser.ts";
import { decodeHomePage, decodeProfilePage } from "../../x-discovery-cli/src/home.ts";
import { parseHomeTimeline as reference, parseProfileSample, type ParsedHomeTimeline } from "../src/parser.ts";

const fixture: unknown = JSON.parse(
  readFileSync(new URL("./fixtures/home-timeline.json", import.meta.url), "utf8"),
);
const now = "2026-11-24T00:00:00.000Z";

function parseHomeTimeline(data: unknown, observedAt: string): ParsedHomeTimeline {
  const parsed = decodeHomePage(data, observedAt);
  expect(parsed).toEqual(reference(data, observedAt));
  return parsed;
}

function valid(result: ParsedHomeTimeline) {
  if (!result.valid) throw new Error(result.detail);
  return result;
}

describe("parseHomeTimeline", () => {
  const page = (entries: unknown[]) => ({
    data: { home: { home_timeline_urt: { instructions: [{ type: "TimelineAddEntries", entries }] } } },
  });
  const item = (result: unknown) => ({
    content: { entryType: "TimelineTimelineItem", itemContent: { tweet_results: { result } } },
  });
  const tweet = (id: string) => ({
    rest_id: id,
    core: { user_results: { result: { legacy: { id_str: "2", screen_name: "name" + id } } } },
    legacy: { full_text: "post " + id, in_reply_to_status_id_str: "0", entities: { urls: [{ url: "https://t.co/a" }] } },
  });

  it("matches relationship priority and preserves the outer tweet ID for reposts", () => {
    const quote = { ...tweet("2"), legacy: { ...tweet("2").legacy, favorite_count: 2.5 }, quoted_status_result: { result: tweet("3") } };
    const repost = { ...tweet("4"), retweeted_status_result: { result: quote } };
    const parsed = valid(parseHomeTimeline(page([
      item(tweet("1")), item(quote), item(repost), item({ __typename: "TweetPreviewDisplay", tweet: tweet("5") }),
      item({ __typename: "TweetTombstone" }), item({ __typename: "TweetWithVisibilityResults" }),
      item({ core: { user_results: { result: { __typename: "UserUnavailable" } } } }),
    ]), now));
    expect(parsed.posts.map(post => post.relationship?.kind)).toEqual(["reply", "quote", "repost", "reply"]);
    expect(parsed.accounting.unavailable).toBe(3);
    expect(parsed.posts[2]?.favorite_count).toBe(2.5);
  });

  it("keeps exact failure diagnostics and counts for malformed entries", () => {
    for (const entries of [
      [item(tweet("1")), null], [item(7)], [{ content: { entryType: "TimelineTimelineModule" } }],
      [item({ rest_id: "1" }), item({})],
    ]) expect(parseHomeTimeline(page(entries), now).valid).toBe(false);
  });

  it("retains SDK decoding for documents outside the XSH JSON limits", () => {
    for (const payload of ["x".repeat(17 * 1024 * 1024), 1e20]) {
      const result = valid(parseHomeTimeline({ ...page([item(tweet("1"))]), payload }, now));
      expect(result.posts).toHaveLength(1);
    }
  });

  it("extracts organic posts, expanded links, relationship and the bottom cursor", () => {
    const parsed = valid(parseHomeTimeline(fixture, now));
    expect(parsed.nextCursor).toBe("cursor-bottom");
    expect(parsed.posts).toHaveLength(1);
    expect(parsed.posts[0]).toMatchObject({
      tweet_id: "100",
      author_id: "900",
      author_handle: "arthouse_dave",
      author_name: "Dave",
      relationship: { kind: "original", source_tweet_id: null, source_handle: null },
      observed_at: now,
    });
    expect(parsed.posts[0]?.full_text).toContain("Criterion");
    expect(parsed.posts[0]?.urls[0]?.url).toBe("https://drive.google.com/file/d/xyz/view");
    expect(parsed.accounting).toMatchObject({
      total: 5, posts: 1, cursors: 2, nonPost: 1, unavailable: 1, unsupported: 0, postBearingUnsupported: 0, modulePosts: 0,
    });
  });

  it("decodes conversation modules and counts their posts", () => {
    const tweet = (id: string) => ({
      __typename: "Tweet",
      rest_id: id,
      core: { user_results: { result: { __typename: "User", rest_id: "900", core: { screen_name: "dave" } } } },
      legacy: { full_text: "criterion" },
    });
    const data = {
      data: { home: { home_timeline_urt: { instructions: [{ type: "TimelineAddEntries", entries: [
        { entryId: "home-conversation-1", content: { entryType: "TimelineTimelineModule", items: [
          { item: { itemContent: { tweet_results: { result: tweet("9") } } } },
          { item: { itemContent: { tweet_results: { result: tweet("10") } } } },
        ] } },
      ] }] } } },
    };
    const result = valid(parseHomeTimeline(data, now));
    expect(result.posts.map((post) => post.tweet_id)).toEqual(["9", "10"]);
    expect(result.accounting).toMatchObject({ posts: 2, modulePosts: 2, postBearingUnsupported: 0 });
  });

  it("fails loudly when the timeline instruction is missing", () => {
    const result = parseHomeTimeline({ data: { home: {} } }, now);
    expect(result.valid).toBe(false);
    if (result.valid) throw new Error("expected failure");
    expect(result.detail).toContain("TimelineAddEntries");
  });

  it("rejects a non-array entries container instead of reporting an empty finished feed", () => {
    const data = { data: { home: { home_timeline_urt: { instructions: [
      { type: "TimelineAddEntries", entries: { unexpected: true } },
    ] } } } };
    const result = parseHomeTimeline(data, now);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.detail).toContain("entries array");
  });

  it("decodes visibility-wrapped tweets and counts unknown siblings individually", () => {
    const wrapped = (id: string) => ({
      __typename: "TweetWithVisibilityResults",
      tweet: {
        __typename: "Tweet",
        rest_id: id,
        core: { user_results: { result: { __typename: "User", rest_id: "900", core: { screen_name: "dave" } } } },
        legacy: { full_text: "film " + id },
      },
    });
    const direct = (id: string) => ({
      __typename: "Tweet",
      rest_id: id,
      core: { user_results: { result: { __typename: "User", rest_id: "900", core: { screen_name: "dave" } } } },
      legacy: { full_text: "film " + id },
    });
    const data = { data: { home: { home_timeline_urt: { instructions: [{ type: "TimelineAddEntries", entries: [
      { entryId: "tweet-1", content: { entryType: "TimelineTimelineItem", itemContent: { tweet_results: { result: direct("1") } } } },
      { entryId: "tweet-2", content: { entryType: "TimelineTimelineModule", items: [
        { item: { itemContent: { tweet_results: { result: wrapped("2") } } } },
        { item: { itemContent: { tweet_results: { result: { __typename: "MysteryTweet", rest_id: "3" } } } } },
      ] } },
    ] }] } } } };
    const result = parseHomeTimeline(data, now);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.accounting.posts).toBe(2);
      expect(result.accounting.postBearingUnsupported).toBe(1);
    }
  });

  it("decodes a mixed conversation module without dropping the wrapped sibling", () => {
    const tweet = (id: string) => ({
      __typename: "Tweet",
      rest_id: id,
      core: { user_results: { result: { __typename: "User", rest_id: "900", core: { screen_name: "dave" } } } },
      legacy: { full_text: "film " + id },
    });
    const data = { data: { home: { home_timeline_urt: { instructions: [{ type: "TimelineAddEntries", entries: [
      { entryId: "home-conversation-1", content: { entryType: "TimelineTimelineModule", items: [
        { item: { itemContent: { tweet_results: { result: tweet("9") } } } },
        { item: { itemContent: { tweet_results: { result: {
          __typename: "TweetWithVisibilityResults", tweet: tweet("10"),
        } } } } },
      ] } },
    ] }] } } } };
    const result = valid(parseHomeTimeline(data, now));
    expect(result.posts.map((post) => post.tweet_id)).toEqual(["9", "10"]);
    expect(result.accounting.postBearingUnsupported).toBe(0);
  });

  it("uses note text and note entities when a long post carries them", () => {
    const data = { data: { home: { home_timeline_urt: { instructions: [{ type: "TimelineAddEntries", entries: [
      { entryId: "tweet-1", content: { entryType: "TimelineTimelineItem", itemContent: { tweet_results: { result: {
        __typename: "Tweet",
        rest_id: "1",
        core: { user_results: { result: { __typename: "User", rest_id: "900", core: { screen_name: "dave" } } } },
        legacy: { full_text: "short" },
        note_tweet: { note_tweet_results: { result: {
          text: "A long arthouse note with a mirror https://t.co/abc",
          entity_set: { urls: [{ url: "https://t.co/abc", expanded_url: "https://mega.nz/file/one", display_url: "mega.nz" }] },
        } } },
      } } } } },
    ] }] } } } };
    const result = valid(parseHomeTimeline(data, now));
    expect(result.posts[0]?.full_text).toContain("A long arthouse note");
    expect(result.posts[0]?.urls[0]?.url).toBe("https://mega.nz/file/one");
  });
});

describe("parseUserList", () => {
  const listPage = (entries: unknown[]) => ({
    data: { user: { result: { timeline: { timeline: { instructions: [{ type: "TimelineAddEntries", entries }] } } } } },
  });

  it("extracts users and the bottom cursor and accounts for unsupported entries", () => {
    const data = listPage([
      { entryId: "user-1", content: { entryType: "TimelineTimelineItem", itemContent: { user_results: { result: {
        __typename: "User", rest_id: "1", core: { screen_name: "dave", name: "Dave" },
      } } } } },
      { entryId: "module-1", content: { entryType: "TimelineTimelineModule", items: [] } },
      { entryId: "cursor-bottom", content: { entryType: "TimelineTimelineCursor", cursorType: "Bottom", value: "next" } },
    ]);
    const result = parseUserList(data, now);
    expect(result).toMatchObject({ valid: true, nextCursor: "next", unsupported: 1 });
    expect(result.users).toEqual([{ user_id: "1", handle: "dave", name: "Dave", observed_at: now }]);
  });

  it("fails loudly when the user list envelope is missing", () => {
    const result = parseUserList({ data: { user: {} } }, now);
    expect(result.valid).toBe(false);
    expect(result.detail).toContain("TimelineAddEntries");
  });
});

describe("profile samples", () => {
  it("matches module errors, visibility wrappers, authors and codec fallback", () => {
    const sample = (result: unknown, entryId?: string) => {
      const item = { entryId, item: { itemContent: { tweet_results: { result } } } };
      const entries = [{ entryId: "profile-conversation-1", content: { items: [item] } }];
      const instructions = [{ type: "TimelineAddEntries", entries }];
      return { data: { user: { result: { timeline: { timeline: { instructions } } } } } };
    };
    const tweet = { rest_id: "8", core: { user_results: { result: { rest_id: "1", core: { screen_name: "actual", name: "Name" } } } } };
    const wrapped = sample({ __typename: "TweetWithVisibilityResults", tweet }, "part-tweet-8");
    for (const data of [
      {}, sample({}), sample({ __typename: "TweetTombstone" }), sample(tweet), sample(tweet, "part-tweet-"),
      sample({ ...tweet, rest_id: "" }, "part-tweet-8"), wrapped, { ...wrapped, extra: 1e20 },
    ]) {
      expect(decodeProfilePage(data, now, "1", "fallback")).toStrictEqual(parseProfileSample(data, now, "1", "fallback"));
    }
  });
});
