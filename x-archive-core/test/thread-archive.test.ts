import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseStatusTweetId } from "../src/status-url.ts";
import { postsFromConversation } from "../src/thread-posts.ts";
import { renderThreadMarkdown } from "../src/thread-markdown.ts";
import { renderThreadArchive } from "../src/thread-render.ts";
import { buildThreadOnefilePayload } from "../src/thread-onefile.ts";
import { extractConversationTweets } from "../src/conversation.ts";
import { assembleCapture } from "../../onefile-cli/src/save.ts";
import { ONEFILE_LOADER_SOURCE } from "../../lib/generated/assets.ts";

const fixtureHtml = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../x-archive-cli/test/fixtures/conversation-page.html"),
  "utf8",
);

describe("parseStatusTweetId", () => {
  it("reads status ids from X permalink shapes", () => {
    expect(parseStatusTweetId("https://x.com/danveloper/status/2136163404654186535")).toBe("2136163404654186535");
    expect(parseStatusTweetId("https://x.com/i/web/status/42")).toBe("42");
    expect(parseStatusTweetId("https://x.com/home")).toBeNull();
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
    const archive = renderThreadArchive(
      posts,
      "https://x.com/example_author/status/9000000000000000010",
      observedAt,
    );
    expect(archive.html).toContain('id="x-thread-markdown"');
    expect(archive.html).toContain("<article class=\"thread\">");
    expect(archive.markdown).toContain("invent the examples");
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