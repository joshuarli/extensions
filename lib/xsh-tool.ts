import { constants } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";

const CHECKOUT = join(import.meta.dirname, "..");
const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;

/** Run an XSH script of this checkout and return its exit status, or the signal that ended it. */
export async function runXshTool(script: string, args: readonly string[]): Promise<number | NodeJS.Signals> {
  // In a process group of its own, the tool sees each signal once, whoever sent it.
  const child = spawn(join(CHECKOUT, "xsh/run"), [join(CHECKOUT, script), ...args], { stdio: "inherit", detached: true });
  const forward = (signal: NodeJS.Signals): void => {
    child.kill(signal);
  };
  for (const signal of FORWARDED) process.on(signal, forward);
  try {
    return await new Promise<number | NodeJS.Signals>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve(code ?? signal!));
    });
  } finally {
    for (const signal of FORWARDED) process.off(signal, forward);
  }
}

/** Return a tool's exit status, or end this process with the signal that ended the tool. */
export function exitAs(status: number | NodeJS.Signals): Promise<number> {
  if (typeof status === "number") return Promise.resolve(status);
  process.kill(process.pid, status);
  return new Promise<never>(() => {});
}

/** Status 4 means the input exceeds the pinned JSON codec's size or integer range. */
export function decodeXshPage(
  script: string, args: readonly string[], data: unknown, fallback: () => unknown,
): unknown {
  const result = spawnSync(join(CHECKOUT, "xsh/run"), [join(CHECKOUT, script), ...args], {
    encoding: "utf8", input: JSON.stringify(data) ?? "null", maxBuffer: constants.MAX_STRING_LENGTH,
  });
  if (result.error) throw result.error;
  if (result.status === 4) return fallback();
  if (result.status !== 0) throw new Error(result.stderr.trim() || `${script} decoding failed.`);
  return JSON.parse(result.stdout);
}
