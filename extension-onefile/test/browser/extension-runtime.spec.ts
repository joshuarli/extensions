import { test, expect, chromium, type BrowserContext } from "playwright/test";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

const extensionPath = resolve("dist/extension-suite");

test("installed suite toggles right-click on a local tab through its worker", async () => {
  const profile = await mkdtemp(resolve(".work/tmp/mv3-profile-"));
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><title>Local fixture</title><p>fixture</p>");
  });
  let context: BrowserContext | undefined;
  try {
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolveListen();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No fixture port");
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    const extensionId = new URL(worker.url()).host;
    expect(worker.url()).toBe(`chrome-extension://${extensionId}/service-worker.js`);
    expect(extensionId).toMatch(/^[a-p]{32}$/u);
    const fixture = await context.newPage();
    await fixture.goto(`http://127.0.0.1:${address.port}/`);
    expect(await fixture.title()).toBe("Local fixture");
    const browser = context.browser();
    if (!browser) throw new Error("Persistent context has no browser");
    const browserSession = await browser.newBrowserCDPSession();
    const { targetInfos } = await browserSession.send("Target.getTargets", { filter: [{ type: "tab", exclude: false }] });
    const target = targetInfos.find((info) => info.url === fixture.url());
    if (!target) throw new Error("Fixture tab target not found");
    console.log(`Installed MV3 worker: ${worker.url()}; fixture tab: ${target.targetId}`);
    await browserSession.send("Extensions.triggerAction", { id: extensionId, targetId: target.targetId });
    const extensionPage = await context.newPage();
    await extensionPage.goto(`chrome-extension://${extensionId}/options.html`);
    const tabId = await extensionPage.evaluate(async (url) => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((item) => item.url === url);
      if (tab?.id === undefined) throw new Error("Fixture tab not found");
      return tab.id;
    }, fixture.url());
    const send = (kind: string) => extensionPage.evaluate(
      ({ kind, tabId }) => chrome.runtime.sendMessage({ kind, tabId }), { kind, tabId },
    );
    const popup = await context.newPage();
    await popup.addInitScript((id) => {
      const query = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = (async (filter: chrome.tabs.QueryInfo) => filter.active
        ? (await query({})).filter((tab) => tab.id === id) : query(filter)) as typeof chrome.tabs.query;
    }, tabId);
    const checkPopup = async (status: "" | "on" | "off") => {
      await popup.goto(`chrome-extension://${extensionId}/popup.html`);
      const active = status === "on";
      await expect(popup.locator("[data-arc-state]")).toHaveText(
        status === "" ? "Not active" : active ? "On for this tab" : "Off for this tab",
      );
      await expect(popup.locator("[data-arc-toggle]")).toHaveText(active ? "Disable right-click" : "Enable right-click");
    };
    expect(await send("allow-right-click/status")).toEqual({ status: "" });
    await checkPopup("");
    expect(await send("allow-right-click/toggle")).toEqual({ ok: true });
    await expect.poll(() => send("allow-right-click/status")).toEqual({ status: "on" });
    await checkPopup("on");
    expect(await send("allow-right-click/toggle")).toEqual({ ok: true });
    await expect.poll(() => send("allow-right-click/status")).toEqual({ status: "off" });
    await checkPopup("off");
  } finally {
    await context?.close();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    await rm(profile, { recursive: true, force: true });
  }
});

test("installed suite serves right-click state through a worker restart", async () => {
  const profile = await mkdtemp(resolve(".work/tmp/mv3-lifecycle-"));
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><title>Lifecycle fixture</title><p>fixture</p>");
  });
  let context: BrowserContext | undefined;
  try {
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolveListen();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No fixture port");
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    const extensionId = new URL(worker.url()).host;
    const fixture = await context.newPage();
    await fixture.goto(`http://127.0.0.1:${address.port}/`);
    const browser = context.browser();
    if (!browser) throw new Error("Persistent context has no browser");
    const browserSession = await browser.newBrowserCDPSession();
    const { targetInfos } = await browserSession.send("Target.getTargets", { filter: [{ type: "tab", exclude: false }] });
    const target = targetInfos.find((info) => info.url === fixture.url());
    if (!target) throw new Error("Fixture tab target not found");
    await browserSession.send("Extensions.triggerAction", { id: extensionId, targetId: target.targetId });
    const extensionPage = await context.newPage();
    await extensionPage.goto(`chrome-extension://${extensionId}/options.html`);
    const send = (kind: string) => extensionPage.evaluate(async ({ kind, url }) => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((item) => item.url === url);
      if (tab?.id === undefined) throw new Error("Fixture tab not found");
      return chrome.runtime.sendMessage({ kind, tabId: tab.id });
    }, { kind, url: fixture.url() });

    await expect.poll(() => send("allow-right-click/toggle")).toEqual({ ok: true });
    await expect.poll(() => send("allow-right-click/status")).toEqual({ status: "on" });

    // Terminate the worker the way an extension update or idle eviction does; a later message must restart it.
    await worker.evaluate(() => {
      (globalThis as unknown as { lifecycleProbe: number }).lifecycleProbe = 42;
    });
    const targets = await browserSession.send("Target.getTargets");
    const serviceWorker = targets.targetInfos.find((info) => info.type === "service_worker" && info.url === worker.url());
    if (!serviceWorker) throw new Error("Service worker target not found");
    await browserSession.send("Target.closeTarget", { targetId: serviceWorker.targetId });

    await expect.poll(() => send("allow-right-click/status")).toEqual({ status: "on" });
    const liveWorker = context.serviceWorkers()[0];
    if (!liveWorker) throw new Error("The service worker did not restart.");
    expect(await liveWorker.evaluate(() => (globalThis as unknown as { lifecycleProbe?: number }).lifecycleProbe ?? null)).toBeNull();
    await expect.poll(() => send("allow-right-click/toggle")).toEqual({ ok: true });
    await expect.poll(() => send("allow-right-click/status")).toEqual({ status: "off" });
  } finally {
    await context?.close();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    await rm(profile, { recursive: true, force: true });
  }
});

test("native Helium seeding reads the installed suite's IndexedDB", async () => {
  const profile = await mkdtemp(resolve(".work/tmp/seed-profile-"));
  let context: BrowserContext | undefined;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      args: ["--remote-debugging-port=0", "--enable-unsafe-extension-debugging",
        `--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    await worker.evaluate(async () => {
      await new Promise<void>((done, reject) => {
        const request = indexedDB.open("x-likes-42");
        request.onupgradeneeded = () => {
          request.result.createObjectStore("likes").put({
            tweet_id: "17", status: "available", sort_index: "1", observed_at: "now",
            full_text: "test".repeat(20000), folder_ids: [],
          }, "17");
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => { request.result.close(); done(); };
      });
    });
    const [port] = (await readFile(resolve(profile, "DevToolsActivePort"), "utf8")).split("\n");
    const seed = () => promisify(execFile)(resolve("xsh/run"), [
      resolve("x-archive/fixtures/seed-browser.xsh"), `http://127.0.0.1:${port}`, resolve(profile, "store"),
    ], { cwd: resolve("x-archive"), timeout: 20000 });
    expect(JSON.parse((await seed()).stdout)).toMatchObject({ bookmarks: { records: 0 }, likes: { records: 1, added: 1 } });
    expect(JSON.parse((await seed()).stdout)).toMatchObject({ likes: { records: 1, added: 0, updated: 0 } });
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
});
