import { resolve } from "node:path";
import { chromium } from "playwright";

const path = process.argv[2];
let browser;
try {
  browser = await chromium.connectOverCDP(process.env.DL_CDP_URL, { timeout: 10_000 });
  const session = await browser.newBrowserCDPSession();
  const { extensions } = await session.send("Extensions.getExtensions");
  const existing = extensions.find(extension => resolve(extension.path ?? "") === path);
  const loaded = await session.send("Extensions.loadUnpacked", { path });
  console.log(JSON.stringify({ id: loaded?.id ?? "", reloaded: existing?.enabled === true }));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => undefined);
}
