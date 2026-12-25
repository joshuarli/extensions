import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { chromium, expect, test, type BrowserContext } from "playwright/test";

const extensionPath = resolve("build/extension-suite");
const statusUrl = "https://x.com/alice/status/2";
const picture = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

async function selfSignedCertificate(directory: string): Promise<{ key: Buffer; cert: Buffer }> {
  const key = resolve(directory, "key.pem"), cert = resolve(directory, "cert.pem");
  await promisify(execFile)("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=x.com", "-keyout", key, "-out", cert,
  ]);
  return { key: await readFile(key), cert: await readFile(cert) };
}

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
  const profile = await mkdtemp(resolve(".work/tmp/mv3-x-profile-")),
    downloads = await mkdtemp(resolve(".work/tmp/mv3-x-downloads-"));
  let context: BrowserContext | undefined;
  let pageLoads = 0;
  // Playwright-fulfilled requests never reach chrome.webRequest, so X is a real local HTTPS server.
  const server = createServer(await selfSignedCertificate(profile), (request, response) => {
    const url = new URL(request.url ?? "/", "https://x.com");
    if (url.pathname.startsWith("/media/")) {
      response.writeHead(200, { "content-type": "image/png" }).end(picture);
    } else if (url.pathname === "/i/api/graphql/abc/TweetDetail") {
      const variables = JSON.parse(url.searchParams.get("variables") ?? "{}") as { cursor?: string };
      const entries = variables.cursor === "more"
        ? [tweet("3", "Reply on the second page", "2")]
        : [tweet("1", "Root post", null), tweet("2", "Requested post", "1"),
          { entryId: "cursor-bottom", content: { cursorType: "Bottom", value: "more" } }];
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        data: { threaded_conversation_with_injections_v2: { instructions: [{ type: "TimelineAddEntries", entries }] } },
      }));
    } else if (url.pathname === "/alice/status/2") {
      pageLoads += 1;
      // The first load stands for a post opened before the suite was installed: no request is captured.
      const request = `<script>fetch("/i/api/graphql/abc/TweetDetail?variables=%7B%7D&features=%7B%7D", { headers: { authorization: "Bearer stub" } })</script>`;
      response.writeHead(200, { "content-type": "text/html" }).end(`<title>X</title>${pageLoads === 1 ? "" : request}`);
    } else {
      response.writeHead(404).end();
    }
  });
  try {
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No fixture port");
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium", headless: true, acceptDownloads: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`,
        "--ignore-certificate-errors",
        `--host-resolver-rules=MAP x.com 127.0.0.1:${address.port}, MAP pbs.twimg.com 127.0.0.1:${address.port}`],
    });
    const browser = context.browser();
    if (!browser) throw new Error("Persistent context has no browser");
    const session = await browser.newBrowserCDPSession();
    await session.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads, eventsEnabled: true });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    const extensionId = new URL(worker.url()).host;
    await context.addCookies([
      { name: "twid", value: "u%3D42", domain: ".x.com", path: "/", secure: true },
      { name: "ct0", value: "csrf", domain: ".x.com", path: "/", secure: true },
    ]);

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

    let downloadPath: string | undefined;
    await expect.poll(async () => {
      downloadPath = await page.evaluate(async () => (await chrome.downloads.search({ state: "complete" }))[0]?.filename);
      return downloadPath;
    }).toBeTruthy();
    if (!downloadPath) throw new Error("No completed X thread download");
    const saved = resolve(downloads, "thread.html");
    await copyFile(downloadPath, saved);
    const viewer = await context.newPage();
    await viewer.goto(`file://${saved}`);
    await expect(viewer.locator("article")).toHaveCount(3);
    await expect(viewer.locator("article").last()).toContainText("Reply on the second page");
    await expect.poll(() => viewer.locator("figure img").evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBe(1);
  } finally {
    await context?.close();
    await new Promise((closed) => server.close(closed));
    await rm(profile, { recursive: true, force: true });
    await rm(downloads, { recursive: true, force: true });
  }
});
