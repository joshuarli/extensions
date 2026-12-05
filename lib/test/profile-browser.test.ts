import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { browserProfileDir, ensureProfileBrowser } from "../profile-browser.ts";
import { makeTempDir } from "./tmp.ts";

const FAKE_BROWSER = `#!/usr/bin/env node
const { appendFileSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { join } = require("node:path");
const profile = process.argv.find((arg) => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
appendFileSync(join(profile, "launches"), process.pid + "\\n");
const server = createServer((request, response) => {
  response.writeHead(request.url === "/json/version" ? 200 : 404, { "content-type": "application/json" });
  response.end("{}");
});
server.listen(0, "127.0.0.1", () => {
  writeFileSync(join(profile, "DevToolsActivePort"), server.address().port + "\\n/devtools/browser/fake\\n");
});
`;

const launchedPids: number[] = [];

function fakeBrowser(dir: string, body: string = FAKE_BROWSER): string {
  const path = join(dir, "fake-browser.cjs");
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  return path;
}

function launches(profileDir: string): number[] {
  try {
    const pids = readFileSync(join(profileDir, "launches"), "utf8").trim().split("\n").map(Number);
    for (const pid of pids) if (!launchedPids.includes(pid)) launchedPids.push(pid);
    return pids;
  } catch {
    return [];
  }
}

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

afterEach(() => {
  for (const pid of launchedPids.splice(0)) {
    try {
      process.kill(pid);
    } catch {
      continue;
    }
  }
});

describe("ensureProfileBrowser", () => {
  it("launches a browser for the profile once and reuses it afterwards", async () => {
    const root = makeTempDir("profile-browser-");
    const profileDir = join(root, "profile");
    const executables = [join(root, "missing-browser"), fakeBrowser(root)];
    const first = await ensureProfileBrowser({ profileDir, executables });
    const second = await ensureProfileBrowser({ profileDir, executables });
    expect(second).toBe(first);
    expect(launches(profileDir)).toHaveLength(1);
    expect((await fetch(first + "/json/version")).ok).toBe(true);
  });

  it("replaces a stale port file left by a browser that is gone", async () => {
    const root = makeTempDir("profile-browser-");
    const profileDir = join(root, "profile");
    const stalePort = await closedPort();
    await ensureProfileBrowser({ profileDir, executables: [join(root, "missing-browser")] }).catch(() => undefined);
    writeFileSync(join(profileDir, "DevToolsActivePort"), stalePort + "\n/devtools/browser/old\n");
    const endpoint = await ensureProfileBrowser({ profileDir, executables: [fakeBrowser(root)] });
    expect(endpoint).not.toBe("http://127.0.0.1:" + stalePort);
    expect(launches(profileDir)).toHaveLength(1);
  });

  it("fails without launching when no browser is installed", async () => {
    const root = makeTempDir("profile-browser-");
    await expect(ensureProfileBrowser({ profileDir: join(root, "profile"), executables: [join(root, "missing-browser")] }))
      .rejects.toThrow(/No Chromium browser found/u);
  });

  it("fails when the launched browser never opens a debugging port", async () => {
    const root = makeTempDir("profile-browser-");
    const profileDir = join(root, "profile");
    const silent = fakeBrowser(root, "#!/usr/bin/env node\n");
    await expect(ensureProfileBrowser({ profileDir, executables: [silent], launchTimeoutMs: 300 }))
      .rejects.toThrow(/did not open a debugging port/u);
  });

  it("schedules no launch when already stopped", async () => {
    const root = makeTempDir("profile-browser-");
    const profileDir = join(root, "profile");
    const controller = new AbortController();
    controller.abort();
    await expect(ensureProfileBrowser({ profileDir, executables: [fakeBrowser(root)], signal: controller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(launches(profileDir)).toEqual([]);
  });

  it("keeps profiles under the XDG state directory", () => {
    expect(browserProfileDir("letterboxd", { XDG_STATE_HOME: "/state" })).toBe("/state/dl/browser-profiles/letterboxd");
  });
});
