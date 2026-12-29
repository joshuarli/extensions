import { constants } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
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

/** Status 4 delegates unsupported page data to the SDK parser. */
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

export type SendMediaResult = (header: string, body?: Uint8Array) => Promise<unknown>;

/** Run a media publisher through its initial assignments, ordered receipts and final summary. */
export async function runXshMediaBatch<Plan>(
  script: string, args: string[], jobs: readonly unknown[], decodePlan: (value: unknown) => Plan,
  start: (plan: Plan, send: SendMediaResult) => Promise<void>[],
): Promise<{ plan: Plan; summary: unknown }> {
  const child = spawn(join(CHECKOUT, "xsh/run"), [join(CHECKOUT, script), ...args], {
    stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32",
  });
  const closed = new Promise<number | null | Error>(resolve => {
    child.once("error", resolve);
    child.once("close", resolve);
  });
  let problem = "";
  child.stderr.setEncoding("utf8").on("data", (line: string) => { problem += line; });
  child.stdin.once("error", () => child.kill());
  const replies = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const results = replies[Symbol.asyncIterator]();
  async function read(): Promise<unknown> {
    const reply = await results.next();
    if (!reply.done) return JSON.parse(reply.value);
    const status = await closed;
    if (status instanceof Error) throw status;
    throw new Error(problem.trim() || "Media publisher ended without a result.");
  }
  function send(header: string, body?: Uint8Array): Promise<unknown> {
    // Each worker queues its bytes and its receipt before another worker can write.
    child.stdin.write(header + "\n");
    if (body) child.stdin.write(body);
    return read();
  }
  try {
    const plan = decodePlan(await send(JSON.stringify(jobs)));
    const settled = await Promise.allSettled(start(plan, send));
    const failure = settled.find(result => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    child.stdin.end();
    const summary = await read();
    const status = await closed;
    if (status instanceof Error) throw status;
    if (status !== 0) throw new Error(problem.trim() || "Media publisher failed.");
    return { plan, summary };
  } finally {
    replies.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
}
