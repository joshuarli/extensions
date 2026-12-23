import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { type BrowserContext, chromium, expect, test } from "playwright/test";
import { addedChapters, recordedAnswer, recordedVideo } from "../fixture.ts";

const extensionPath = resolve("dist/extension-suite"),
  watchUrl = `https://www.youtube.com/watch?v=${recordedVideo.videoId}`;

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

async function callTool(origin: string, token: string, name: string, args: object): Promise<string> {
  const response = await fetch(`${origin}/api/v2/client/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return response.text();
}

test("saving a video in the installed suite creates one note that an agent can find", async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(resolve(".work/tmp/tansu-import-"));
  let context: BrowserContext | undefined, tansu: Awaited<ReturnType<typeof startTansu>> | undefined;
  try {
    tansu = await startTansu(root);
    const { origin, imports, extensionToken, agentToken } = tansu,
      savedNotes = () => readdir(imports).catch(() => []);
    context = await chromium.launchPersistentContext(join(root, "profile"), {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
    });
    const uncovered: string[] = [];
    let captionReads = 0;
    await context.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/u, (route) => {
      const url = route.request().url();
      if (url === watchUrl) return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Video</title>" });
      const answer = recordedAnswer(url);
      if (!answer) {
        uncovered.push(url);
        return route.abort();
      }
      if (new URL(url).pathname === "/api/timedtext") captionReads += 1;
      return route.fulfill(answer);
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker"),
      video = await context.newPage();
    await video.goto(watchUrl);
    const options = await context.newPage();
    await options.goto(`chrome-extension://${new URL(worker.url()).host}/options.html`);

    await options.locator("[data-tansu-server]").fill(origin);
    await options.locator("[data-tansu-token]").fill("tansu_wrong");
    await options.locator("[data-tansu-connect]").click();
    await expect(options.locator("[data-tansu-status]")).toHaveClass(/error/u);
    await options.locator("[data-tansu-token]").fill(extensionToken);
    await options.locator("[data-tansu-connect]").click();
    await expect(options.locator("[data-tansu-status]")).toHaveText("Connected to Notes as extension.");

    const save = () => options.evaluate(async (url) => {
      const tab = (await chrome.tabs.query({})).find((item) => item.url === url);
      return chrome.runtime.sendMessage({ kind: "tansu/save-tab", tabId: tab?.id });
    }, watchUrl);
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
    await callTool(origin, agentToken, "save_link", { url: `https://youtu.be/${recordedVideo.videoId}` });
    await expect.poll(() => captionReads, { timeout: 100_000, intervals: [1000] }).toBe(2);
    await options.waitForTimeout(1000);
    expect(await savedNotes()).toEqual([name]);
    expect(await readFile(join(imports, name), "utf8")).toBe(note);
    expect(uncovered).toEqual([]);
  } finally {
    await context?.close();
    await tansu?.stop();
    await rm(root, { recursive: true, force: true });
  }
});
