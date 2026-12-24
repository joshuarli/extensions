import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const DEFAULT_CDP_URL = "http://127.0.0.1:9222";
const PROBE_TIMEOUT_MS = 2_000;

export async function loadSuiteIntoBrowser(browser, distPath) {
  const session = await browser.newBrowserCDPSession();
  const { extensions } = await session.send("Extensions.getExtensions");
  const existing = extensions.find((extension) => resolve(extension.path ?? "") === resolve(distPath));
  const loaded = await session.send("Extensions.loadUnpacked", { path: resolve(distPath) });
  if (!loaded?.id) throw new Error("CDP loaded the suite extension but returned no extension id.");
  return { id: loaded.id, reloaded: existing?.enabled === true };
}

async function probeBrowser(cdpUrl) {
  const response = await fetch(cdpUrl.replace(/\/+$/u, "") + "/json/version", {
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const version = await response.json();
  return typeof version?.Browser === "string" ? version.Browser : "Chromium";
}

function printManualSteps(distPath) {
  process.stdout.write(
    "To load it manually: open chrome://extensions in Helium or Chrome, enable Developer mode, "
    + "click Load unpacked, and select:\n  " + distPath + "\n",
  );
}

export async function main(env = process.env) {
  const cdpUrl = env["DL_CDP_URL"] ?? DEFAULT_CDP_URL;
  const distPath = resolve("dist/extension-suite");
  let browserName;
  try {
    browserName = await probeBrowser(cdpUrl);
  } catch {
    process.stdout.write("No browser answering on " + cdpUrl + ".\n");
    printManualSteps(distPath);
    return 0;
  }
  let browser;
  try {
    browser = await chromium.connectOverCDP(cdpUrl, { timeout: 10_000 });
    const { id, reloaded } = await loadSuiteIntoBrowser(browser, distPath);
    process.stdout.write(
      (reloaded ? "Reloaded" : "Loaded") + " dl (" + id + ") from " + distPath + " in " + browserName + " (" + cdpUrl + ").\n",
    );
    return 0;
  } catch (error) {
    process.stderr.write(
      "Could not load the suite over CDP at " + cdpUrl + ": " + (error instanceof Error ? error.message : String(error)) + "\n",
    );
    printManualSteps(distPath);
    return 1;
  } finally {
    await browser?.close().catch(() => undefined);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
