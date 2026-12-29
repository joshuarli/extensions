import { describe, expect, it } from "vitest";
import { parseFolders, parseLikes, parseTimeline as referenceTimeline, parseUserList } from "../src/parser.ts";

import { decodeBookmarks, decodeFolders, decodeLikes, decodeUserList } from "../../x-archive-cli/src/lists.ts";

function parseTimeline(data: unknown, at: string) {
  const result = referenceTimeline(data, at);
  expect(decodeBookmarks(data, at)).toStrictEqual(result);
  return result;
}

const now = "2026-10-30T00:00:00.000Z";
const entry = (result: unknown, id = "123") => ({
  entryId: "tweet-" + id, sortIndex: "999", content: { itemContent: { tweet_results: { result } } },
});
const timeline = (instructions: unknown, key = "bookmark_timeline_v2") => ({
  data: { [key]: { timeline: { instructions } } },
});
const page = (entries: unknown[], key?: string) => timeline([{ type: "TimelineAddEntries", entries }], key);
const folderPage = (slice: unknown) => ({
  data: { viewer: { user_results: { result: { bookmark_collections_slice: slice } } } },
});
const cursor = { entryId: "cursor-bottom-0", content: { value: "next" } };

describe("bookmark timelines", () => {
  it("extracts long-form text, author, media and continuation cursor", () => {
    const data = page([entry({
      rest_id: "123",
      core: { user_results: { result: { core: { screen_name: "user", name: "Name" },
        avatar: { image_url: "https://example.com/avatar.jpg" } } } },
      note_tweet: { note_tweet_results: { result: { text: "Full text",
        entity_set: { urls: [{ expanded_url: "https://example.com" }] } } } },
      legacy: { full_text: "Truncated", extended_entities: {
        media: [{ type: "photo", media_url_https: "https://pbs.twimg.com/file.jpg" }],
      } },
    }), cursor]);
    const result = parseTimeline(data, now);
    expect(result.valid).toBe(true);
    expect(result.nextCursor).toBe("next");
    const post = result.bookmarks[0];
    expect(post?.full_text).toBe("Full text");
    expect(post?.author).toMatchObject({ screen_name: "user" });
    expect(post?.entities).toMatchObject({ urls: [{ expanded_url: "https://example.com" }] });
    expect(post?.media).toMatchObject([{ url: "https://pbs.twimg.com/file.jpg?format=jpg&name=orig" }]);
    expect(post?.metrics).toMatchObject({ likes: null, views: null });
  });

  it("normalizes quoted posts and keeps the reposting author", () => {
    const author = (name: string) => ({ core: { screen_name: name.toLowerCase(), name }, rest_id: "7" });
    const result = {
      rest_id: "123",
      core: { user_results: { result: author("Bob") } },
      legacy: {
        created_at: "Mon Jan 01 00:00:00 +0000 2024",
        full_text: "outer text",
        retweeted_status_result: { result: {
          rest_id: "8",
          core: { user_results: { result: author("Alice") } },
          legacy: { created_at: "Mon Jan 01 00:00:00 +0000 2024", full_text: "original text" },
          quoted_status_result: { result: {
            rest_id: "9",
            core: { user_results: { result: author("Carol") } },
            legacy: {
              created_at: "Wed Oct 10 20:19:24 +0000 2018",
              full_text: "quoted text",
              favorite_count: 7,
              entities: { urls: [{ expanded_url: "https://example.com" }] },
            },
          } },
        } },
      },
    };
    const post = parseTimeline(page([entry(result)]), now).bookmarks[0];
    expect(post?.repost_of).toBe("8");
    expect(post?.reposted_by).toMatchObject({ name: "Bob" });
    expect(post?.author).toMatchObject({ name: "Alice" });
    expect(post?.quoted_tweet).toMatchObject({
      tweet_id: "9",
      full_text: "quoted text",
      created_at: "Wed Oct 10 20:19:24 +0000 2018",
      author: { name: "Carol" },
      metrics: { likes: 7 },
    });
  });

  it("preserves tombstones and visibility wrappers", () => {
    for (const missing of [null, { __typename: "TweetTombstone" },
      { __typename: "TweetWithVisibilityResults", tweet: null }]) {
      const post = parseTimeline(page([entry(missing)]), now).bookmarks[0];
      expect(post).toMatchObject({ tweet_id: "123", status: "unavailable" });
    }
  });

  it("accepts folder timelines and skips unknown modules", () => {
    expect(parseTimeline(page([entry({ rest_id: "123" })], "bookmark_collection_timeline"), now).valid).toBe(true);
    expect(parseTimeline(page([{ entryId: "mystery" }]), now).valid).toBe(true);
  });

  it.each([
    { data: {}, detail: "timeline instructions are missing or not an array" },
    { data: timeline([{}]), detail: 'unsupported instruction "unknown"' },
    { data: timeline([{ type: "TimelineAddToModule" }]), detail: 'unsupported instruction "TimelineAddToModule"' },
    { data: page([null]), detail: "stream contained a non-object entry" },
    { data: page([{}]), detail: "timeline entry has no entryId" },
    {
      data: page([{ entryId: "tweet-", sortIndex: "1", content: { itemContent: {} } }]),
      detail: 'entry "tweet-" did not match the tweet shape',
    },
    {
      data: page([{ entryId: "cursor-bottom-0", content: { value: 1 } }]),
      detail: 'cursor entry "cursor-bottom-0" has no content.value',
    },
  ])("reports $detail", ({ data, detail }) => {
    expect(parseTimeline(data, now)).toEqual({ valid: false, bookmarks: [], nextCursor: null, detail });
  });

  it("matches native folder ordering, ID precedence and input range fallback", () => {
    for (const slice of [
      { items: [{ id: "1", name: "" }, { collection_id: "2", name: "二" }], slice_info: { next_cursor: "" } },
      { items: [{ id: "", collection_id: "2", name: "Saved" }] },
      { items: [{ id: 1, collection_id: "2", name: "Saved" }], extra: 1e20 },
    ]) {
      const data = folderPage(slice);
      expect(decodeFolders(data)).toStrictEqual(parseFolders(data));
    }
  });

  it("reads folders and their next cursor", () => {
    const result = parseFolders(folderPage({
      items: [{ id: "f1", name: "Research" }], slice_info: { next_cursor: "cursor" },
    }));
    expect(result).toEqual({ valid: true, folders: [{ id: "f1", name: "Research" }], nextCursor: "cursor" });
  });

  it("reads the collection ID fallback and an explicit final cursor", () => {
    expect(parseFolders(folderPage({
      items: [{ collection_id: "f2", name: "Saved" }], slice_info: { next_cursor: null },
    }))).toEqual({ valid: true, folders: [{ id: "f2", name: "Saved" }], nextCursor: null });
  });

  it.each([
    { label: "missing slice", slice: undefined },
    { label: "missing items", slice: {} },
    { label: "non-string cursor", slice: { items: [], slice_info: { next_cursor: 1 } } },
    { label: "missing ID", slice: { items: [{ name: "Unnamed" }] } },
    { label: "missing name after a valid folder", slice: { items: [{ id: "f1", name: "Research" }, { id: "f2" }] } },
    { label: "non-object item", slice: { items: [null] } },
  ])("rejects a folder page with $label", ({ slice }) => {
    expect(decodeFolders(folderPage(slice))).toStrictEqual(parseFolders(folderPage(slice)));
    expect(parseFolders(folderPage(slice))).toEqual({ valid: false, folders: [], nextCursor: null });
  });

  it("reads a replacement cursor from the older bookmark timeline", () => {
    const instructions = [
      { type: "TimelineAddEntries", entries: [cursor] },
      { type: "TimelineReplaceEntry", entry: { entryId: "cursor-bottom-1", content: { value: "replacement" } } },
    ];
    const data = timeline(instructions, "bookmark_timeline");
    expect(parseTimeline(data, now)).toEqual({
      valid: true, bookmarks: [], nextCursor: "replacement", terminated: false,
    });
  });

  it("rejects an instruction without entries after a valid cursor", () => {
    const instructions = [{ type: "TimelineAddEntries", entries: [cursor] }, { type: "TimelineAddEntries" }];
    const data = timeline(instructions);
    expect(parseTimeline(data, now)).toEqual({
      valid: false, bookmarks: [], nextCursor: null, detail: '"TimelineAddEntries" instruction has no entries array',
    });
  });
});

describe("timeline modules", () => {
  it("skips who-to-follow and other module entries but keeps posts and cursors", () => {
    const data = page([
      { entryId: "who-to-follow-123", sortIndex: "1", content: { entryType: "TimelineTimelineModule", displayType: "Vertical", items: [] } },
      entry({ rest_id: "123", legacy: { full_text: "kept" } }, "123"),
      { entryId: "ad-2122361160534589438", sortIndex: "2", content: { entryType: "TimelineTimelineModule" } },
      cursor,
    ]);
    const result = parseTimeline(data, now);
    expect(result.valid).toBe(true);
    expect(result.bookmarks.map((bookmark) => bookmark.tweet_id)).toEqual(["123"]);
    expect(result.nextCursor).toBe("next");
  });

  it("surfaces the terminate instruction as the end of the timeline", () => {
    const instructions = [{ type: "TimelineAddEntries", entries: [cursor] }, { type: "TimelineTerminateTimeline" }];
    const data = timeline(instructions);
    const result = parseTimeline(data, now);
    expect(result.valid).toBe(true);
    expect(result.terminated).toBe(true);
  });
});

describe("native collection pages", () => {
  it("uses both likes envelopes and distinguishes missing and null instructions", () => {
    const instructions = [
      { type: "TimelineClearCache" },
      { type: "TimelinePinEntry", entry: entry({ rest_id: "7", extra: { saved: true } }) },
      { type: "TimelineAddEntries", entries: [cursor] },
      { type: "TimelineTerminateTimeline" },
    ];
    for (const result of [
      null, { __typename: "User" }, { timeline_v2: { timeline: { instructions: null } } },
      { timeline: { timeline: { instructions } } }, { timeline_v2: { timeline: { instructions } } },
      { timeline: { timeline: { instructions: [{ type: "TimelinePinEntry" }] } } },
    ]) {
      const data = { data: { user: { result } } };
      expect(decodeLikes(data, now)).toStrictEqual(parseLikes(data, now));
    }
  });

  it("discards earlier posts and cursors for unsupported conversation modules", () => {
    for (const result of [{ __typename: "TweetTombstone" }, {}, { legacy: { user_id_str: "42" } }]) {
      const item = { entryId: "item", item: entry(result).content };
      const module = { entryId: "profile-conversation-7", content: { items: [null, item] } };
      const data = page([entry({ rest_id: "7" }), cursor, module]);
      expect(decodeBookmarks(data, now)).toStrictEqual(referenceTimeline(data, now));
    }
  });

  it("matches malformed wrappers, missing reposts and irregular metadata", () => {
    const data = page([
      entry({ __typename: "TweetPreviewDisplay", tweet: "broken" }),
      entry({ rest_id: "2", retweeted_status_result: { result: false } }),
      entry({ rest_id: "3", views: { count: "  +123 views" },
        legacy: { favorite_count: 1.5, entities: { media: [{ type: "photo", media_url_https: "" }] } },
        card: { legacy: { binding_values: [{ key: "", value: { string_value: "skip" } }] } } }),
    ]);
    expect(decodeBookmarks(data, now)).toStrictEqual(referenceTimeline(data, now));
  });

  it("preserves opaque fields beyond the native integer range", () => {
    const data = page([entry({ rest_id: "7", extra: 1e20 })]);
    expect(decodeBookmarks(data, now)).toStrictEqual(referenceTimeline(data, now));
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
    expect(decodeUserList(data, now)).toStrictEqual(result);
    expect(result).toMatchObject({ valid: true, nextCursor: "next", unsupported: 1 });
    expect(result.users).toEqual([{ user_id: "1", handle: "dave", name: "Dave", observed_at: now }]);
  });

  it("matches native duplicates, missing names, invalid users and the last bottom cursor", () => {
    const user = (id: string) => ({ content: { entryType: "TimelineTimelineItem", itemContent: {
      user_results: { result: { __typename: "User", rest_id: id, core: { screen_name: "a" } } },
    } } });
    const bottom = (value: unknown) => ({ content: { entryType: "TimelineTimelineCursor", cursorType: "Bottom", value } });
    const data = listPage([bottom("next"), user("1"), user(""), null, user("1"), bottom(42)]);
    data.data.user.result.timeline.timeline.instructions.push({ type: "TimelineAddEntries", entries: [user("2")] });
    for (const page of [data, {}, listPage([]), { ...data, extra: 1e20 }]) {
      expect(decodeUserList(page, now)).toStrictEqual(parseUserList(page, now));
    }
  });

  it("fails loudly when the user list envelope is missing", () => {
    const result = parseUserList({ data: { user: {} } }, now);
    expect(result.valid).toBe(false);
    expect(result.detail).toContain("TimelineAddEntries");
  });
});
