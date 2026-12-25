import { describe, expect, it } from "vitest";
import type { ProfileInfo, RawBookmark } from "../src/parser.ts";
import { pictureUrl, profilePageHtml, type ProfileSnapshot, type ReadImage } from "../src/profile-html.ts";

const profile: ProfileInfo = {
  user_id: "1", screen_name: "alice", name: "Alice <3", profile_image_url: null,
  description: "Bio", followers_count: 0, verified: false,
};

function post(id: string, createdAt: string, fields: Partial<RawBookmark> = {}): RawBookmark {
  return {
    tweet_id: id, sort_index: null, status: "available", full_text: `Post ${id}`, created_at: createdAt,
    author: { user_id: "1", screen_name: "alice", name: "Alice" },
    folder_ids: [], observed_at: "2026-12-01T00:00:00.000Z", ...fields,
  };
}

async function page(snapshot: Partial<ProfileSnapshot>, readImage: ReadImage = async () => null): Promise<string> {
  const chunks: string[] = [];
  for await (const chunk of profilePageHtml({
    profile, posts: [], context: [], capturedAtIso: "2026-12-25T12:00:00.000Z", stoppedEarly: false, ...snapshot,
  }, readImage)) chunks.push(chunk);
  return chunks.join("");
}

const ids = (html: string) => [...html.matchAll(/<article class="[^"]*" id="post-(\d+)"/gu)].map((match) => match[1]);
const bob = { user_id: "2", screen_name: "bob", name: "Bob" };

describe("profile page", () => {
  it("puts the newest conversation first and each reply under its parent", async () => {
    const html = await page({
      posts: [
        post("10", "2025-03-01T12:00:00.000Z"),
        post("20", "2026-06-01T12:00:00.000Z"),
        post("31", "2026-07-02T12:00:00.000Z", { in_reply_to_tweet_id: "30" }),
        post("33", "2026-07-03T12:00:00.000Z", { in_reply_to_tweet_id: "31" }),
        post("32", "2026-07-02T18:00:00.000Z", { in_reply_to_tweet_id: "30" }),
      ],
      context: [post("30", "2026-07-01T12:00:00.000Z", { author: bob })],
    });
    expect(ids(html)).toEqual(["30", "31", "33", "32", "20", "10"]);
    expect(html.match(/<section class="conversation">/gu)).toHaveLength(3);
    expect([...html.matchAll(/<h2 class="year" id="year-(\d+)">/gu)].map((match) => match[1])).toEqual(["2026", "2025"]);
    expect(html).toContain('<a href="#year-2025">2025</a>');
    expect(html).toContain('<a class="context" href="#post-30">Replying to @bob</a>');
    expect(html.match(/<span class="name">/gu)).toHaveLength(1);
  });

  it("links to X when the parent of a reply is not in the file", async () => {
    const html = await page({ posts: [post("5", "2026-06-01T12:00:00.000Z", {
      in_reply_to_tweet_id: "4", in_reply_to_user_id: "2",
      entities: { mentions: [{ screen_name: "bob", user_id: "2" }] },
    })] });
    expect(html).toContain('<a class="context" href="https://x.com/i/status/4" rel="noreferrer">Replying to @bob</a>');
  });

  it("dates a repost by when it was reposted and credits the original author", async () => {
    const reposted = String((BigInt(Date.parse("2026-08-05T12:00:00.000Z")) - 1_288_834_974_657n) << 22n);
    const html = await page({ posts: [
      post(reposted, "2019-01-02T12:00:00.000Z", { author: bob, repost_of: "9" }),
      post("20", "2026-06-01T12:00:00.000Z"),
    ] });
    expect(ids(html)).toEqual([reposted, "20"]);
    expect(html).not.toContain("year-2019");
    expect(html).toContain("Reposted Aug 5");
    expect(html).toContain('href="https://x.com/bob/status/9"');
  });

  it("stores each picture once, fetches nothing from the network and marks nothing for a failed one", async () => {
    const photo = { type: "photo", url: "https://pbs.twimg.com/media/a.jpg?format=jpg&name=orig", width: 40, height: 30 };
    const html = await page({ posts: [
      post("1", "2026-06-01T12:00:00.000Z", { media: [photo] }),
      post("2", "2026-06-02T12:00:00.000Z", { media: [photo, { type: "photo", url: "https://pbs.twimg.com/media/gone.jpg" }] }),
    ] }, async (url) => url === photo.url ? { data: new Uint8Array([1, 2, 3]), mime: "image/jpeg" } : null);
    expect(html.match(/data-image="0"/gu)).toHaveLength(2);
    expect(html).toContain('<script type="text/plain" id="image-0" data-type="image/jpeg">AQID</script>');
    expect(html).not.toContain('id="image-1"');
    expect(html).toContain("aspect-ratio:40/30");
    expect(html).not.toMatch(/ src="https?:/u);
  });

  it("says how many posts are absent and when the download was stopped", async () => {
    const posts = [post("1", "2026-06-01T12:00:00.000Z")];
    const partial = await page({ posts, profile: { ...profile, posts_count: 2_001 }, stoppedEarly: true });
    expect(partial).toContain("1 post from June 2026");
    expect(partial).toContain("X counts 2,001 posts on this account, so 2,000 are not in this file.");
    expect(partial).toContain("The download was stopped before the end.");
    const whole = await page({ posts, profile: { ...profile, posts_count: 1 } });
    expect(whole).not.toContain("not in this file");
    expect(whole).not.toContain("stopped");
  });

  it("escapes names and post text", async () => {
    const html = await page({ posts: [post("1", "2026-06-01T12:00:00.000Z", { full_text: "</script><script>alert(1)</script>" })] });
    expect(html).toContain("<h1>Alice &lt;3</h1>");
    expect(html).not.toContain("<script>alert(1)");
  });
});

describe("pictureUrl", () => {
  it("asks for the medium rendition of an original photo and leaves other pictures alone", () => {
    expect(pictureUrl("https://pbs.twimg.com/media/a?format=jpg&name=orig")).toBe("https://pbs.twimg.com/media/a?format=jpg&name=medium");
    expect(pictureUrl("https://pbs.twimg.com/profile_images/1/a_x96.jpg")).toBe("https://pbs.twimg.com/profile_images/1/a_x96.jpg");
  });
});
