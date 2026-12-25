import { expect, test } from "playwright/test";
import { respondWithJson, withInstalledX } from "./installed-x.ts";

const user = {
  __typename: "User",
  rest_id: "7",
  core: { screen_name: "alice", name: "Alice" },
  avatar: { image_url: "https://pbs.twimg.com/profile_images/1/a_normal.png" },
  tweet_counts: { tweets: 5 },
};

function post(id: string, legacy: Record<string, unknown> = {}) {
  return {
    entryId: `tweet-${id}`, sortIndex: id,
    content: { itemContent: { tweet_results: { result: {
      __typename: "Tweet", rest_id: id,
      core: { user_results: { result: user } },
      legacy: { full_text: `Post ${id}`, conversation_id_str: id, created_at: `Tue Nov 17 12:0${id}:00 +0000 2026`, ...legacy },
    } } } },
  };
}

function timeline(entries: readonly unknown[]) {
  return { data: { user: { result: { __typename: "User", timeline: { timeline: {
    instructions: [{ type: "TimelineAddEntries", entries }],
  } } } } } };
}

const tabOperations = new Map([
  ["/alice", "UserOriginalsTimeline"], ["/alice/with_replies", "UserRepliesTimeline"], ["/alice/reposts", "UserRepostsTimeline"],
]);
const cursor = { entryId: "cursor-bottom-1", content: { value: "more" } };

function pageRequests(operations: readonly string[]): string {
  const calls = operations.map((operation) =>
    `fetch("/i/api/graphql/abc/${operation}?variables=%7B%7D&features=%7B%7D", { headers: { authorization: "Bearer stub" } });`);
  return `<title>X</title><script>${calls.join("")}</script>`;
}

for (const stopEarly of [false, true]) {
  test(`installed suite saves an X profile as one file${stopEarly ? " when stopped early" : ""}`, async () => {
    await withInstalledX((url, response) => {
      const more = (url.searchParams.get("variables") ?? "").includes("more");
      const operation = /^\/i\/api\/graphql\/abc\/(\w+)$/u.exec(url.pathname)?.[1];
      if (operation === "UserByScreenName") {
        respondWithJson(response, { data: { user: { result: user } } });
      } else if (operation === "UserOriginalsTimeline") {
        respondWithJson(response, timeline(more ? [post("1")] : [post("2", {
          extended_entities: { media: [{ type: "photo", media_url_https: "https://pbs.twimg.com/media/a.png" }] },
        }), cursor]));
      } else if (operation === "UserRepliesTimeline") {
        respondWithJson(response, timeline([post("3", { in_reply_to_status_id_str: "2" })]));
      } else if (operation === "UserRepostsTimeline") {
        const { itemContent } = post("9", { full_text: "Someone else's post" }).content;
        respondWithJson(response, timeline([post("4", { retweeted_status_result: itemContent.tweet_results })]));
      } else if (tabOperations.has(url.pathname)) {
        response.writeHead(200, { "content-type": "text/html" })
          .end(pageRequests(["UserByScreenName", tabOperations.get(url.pathname) ?? ""]));
      } else {
        response.writeHead(404).end();
      }
    }, async ({ context, extensionId, openLatestDownload }) => {
      const profilePage = await context.newPage();
      await profilePage.goto("https://x.com/alice");
      const popup = await context.newPage();
      await popup.addInitScript(() => {
        const query = chrome.tabs.query.bind(chrome.tabs);
        chrome.tabs.query = (async (filter: chrome.tabs.QueryInfo) => filter.active
          ? (await query({})).filter((tab) => tab.url === "https://x.com/alice") : query(filter)) as typeof chrome.tabs.query;
      });
      await popup.goto(`chrome-extension://${extensionId}/popup.html`);
      const pagesBefore = context.pages().length;
      await popup.getByRole("button", { name: "Download profile" }).click();
      const status = popup.locator("#status");
      if (stopEarly) {
        await expect(status).toContainText("Reading @alice: 1 posts", { timeout: 20_000 });
        await popup.getByRole("button", { name: "Stop and save" }).click();
      }
      await expect(status).toContainText(stopEarly ? "Saved with gaps (stopped early" : "Saved: X profile @alice", { timeout: 30_000 });
      await expect(popup.getByRole("button", { name: "Download profile" })).toBeEnabled();
      expect(context.pages()).toHaveLength(pagesBefore);

      const viewer = await openLatestDownload(popup);
      await expect(viewer.getByRole("heading", { name: "Alice" })).toBeVisible();
      if (stopEarly) {
        await expect(viewer.locator("article")).toHaveCount(1);
        await expect(viewer.locator(".facts")).toContainText("stopped before the end");
        return;
      }
      await expect(viewer.locator("article")).toHaveCount(4);
      await expect(viewer.locator("article")).toContainText(["Someone else's post", "Post 2", "Post 3", "Post 1"]);
      await expect(viewer.locator(".facts")).toContainText("so 1 is not in this file");
      await expect.poll(() => viewer.locator("figure img").evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1);
    });
  });
}
