import { spawn } from "node:child_process";
import { accessSync, constants, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CHROMIUM_EXECUTABLES: readonly string[] = [
  "/Applications/Helium.app/Contents/MacOS/Helium",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

const PROBE_TIMEOUT_MS = 2_000;
const LAUNCH_TIMEOUT_MS = 30_000;
const POLL_MS = 100;

export interface ProfileBrowserOptions {
  readonly profileDir: string;
  readonly executables?: readonly string[] | undefined;
  readonly launchTimeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onStatus?: ((message: string) => void) | undefined;
}

export function browserProfileDir(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const stateRoot = env["XDG_STATE_HOME"] || join(homedir(), ".local", "state");
  return join(stateRoot, "dl", "browser-profiles", name);
}

function activePortPath(profileDir: string): string {
  return join(profileDir, "DevToolsActivePort");
}

function readActivePort(profileDir: string): number | null {
  let text: string;
  try {
    text = readFileSync(activePortPath(profileDir), "utf8");
  } catch {
    return null;
  }
  const port = Number(text.split("\n", 1)[0]);
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : null;
}

async function answers(cdpUrl: string): Promise<boolean> {
  try {
    const response = await fetch(cdpUrl + "/json/version", { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return response.ok;
  } catch {
    return false;
  }
}

async function liveEndpoint(profileDir: string): Promise<string | null> {
  const port = readActivePort(profileDir);
  if (port === null) return null;
  const cdpUrl = "http://127.0.0.1:" + port;
  return await answers(cdpUrl) ? cdpUrl : null;
}

function firstExecutable(candidates: readonly string[]): string | null {
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

async function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * Returns the CDP endpoint of a Chromium browser that owns profileDir, launching
 * one with an OS-assigned debugging port when none answers. The launched browser
 * outlives this process so later runs reuse its window and Cloudflare clearance.
 */
export async function ensureProfileBrowser(options: ProfileBrowserOptions): Promise<string> {
  const { profileDir, signal } = options;
  signal?.throwIfAborted();
  mkdirSync(profileDir, { recursive: true });
  const running = await liveEndpoint(profileDir);
  if (running !== null) return running;
  const candidates = options.executables ?? CHROMIUM_EXECUTABLES;
  const executable = firstExecutable(candidates);
  if (executable === null) {
    throw new Error("No Chromium browser found. Install one of " + candidates.join(", ") + " or pass a CDP endpoint.");
  }
  rmSync(activePortPath(profileDir), { force: true });
  options.onStatus?.("Launching " + executable + " with profile " + profileDir);
  const child = spawn(executable, [
    "--user-data-dir=" + profileDir,
    "--remote-debugging-port=0",
    "--no-first-run",
    "--no-default-browser-check",
    // macOS blocks a new profile's browser thread on a keychain prompt for Safe Storage.
    "--use-mock-keychain",
    "about:blank",
  ], { detached: true, stdio: "ignore" });
  let launchError: Error | null = null;
  child.once("error", (error) => {
    launchError = error;
  });
  child.unref();
  const deadline = Date.now() + (options.launchTimeoutMs ?? LAUNCH_TIMEOUT_MS);
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if (launchError !== null) throw new Error("Could not launch " + executable + ": " + String(launchError));
    const endpoint = await liveEndpoint(profileDir);
    if (endpoint !== null) return endpoint;
    await sleep(POLL_MS, signal);
  }
  throw new Error("The browser for profile " + profileDir + " did not open a debugging port. "
    + "If that profile is already open without remote debugging, quit it and retry.");
}
