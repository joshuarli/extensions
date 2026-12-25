import { expect, test } from "playwright/test";
import { respondWithJson, withInstalledX } from "./installed-x.ts";

const statusUrl = "https://x.com/alice/status/2";

function tweet(id: string, text: string, parent: string | null) {
  return {
    entryId: `tweet-${id}`,
    content: { itemContent: { tweet_results: { result: {
      __typename: "Tweet",
      rest_id: id,
      core: { user_results: { result: { rest_id: "7", core: { screen_name: "alice", name: "Alice" } } } },
      legacy: {
        full_text: text,
        conversation_id_str: "1",
        created_at: `Tue Nov 17 12:0${id}:00 +0000 2026`,
        in_reply_to_status_id_str: parent,
        ...(id === "1" ? { extended_entities: { media: [{ type: "photo", media_url_https: "https://pbs.twimg.com/media/a.png" }] } } : {}),
      },
    } } } },
  };
}

test("installed suite saves an X thread on the first click and its pictures open from disk", async () => {
  let pageLoads = 0;
  await withInstalledX((url, response) => {
    if (url.pathname === "/i/api/graphql/abc/TweetDetail") {
      const variables = JSON.parse(url.searchParams.get("variables") ?? "{}") as { cursor?: string };
      const entries = variables.cursor === "more"
        ? [tweet("3", "Reply on the second page", "2")]
        : [tweet("1", "Root post", null), tweet("2", "Requested post", "1"),
          { entryId: "cursor-bottom", content: { cursorType: "Bottom", value: "more" } }];
      respondWithJson(response, {
        data: { threaded_conversation_with_injections_v2: { instructions: [{ type: "TimelineAddEntries", entries }] } },
      });
    } else if (url.pathname === "/alice/status/2") {
      pageLoads += 1;
      // The first load stands for a post opened before the suite was installed: no request is captured.
      const request = `<script>fetch("/i/api/graphql/abc/TweetDetail?variables=%7B%7D&features=%7B%7D", { headers: { authorization: "Bearer stub" } })</script>`;
      response.writeHead(200, { "content-type": "text/html" }).end(`<title>X</title>${pageLoads === 1 ? "" : request}`);
    } else {
      response.writeHead(404).end();
    }
  }, async ({ context, extensionId, openLatestDownload }) => {
    const status = await context.newPage();
    await status.goto(statusUrl);
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/options.html`);
    const started = await page.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((entry) => entry.url === url);
      if (tab?.id === undefined) throw new Error("X tab not found");
      return { tabId: tab.id, reply: await chrome.runtime.sendMessage({ kind: "x-thread/archive", tabId: tab.id, tweetId: "2" }) as unknown };
    }, statusUrl);
    expect(started.reply).toEqual({ ok: true });
    await expect.poll(() => page.evaluate(async (tabId) => {
      const reply = await chrome.runtime.sendMessage({ kind: "x-thread/progress", tabId }) as { progress: { active: boolean; title: string } };
      return reply.progress.title;
    }, started.tabId), { timeout: 20_000 }).toMatch(/^X thread saved: /u);
    expect(pageLoads).toBe(2);

    const viewer = await openLatestDownload(page);
    await expect(viewer.locator("article")).toHaveCount(3);
    await expect(viewer.locator("article").last()).toContainText("Reply on the second page");
    await expect.poll(() => viewer.locator("figure img").evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1);
  });
});
