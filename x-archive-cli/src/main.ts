import { writeFileSync } from "node:fs";
import { createInterruptController, dieBySignal, UsageError, type InterruptController } from "../../lib/cli.ts";
import { decodeCommand, parseArgs, usage, type Command, type ParsedArgs } from "./args.ts";
import { resolveBackend } from "./backend.ts";
import { readBrowserSession } from "./deps.ts";
import { exitAs } from "../../lib/xsh-tool.ts";
import { archiveProfiles } from "./profile.ts";
import { downloadSocialLists } from "./social.ts";
import { downloadSelf, printSummary } from "./run.ts";

function backendOf({ backend, session, cdpUrl }: ParsedArgs["options"]): ReturnType<typeof resolveBackend> {
  return resolveBackend({ backend, session, cdpUrl });
}

async function lists({ options }: ParsedArgs, interrupt: InterruptController) {
  const resolved = backendOf(options);
  const session = await readBrowserSession(resolved.cdpUrl, resolved.backend);
  return await downloadSocialLists(session, {
    cdpUrl: resolved.cdpUrl,
    outRoot: options.outRoot,
    signal: interrupt.signal,
    backend: resolved.backend,
    onStatus: (text) => process.stderr.write(text + "\n"),
  });
}

async function self({ options }: ParsedArgs, interrupt: InterruptController) {
  const resolved = backendOf(options);
  return await downloadSelf({
    action: options.action,
    outRoot: options.outRoot,
    render: options.render,
    maxMediaBytes: options.maxMediaBytes,
    backend: resolved.backend,
    cdpUrl: resolved.cdpUrl,
    signal: interrupt.signal,
  });
}

function writeSummaryFile(value: unknown): void {
  const path = process.env["X_ARCHIVE_SUMMARY_FILE"];
  if (!path) throw new Error("Expected X_ARCHIVE_SUMMARY_FILE.");
  writeFileSync(path, JSON.stringify(value));
}

async function interruptible<T>(
  label: string,
  kept: string,
  work: (interrupt: InterruptController) => Promise<T>,
): Promise<{ readonly value: T } | null> {
  const interrupt = createInterruptController(
    "Stopping after the current page. Saved data is kept; re-running resumes. Ctrl-C again to force exit.",
  );
  try {
    const value = await work(interrupt);
    return interrupt.stopped() ? await dieBySignal(interrupt) : { value };
  } catch (error) {
    if (interrupt.stopped()) {
      process.stderr.write(`Interrupted. ${kept} kept; re-running resumes.\n`);
      return await dieBySignal(interrupt);
    }
    process.stderr.write(`${label} failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return null;
  } finally {
    interrupt.close();
  }
}

async function download(args: ParsedArgs): Promise<number> {
  const failures: string[] = [];
  for (const batch of args.batches) {
    if ("self" in batch) {
      process.stderr.write(batch.self + "\n");
      const done = await interruptible("x download", "Saved data is", (interrupt) => self(args, interrupt));
      if (!done) return 1;
      for (const summary of done.value) printSummary("self", summary);
      failures.push(...done.value.flatMap((summary) => summary.failures));
      continue;
    }
    const status = await archiveProfiles([...batch, ...args.profileOptions]);
    if (status !== 0) return exitAs(status);
  }
  if (failures.length === 0) return 0;
  process.stderr.write("x completed with failures:\n" + failures.map((failure) => "  " + failure).join("\n") + "\n");
  return 1;
}

export async function main(argv: readonly string[]): Promise<number> {
  let command: ReturnType<typeof parseArgs>;
  try {
    command = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(error.message + "\n");
      return 2;
    }
    throw error;
  }
  return run(command);
}

async function run(command: Command): Promise<number> {
  switch (command.kind) {
    case "help":
      process.stdout.write(usage());
      return 0;
    case "version":
      process.stdout.write("x-archive-cli 0.1.0\n");
      return 0;
    case "lists": {
      const { args } = command;
      const done = await interruptible("x lists", "Saved lists are", (interrupt) => lists(args, interrupt));
      if (!done) return 1;
      if (process.env["X_ARCHIVE_SUMMARY_FILE"]) {
        writeSummaryFile(done.value);
      } else {
        process.stdout.write(done.value.folder + "/following.json " + done.value.following + " users"
          + " · followers.json " + done.value.followers + " users · " + done.value.reason + "\n");
      }
      return 0;
    }
    case "self": {
      const { args } = command;
      const done = await interruptible("x download", "Saved data is", (interrupt) => self(args, interrupt));
      if (!done) return 1;
      writeSummaryFile(done.value);
      return 0;
    }
    case "download":
      return download(command.args);
  }
}

if (import.meta.main) {
  const options = process.argv[2];
  if (!options) throw new Error("Expected parsed X archive options.");
  process.exitCode = await run(decodeCommand(options));
}
