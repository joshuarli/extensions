import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { type BrowserContext, chromium, expect, type Page, test } from "playwright/test";
import { addedChapters, recordedAnswer, recordedVideo } from "../fixture.ts";

const builtExtension = resolve("dist/extension-suite"),
  watchUrl = `https://www.youtube.com/watch?v=${recordedVideo.videoId}`,
  pictureBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  bookmarksAnswer = {
    data: {
      bookmark_timeline_v2: {
        timeline: {
          instructions: [{
            type: "TimelineAddEntries",
            entries: [{
              entryId: "tweet-9",
              sortIndex: "1",
              content: {
                itemContent: {
                  tweet_results: {
                    result: {
                      rest_id: "9",
                      core: { user_results: { result: { rest_id: "7", core: { screen_name: "cook", name: "A Cook" } } } },
                      legacy: {
                        created_at: "Wed Oct 10 20:19:24 +0000 2018",
                        full_text: "Salt and wait",
                        extended_entities: { media: [{ type: "photo", media_url_https: "https://pbs.twimg.com/media/fish.png" }] },
                      },
                    },
                  },
                },
              },
            }],
          }],
        },
      },
    },
  },
  conversationAnswer = {
    current_node: "answer",
    mapping: {
      question: { parent: null, message: { author: { role: "user" }, content: { content_type: "text", parts: ["How long?"] } } },
      answer: { parent: "question", message: { author: { role: "assistant" }, content: { content_type: "text", parts: ["Two hours."] } } },
    },
  };

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  probe.close();
  await once(probe, "close");
  if (!address || typeof address === "string") throw new Error("No free port");
  return address.port;
}

async function startTansu(root: string) {
  const binary = process.env["TANSU_BIN"];
  if (!binary) throw new Error("Set TANSU_BIN to a tansu binary that has the client API.");
  const env = { HOME: root, XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data") },
    notes = join(root, "notes"),
    port = await freePort(),
    origin = `http://127.0.0.1:${port}`,
    cli = (...args: string[]) => execFileSync(binary, args, { env, encoding: "utf8" }).trim();
  await mkdir(notes);
  cli("config", "init", "--vault", "Notes", notes);
  const child = spawn(binary, ["--port", String(port)], { env, stdio: "ignore" }),
    exited = once(child, "exit");
  await expect.poll(() => fetch(origin).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
  return {
    origin,
    imports: join(notes, "imports"),
    extensionToken: cli("client", "add", "extension", "--scopes", "save,import"),
    agentToken: cli("client", "add", "agent", "--scopes", "save,read"),
    async stop() {
      child.kill();
      await exited;
    },
  };
}

/** One page with a picture of its own and a picture from a site that does not share it. */
async function startSite() {
  const picture = Buffer.from(pictureBase64, "base64"),
    text = "Salt the fish and leave it on a rack in the fridge until the skin is dry to the touch. ".repeat(8),
    html = `<!doctype html><title>Drying fish</title><article><h1>Drying fish</h1><p>${text}</p>
<img src="/own.png" alt="A rack" width="600" height="400"><p>${text}</p>
<img src="https://pictures.example/other.png" alt="A fridge" width="600" height="400"><p>${text}</p></article>`,
    server = createHttpServer((request, response) => {
      const own = request.url === "/own.png";
      response.writeHead(200, { "content-type": own ? "image/png" : "text/html" }).end(own ? picture : html);
    }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No site address");
  return { url: `http://127.0.0.1:${address.port}/fish`, picture, stop: () => server.close() };
}

async function launchSuite(root: string, extensionPath = builtExtension): Promise<{ context: BrowserContext; options: Page }> {
  const context = await chromium.launchPersistentContext(join(root, "profile"), {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    }),
    worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker"),
    options = await context.newPage();
  await options.goto(`chrome-extension://${new URL(worker.url()).host}/options.html`);
  return { context, options };
}

async function connect(options: Page, origin: string, token: string): Promise<void> {
  await options.locator("[data-tansu-server]").fill(origin);
  await options.locator("[data-tansu-token]").fill(token);
  await options.locator("[data-tansu-connect]").click();
}

async function callTool(origin: string, token: string, name: string, args: object): Promise<string> {
  const response = await fetch(`${origin}/api/v2/client/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return response.text();
}

test("the installed suite saves a video and a page as one note each", async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(resolve(".work/tmp/tansu-import-"));
  const site = await startSite();
  let context: BrowserContext | undefined, tansu: Awaited<ReturnType<typeof startTansu>> | undefined;
  try {
    tansu = await startTansu(root);
    const { origin, imports, extensionToken, agentToken } = tansu,
      savedNotes = () => readdir(imports).catch(() => []);
    const suite = await launchSuite(root),
      { options } = suite;
    context = suite.context;
    const uncovered: string[] = [];
    let captionReads = 0;
    await context.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/u, (route) => {
      const url = route.request().url();
      if (url === watchUrl) return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Video</title>" });
      if (url === "https://pictures.example/other.png") {
        return route.fulfill({
          contentType: "image/png",
          headers: { "access-control-allow-origin": "https://pictures.example" },
          body: site.picture,
        });
      }
      const answer = recordedAnswer(url);
      if (!answer) {
        uncovered.push(url);
        return route.abort();
      }
      if (new URL(url).pathname === "/api/timedtext") captionReads += 1;
      return route.fulfill(answer);
    });
    await (await context.newPage()).goto(watchUrl);

    await connect(options, origin, "tansu_wrong");
    await expect(options.locator("[data-tansu-status]")).toHaveClass(/error/u);
    await connect(options, origin, extensionToken);
    await expect(options.locator("[data-tansu-status]")).toHaveText("Connected to Notes as extension.");

    const save = (address = watchUrl) => options.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((item) => item.url === url);
      return chrome.runtime.sendMessage({ kind: "tansu/save-tab", tabId: tab?.id });
    }, address);
    expect(await save()).toEqual({ ok: true });
    await expect.poll(savedNotes, { timeout: 30_000 }).toHaveLength(1);
    const [name = ""] = await savedNotes(),
      note = await readFile(join(imports, name), "utf8");
    expect(note).toContain(`[Watch on YouTube](${watchUrl})`);
    expect(note.split("\n").filter((line) => line.startsWith("## "))).toEqual(
      addedChapters.map(({ title, start }) => `## [${title}](${watchUrl}&t=${start}s)`),
    );

    const title = name.replace(/\.md$/u, "");
    await expect.poll(() => callTool(origin, agentToken, "search_notes", { query: title })).toContain(name);

    expect(await save()).toEqual({ ok: true });
    const link = await callTool(origin, agentToken, "save_link", { url: `https://youtu.be/${recordedVideo.videoId}` }),
      importId = /"importId":"([^"]+)"/u.exec(link)?.[1];
    await expect.poll(() => callTool(origin, agentToken, "get_import", { importId }), {
      timeout: 100_000,
      intervals: [1000],
    }).toContain('"kind":"unchanged"');
    expect(captionReads).toBe(2);
    expect(await savedNotes()).toEqual([name]);
    expect(await readFile(join(imports, name), "utf8")).toBe(note);

    await (await context.newPage()).goto(site.url);
    expect(await save(site.url)).toEqual({ ok: true });
    const page = join(imports, "Drying fish.md"),
      saved = await readFile(page, "utf8"),
      embed = /!\[\[(z-images\/[^\]]+\.webp)\]\]/u.exec(saved)?.[1] ?? "";
    expect(saved).toContain(`](<${site.url}>)`);
    expect(saved).toContain("](<https://pictures.example/other.png>)");
    expect((await readFile(join(imports, "..", embed))).subarray(8, 12).toString()).toBe("WEBP");
    expect(await save(site.url)).toEqual({ ok: true });
    expect(await readFile(page, "utf8")).toBe(saved);
    expect(await savedNotes()).toHaveLength(2);
    expect(uncovered).toEqual([]);
  } finally {
    await context?.close();
    await tansu?.stop();
    site.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("the installed suite imports X bookmarks and ChatGPT conversations once they are turned on", async () => {
  test.setTimeout(240_000);
  const root = await mkdtemp(resolve(".work/tmp/tansu-sources-")),
    uncovered: string[] = [],
    json = (body: object) => ({ contentType: "application/json", body: JSON.stringify(body) }),
    picture = Buffer.from(pictureBase64, "base64"),
    bookmarksPath = "/i/api/graphql/query1/Bookmarks";
  let context: BrowserContext | undefined, tansu: Awaited<ReturnType<typeof startTansu>> | undefined;
  try {
    tansu = await startTansu(root);
    const { imports, origin, extensionToken } = tansu,
      savedNotes = () => readdir(imports).then((names) => names.toSorted(), () => []),
      suite = await launchSuite(root),
      { options } = suite,
      status = (name: string) => options.locator(`[data-tansu-source-status="${name}"]`);
    context = suite.context;
    await context.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/u, (route) => {
      const { hostname, pathname } = new URL(route.request().url());
      switch (hostname + pathname) {
        case `x.com${bookmarksPath}`:
          return route.fulfill(json(bookmarksAnswer));
        case "pbs.twimg.com/media/fish.png":
          return route.fulfill({ contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body: picture });
        case "chatgpt.com/api/auth/session":
          return route.fulfill(json({ user: { id: "u1" }, accessToken: "secret" }));
        case "chatgpt.com/backend-api/conversations":
          return route.fulfill(json(
            route.request().url().includes("is_archived")
              ? { total: 0, items: [] }
              : { total: 1, items: [{ id: "c1", title: "Salting fish", create_time: 1, update_time: 2, is_archived: false }] },
          ));
        case "chatgpt.com/backend-api/conversation/c1":
          return route.fulfill(json(conversationAnswer));
        default:
          uncovered.push(route.request().url());
          return route.abort();
      }
    });
    await connect(options, origin, extensionToken);
    await expect(options.locator("[data-tansu-status]")).toHaveText("Connected to Notes as extension.");

    await options.locator('[data-tansu-source][value="x-bookmarks"]').check();
    await expect.poll(async () => {
      await options.reload();
      await expect(options.locator("[data-tansu-status]")).toHaveText("Connected to Notes as extension.");
      await options.waitForTimeout(500);
      return status("x-bookmarks").textContent();
    }, { timeout: 100_000, intervals: [2000] }).toBe("This browser is signed out of X. Sign in to X in this browser.");
    expect(await savedNotes()).toEqual([]);

    await context.addCookies([
      { name: "twid", value: "u%3D42", domain: ".x.com", path: "/", secure: true },
      { name: "ct0", value: "csrf", domain: ".x.com", path: "/", secure: true },
    ]);
    // Playwright answers a page's request before chrome.webRequest sees it, so the capture is stored by hand.
    await options.evaluate(() => chrome.storage.local.set({
      x_bookmarks_credentials_42: { authorization: "Bearer page", queryIds: { Bookmarks: "query1" }, features: {} },
    }));
    await options.locator('[data-tansu-source][value="x-bookmarks"]').uncheck();
    await expect(status("x-bookmarks")).toHaveText("");
    await options.locator('[data-tansu-source][value="x-bookmarks"]').check();
    await options.locator('[data-tansu-source][value="chatgpt"]').check();

    await expect.poll(savedNotes, { timeout: 100_000, intervals: [1000] }).toEqual(["A Cook Salt and wait.md", "Salting fish.md"]);
    const post = await readFile(join(imports, "A Cook Salt and wait.md"), "utf8"),
      embed = /!\[\[(z-images\/[^\]]+\.webp)\]\]/u.exec(post)?.[1] ?? "";
    expect(post).toContain("https://x.com/cook/status/9");
    expect((await readFile(join(imports, "..", embed))).subarray(8, 12).toString()).toBe("WEBP");
    expect(await readFile(join(imports, "Salting fish.md"), "utf8")).toContain("## ChatGPT\n\nTwo hours.");
    await expect.poll(async () => {
      await options.reload();
      await options.waitForTimeout(500);
      return [await status("x-bookmarks").textContent(), await status("chatgpt").textContent()];
    }, { timeout: 30_000 }).toEqual([expect.stringContaining("Up to date"), expect.stringContaining("Up to date")]);
    expect(uncovered).toEqual([]);
  } finally {
    await context?.close();
    await tansu?.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test("a saved link to a page that is not open becomes a note once every site is allowed", async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(resolve(".work/tmp/tansu-links-")),
    extension = join(root, "extension"),
    manifestPath = join(extension, "manifest.json"),
    address = "https://blog.example/fish",
    text = "Salt the fish and leave it on a rack in the fridge until the skin is dry to the touch. ".repeat(8);
  let context: BrowserContext | undefined, tansu: Awaited<ReturnType<typeof startTansu>> | undefined;
  try {
    // Playwright cannot answer Chrome's permission prompt, so this copy starts with the permission granted.
    await cp(builtExtension, extension, { recursive: true });
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.host_permissions.push(...manifest.optional_host_permissions);
    await writeFile(manifestPath, JSON.stringify(manifest));
    tansu = await startTansu(root);
    const { origin, imports, extensionToken, agentToken } = tansu,
      suite = await launchSuite(root, extension);
    context = suite.context;
    await context.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/u, (route) =>
      route.request().url() === address
        ? route.fulfill({ contentType: "text/html", body: `<!doctype html><title>Drying fish</title><article><p>${text}</p></article>` })
        : route.abort());
    await connect(suite.options, origin, extensionToken);
    await expect(suite.options.locator("[data-tansu-status]")).toHaveText("Connected to Notes as extension.");
    const link = await callTool(origin, agentToken, "save_link", { url: address }),
      importId = /"importId":"([^"]+)"/u.exec(link)?.[1];
    await expect.poll(() => callTool(origin, agentToken, "get_import", { importId }), {
      timeout: 100_000,
      intervals: [1000],
    }).toContain('"kind":"created"');
    expect(await readFile(join(imports, "Drying fish.md"), "utf8")).toContain(`[Read on blog.example](<${address}>)`);
  } finally {
    await context?.close();
    await tansu?.stop();
    await rm(root, { recursive: true, force: true });
  }
});
