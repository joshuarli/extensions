import { exitAs, runXshTool } from "../../lib/xsh-tool.ts";
import { createInterruptController, UsageError } from "../../lib/cli.ts";
import { createProgressReporter } from "../../lib/progress.ts";
import { connectChatgpt } from "../../chatgpt-client-core/src/index.ts";
import { decodeCommand, parseArgs, usage, type DownloadOptions } from "./args.ts";
import { decodePage } from "./listing.ts";
import { runDownload } from "./download.ts";
import { createNodeArchiveFs, knownAccountIds } from "./storage.ts";

const INTERRUPT_MESSAGE = "Stopping after the current record or media file. Saved data is kept; re-running resumes. Ctrl-C again to force exit.";

async function download(options: DownloadOptions, signal: AbortSignal): Promise<number> {
  const fs = createNodeArchiveFs();
  const known = knownAccountIds(options.outRoot);
  const expected = known.length === 1 && known[0] !== undefined ? { expectedAccountId: known[0] } : {};
  const client = await connectChatgpt({
    backend: options.backend,
    session: options.session,
    cdpUrl: options.cdpUrl,
    ...expected,
    signal,
    onStatus: (message) => process.stderr.write(message + "\n"),
  });
  try {
    const { createChatgptArchive } = await import("../../chatgpt-archive-core/src/index.ts");
    const archive = createChatgptArchive({
      decodePage,
      transport: client.transport,
      sleep: (ms) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }),
      now: () => Date.now(),
      signal,
    });
    const summary = await runDownload(
      { options, ...expected },
      {
        archive,
        fs,
        reporter: createProgressReporter(),
        now: () => Date.now(),
        signal,
      },
    );
    process.stdout.write(summary.message + "\n");
    return summary.stopped ? 130 : 0;
  } finally {
    await client.close().catch((error: unknown) => {
      process.stderr.write("Could not close the ChatGPT browser connection: " + String(error) + "\n");
    });
  }
}

export function main(argv: readonly string[]): Promise<number> {
  return run(() => parseArgs(argv));
}

async function run(parse: () => ReturnType<typeof parseArgs>): Promise<number> {
  const interrupt = createInterruptController(INTERRUPT_MESSAGE);
  let command: ReturnType<typeof parseArgs>;
  try {
    command = parse();
  } catch (error) {
    interrupt.close();
    if (error instanceof UsageError) {
      process.stderr.write(error.message + "\n");
      return 2;
    }
    throw error;
  }
  if (command.kind === "help") {
    interrupt.close();
    process.stdout.write(usage());
    return 0;
  }
  if (command.kind === "version") {
    interrupt.close();
    process.stdout.write("chatgpt-archive-cli 0.1.0\n");
    return 0;
  }
  if (command.kind === "dedup") {
    interrupt.close();
    return exitAs(await runXshTool("chatgpt/main.xsh", ["dedup", "--out=" + command.outRoot]));
  }
  try {
    return await download(command.options, interrupt.signal);
  } catch (error) {
    if (interrupt.stopped()) {
      process.stderr.write("Interrupted. Saved data is kept; re-running resumes.\n");
      return 130;
    }
    process.stderr.write(`chatgpt-archive download failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    interrupt.close();
  }
}

if (import.meta.main) {
  const options = process.argv[2];
  if (!options) throw new Error("Expected parsed ChatGPT options.");
  process.exitCode = await run(() => decodeCommand(options));
}
