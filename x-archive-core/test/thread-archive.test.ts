import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseStatusTweetId } from "../src/status-url.ts";
import { collectReplies, includesPost, postsFromConversation } from "../src/thread-posts.ts";
import { renderThreadMarkdown } from "../src/thread-markdown.ts";
import { buildThreadOnefilePayload } from "../src/thread-onefile.ts";
import { extractConversationTweets, extractReplyPage, type ConversationPage } from "../src/conversation.ts";
import type { RawBookmark } from "../src/parser.ts";
import { assembleCapture } from "../../onefile-cli/reference/save.ts";
import { ONEFILE_LOADER_SOURCE } from "../../lib/generated/assets.ts";

const fixtureHtml = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../x-archive-cli/test/fixtures/conversation-page.html"),
  "utf8",
);

function post(id: string, fields: Partial<RawBookmark>): RawBookmark {
  return {
    tweet_id: id,
    sort_index: null,
    status: "available",
    full_text: `Post ${id}`,
    created_at: "2026-11-17T12:00:00.000Z",
    author: { user_id: "1", screen_name: "alice", name: "Alice" },
    folder_ids: [],
    observed_at: "2026-11-17T13:00:00.000Z",
    ...fields,
  };
}

function threadHtml(posts: readonly RawBookmark[]): string {
  return buildThreadOnefilePayload(posts, "https://x.com/alice/status/1", 0).pageHtml;
}

describe("parseStatusTweetId", () => {
  it("reads status ids from X permalink shapes", () => {
    expect(parseStatusTweetId("https://x.com/danveloper/status/2136163404654186535")).toBe("2136163404654186535");
    expect(parseStatusTweetId("https://x.com/i/web/status/42")).toBe("42");
    expect(parseStatusTweetId("https://x.com/home")).toBeNull();
  });
});

function replyPage(ids: readonly string[], cursor?: string, ended = false): unknown {
  return { data: { threaded_conversation_with_injections_v2: { instructions: [
    { type: "TimelineAddEntries", entries: [
      ...ids.map((id) => ({ entryId: `tweet-${id}`, content: { itemContent: { tweet_results: { result: { rest_id: id } } } } })),
      ...(cursor ? [{ entryId: "cursor-bottom", content: { cursorType: "Bottom", value: cursor } }] : []),
    ] },
    ...(ended ? [{ type: "TimelineTerminateTimeline", direction: "Bottom" }] : []),
  ] } } };
}

describe("thread replies", () => {
  const ids = (page: ConversationPage) => page.tweets.map((tweet) => tweet["rest_id"]);

  it("recognizes a payload that belongs to another post", () => {
    const page = extractConversationTweets(fixtureHtml);
    expect(includesPost(page, "9000000000000000010")).toBe(true);
    expect(includesPost(page, "1111111111111111111")).toBe(false);
  });

  it("follows cursors until X returns no new replies", async () => {
    const pages: Record<string, unknown> = { a: replyPage(["2", "3"], "b"), b: replyPage(["3"], "c") };
    const result = await collectReplies(
      extractReplyPage(replyPage(["1"], "a")),
      async (cursor) => extractReplyPage(pages[cursor]),
      10,
    );
    expect(ids(result.page)).toEqual(["1", "2", "3"]);
    expect(result.missingReplies).toBeNull();
  });

  it("ignores the bottom cursor of a timeline X has ended", () => {
    expect(extractReplyPage(replyPage(["1"], "a", true)).cursors).toEqual([]);
  });

  it("keeps what it has and says so when a page fails or the limit is reached", async () => {
    const first = extractReplyPage(replyPage(["1"], "a"));
    const failed = await collectReplies(first, async () => { throw new Error("rate limited"); }, 10);
    expect(ids(failed.page)).toEqual(["1"]);
    expect(failed.missingReplies).toBe("rate limited");
    let next = 1;
    const limited = await collectReplies(first, async () => {
      next += 1;
      return extractReplyPage(replyPage([String(next)], `cursor-${next}`));
    }, 2);
    expect(ids(limited.page)).toEqual(["1", "2", "3"]);
    expect(limited.missingReplies).not.toBeNull();
    const posts = [post("1", {})];
    expect(buildThreadOnefilePayload(posts, "https://x.com/alice/status/1", 0, true).pageHtml)
      .toContain("Some replies are missing.");
    expect(threadHtml(posts)).not.toContain("Some replies are missing.");
  });

  it("drops posts from other conversations, such as promoted ones", () => {
    const tweet = (id: string, conversation: string) => ({
      rest_id: id,
      legacy: { full_text: id, conversation_id_str: conversation, created_at: "Tue Nov 17 12:00:00 +0000 2026" },
    });
    const posts = postsFromConversation(
      { tweets: [tweet("1", "1"), tweet("2", "1"), tweet("9", "9")], cursors: [] }, "2", "2026-11-17T13:00:00.000Z",
    );
    expect(posts.map((entry) => entry.tweet_id)).toEqual(["1", "2"]);
  });
});

describe("thread archive rendering", () => {
  it("orders posts chronologically and renders markdown plus a self-contained html file", () => {
    const observedAt = "2026-11-17T00:00:00.000Z";
    const page = extractConversationTweets(fixtureHtml);
    const posts = postsFromConversation(page, "9000000000000000010", observedAt);
    expect(posts.map((post) => post.tweet_id)).toEqual([
      "9000000000000000010",
      "9000000000000000011",
      "9000000000000000012",
    ]);
    const markdown = renderThreadMarkdown(posts);
    expect(markdown).toContain("invent the examples");
    expect(markdown).toContain("Reply");
    const { pageHtml } = buildThreadOnefilePayload(
      posts,
      "https://x.com/example_author/status/9000000000000000010",
      Date.parse(observedAt),
    );
    expect(pageHtml.match(/<article /gu)).toHaveLength(3);
    expect(pageHtml).toContain('<div class="text">Patriot</div>');
    expect(pageHtml).toContain('<div class="text">i have a very large amount');
    expect(pageHtml).toContain('<script id="x-thread-markdown" type="text/plain"># Example Author: invent the examples');
  });

  it("links entities, keeps meaningful mentions and drops links that repeat the card", () => {
    const html = threadHtml([post("1", {
      full_text: "@bob is right &amp; so is @carol <b> https://t.co/doc https://t.co/card",
      entities: {
        urls: [
          { url: "https://t.co/doc", expanded_url: "https://example.com/doc?a=1&b=2", display_url: "example.com/doc" },
          { url: "https://t.co/card", expanded_url: "https://www.example.com/card", display_url: "example.com/card" },
        ],
        mentions: [{ screen_name: "bob" }],
      },
      card: { title: "Card title", url: "https://t.co/card", description: "About it" },
    })]);
    expect(html).toContain(
      '<div class="text"><a class="mention" href="https://x.com/bob" rel="noreferrer">@bob</a> is right &amp; so is @carol &lt;b&gt; '
      + '<a href="https://example.com/doc?a=1&amp;b=2" rel="noreferrer">example.com/doc</a></div>',
    );
    expect(html).toContain('<a class="card" href="https://www.example.com/card" rel="noreferrer"><strong>Card title</strong>');
  });

  it("never emits a link with a non-HTTP scheme or lets post text close the Markdown script", () => {
    const html = threadHtml([post("1", {
      full_text: "https://t.co/bad </script><script>alert(1)</script>",
      entities: { urls: [{ url: "https://t.co/bad", expanded_url: "javascript:alert(1)", display_url: "bad" }] },
    })]);
    expect(html).not.toContain('href="javascript:');
    expect(html.match(/<\/script>/gu)).toHaveLength(1);
  });

  it("groups consecutive posts by one author and names the parent of an out-of-order reply", () => {
    const bob = { user_id: "2", screen_name: "bob", name: "Bob" };
    const html = threadHtml([
      post("1", {}),
      post("2", { in_reply_to_tweet_id: "1" }),
      post("3", { in_reply_to_tweet_id: "2", author: bob }),
      post("4", { in_reply_to_tweet_id: "1", author: bob }),
    ]);
    const articles = html.split("<article ").slice(1);
    expect(articles.map((article) => article.includes('class="name"'))).toEqual([true, false, true, true]);
    expect(articles[3]).toContain('<a class="context" href="#post-1">Replying to @alice</a>');
    expect(articles[2]).not.toContain("Replying to");
  });

  it("bundles each picture once, including avatars and quoted media", () => {
    const author = {
      user_id: "1", screen_name: "alice", name: "Alice",
      profile_image_url: "https://pbs.twimg.com/profile_images/1/a_normal.jpg",
    };
    const quoted = post("9", { media: [{ type: "photo", url: "https://pbs.twimg.com/media/q.jpg" }] });
    const payload = buildThreadOnefilePayload([
      post("1", { author, quoted_tweet: quoted }),
      post("2", { author, created_at: "2026-11-18T12:00:00.000Z" }),
    ], "https://x.com/alice/status/1", 0);
    expect(payload.resources.map((resource) => resource.url)).toEqual([
      "https://pbs.twimg.com/profile_images/1/a_x96.jpg",
      "https://pbs.twimg.com/media/q.jpg",
    ]);
    expect(payload.pageHtml.match(/src="onefile-resource-0"/gu)).toHaveLength(2);
    expect(payload.pageHtml).toContain('src="onefile-resource-1"');
  });

  it("assembles a standard onefile polyglot archive", async () => {
    const observedAt = "2026-11-17T00:00:00.000Z";
    const capturedAtMs = Date.parse(observedAt);
    const page = extractConversationTweets(fixtureHtml);
    const posts = postsFromConversation(page, "9000000000000000010", observedAt);
    const sourceUrl = "https://x.com/example_author/status/9000000000000000010";
    const payload = buildThreadOnefilePayload(posts, sourceUrl, capturedAtMs);
    expect(payload.pageHtml).toContain('id="x-thread-markdown"');
    expect(payload.title).toContain("X thread");
    const archive = await assembleCapture(
      payload,
      ONEFILE_LOADER_SOURCE,
      async () => ({ data: new Uint8Array([137, 80, 78, 71]), mime: "image/png" }),
    );
    expect(archive.filename).toMatch(/\.u\.zip\.html$/u);
    expect(archive.bytes.byteLength).toBeGreaterThan(500);
  });
});
