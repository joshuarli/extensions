import { execFile } from "node:child_process";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { chromium, expect, type BrowserContext, type Page } from "playwright/test";

const extensionPath = resolve("build/extension-suite");
const picture = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

export interface InstalledX {
  readonly context: BrowserContext;
  readonly extensionId: string;
  openLatestDownload(extensionPage: Page): Promise<Page>;
}

async function selfSignedCertificate(directory: string): Promise<{ key: Buffer; cert: Buffer }> {
  const key = resolve(directory, "key.pem"), cert = resolve(directory, "cert.pem");
  await promisify(execFile)("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=x.com", "-keyout", key, "-out", cert,
  ]);
  return { key: await readFile(key), cert: await readFile(cert) };
}

export function respondWithJson(response: ServerResponse, body: unknown): void {
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
}

export async function withInstalledX(
  respond: (url: URL, response: ServerResponse) => void,
  run: (installed: InstalledX) => Promise<void>,
): Promise<void> {
  const profile = await mkdtemp(resolve(".work/tmp/mv3-x-profile-")),
    downloads = await mkdtemp(resolve(".work/tmp/mv3-x-downloads-"));
  let context: BrowserContext | undefined;
  // Playwright-fulfilled requests never reach chrome.webRequest, so X is a real local HTTPS server.
  const server = createServer(await selfSignedCertificate(profile), (request: IncomingMessage, response) => {
    const url = new URL(request.url ?? "/", "https://x.com");
    if (/^\/(?:media|profile_images)\//u.test(url.pathname)) {
      response.writeHead(200, { "content-type": "image/png" }).end(picture);
    } else {
      respond(url, response);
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
    await context.addCookies([
      { name: "twid", value: "u%3D42", domain: ".x.com", path: "/", secure: true },
      { name: "ct0", value: "csrf", domain: ".x.com", path: "/", secure: true },
    ]);
    const viewerContext = context;
    await run({
      context,
      extensionId: new URL(worker.url()).host,
      openLatestDownload: async (extensionPage) => {
        let downloadPath: string | undefined;
        await expect.poll(async () => {
          downloadPath = await extensionPage.evaluate(async () => (await chrome.downloads.search({ state: "complete" }))[0]?.filename);
          return downloadPath;
        }).toBeTruthy();
        if (!downloadPath) throw new Error("No completed download");
        const saved = resolve(downloads, "saved.html");
        await copyFile(downloadPath, saved);
        const viewer = await viewerContext.newPage();
        await viewer.goto(`file://${saved}`);
        return viewer;
      },
    });
  } finally {
    await context?.close();
    await new Promise((closed) => server.close(closed));
    await rm(profile, { recursive: true, force: true });
    await rm(downloads, { recursive: true, force: true });
  }
}
