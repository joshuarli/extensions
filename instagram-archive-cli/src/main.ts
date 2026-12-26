import { lstatSync } from "node:fs";
import { createInterruptController, dieBySignal, UsageError } from "../../lib/cli.ts";
import { createProgressReporter } from "../../lib/progress.ts";
import {
  abortableSleep,
  connectInstagram,
  InstagramAccountMismatch,
  InstagramRequestFailure,
  type InstagramClient,
  parksJob,
} from "../../instagram-client-core/src/index.ts";
import { parseArgs, USAGE, type CommandOptions } from "./args.ts";
import { inspectArchiveIdentity, lockArchive, openArchiveDb, type ArchiveDb } from "./archive-db.ts";
import { compactMedia, MediaStore } from "./media-store.ts";
import { buildSite } from "./build.ts";
import { createArchiveFs } from "./fs.ts";
import { getTarget } from "./get.ts";
import { assertRunnable, clearJob, jobPath, parkJob } from "./job.ts";
import { inspectArchive } from "./info.ts";
import { listFollowing } from "./following.ts";
import { scanTarget } from "./scan.ts";
import { targetsFor } from "./targets.ts";

const INTERRUPT_MESSAGE = "Stopping after the current post or media file. Saved data is kept; re-running resumes. Ctrl-C again to force exit.";

function expectedArchiveAccount(
  options: CommandOptions,
  writing: boolean,
): string | undefined {
  const { accountId, historical } = inspectArchiveIdentity(options.outRoot),
    supplied = options.expectedAccountId;
  if (accountId !== undefined && supplied !== undefined && accountId !== supplied) {
    throw accountMismatch(options, accountId, supplied);
  }
  if (writing && accountId === undefined && supplied === undefined && historical) {
    throw new UsageError("Archive --out " + options.outRoot + " predates account ownership. "
      + "Pass --expected-account-id with its known original account ID, or choose a new --out. No archive data was saved.");
  }
  return accountId ?? supplied;
}

function accountMismatch(options: CommandOptions, expected: string, actual: string): UsageError {
  return new UsageError("Archive --out " + options.outRoot + " expects Instagram account " + expected
    + " but received " + actual + ". Use the matching account or a new --out. No archive data was saved.");
}

function assertAccount(options: CommandOptions, expected: string | undefined, actual: string): void {
  if (typeof actual !== "string" || actual === "") throw new UsageError("Missing Instagram account identity for --out " + options.outRoot + ".");
  if (expected !== undefined && expected !== actual) throw accountMismatch(options, expected, actual);
}

async function connectForArchive(options: CommandOptions, signal: AbortSignal, expected: string | undefined): Promise<InstagramClient> {
  let client: InstagramClient;
  try {
    client = await connectInstagram({
      backend: options.backend, session: options.session, cdpUrl: options.cdpUrl, signal,
      expectedAccountId: expected,
      onStatus: (message) => process.stderr.write(message + "\n"),
    });
  } catch (error) {
    if (error instanceof InstagramAccountMismatch) throw accountMismatch(options, error.expected, error.actual);
    throw error;
  }
  try {
    assertAccount(options, expected, client.accountId);
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

function assertOnlineRunnable(options: CommandOptions, fs: ReturnType<typeof createArchiveFs>): void {
  const path = jobPath(options.outRoot), marker = lstatSync(path, { throwIfNoEntry: false });
  if (marker && !marker.isFile()) throw new UsageError("Instagram parked job must be a regular file: " + path);
  assertRunnable(fs, options.outRoot, options.resume);
}

async function run(options: CommandOptions, signal: AbortSignal): Promise<number> {
  const fs = createArchiveFs();
  if (options.command === "build" || options.command === "compact" || options.command === "info") {
    return runLockedArchive(options, signal, fs);
  }

  // Reject ambiguous ownership before reading even a legacy job marker.
  const writing = options.command !== "following",
    expected = expectedArchiveAccount(options, writing);
  assertOnlineRunnable(options, fs);
  const client = await connectForArchive(options, signal, expected);
  try {
    if (options.command === "following") {
      assertAccount(options, expectedArchiveAccount(options, false), client.accountId);
      const names = await listFollowing(client, createProgressReporter(), signal);
      process.stdout.write(names.join("\n") + (names.length > 0 ? "\n" : ""));
      return 0;
    }
    return await runLockedArchive(options, signal, fs, client);
  } finally {
    await client.close();
  }
}

async function runLockedArchive(
  options: CommandOptions,
  signal: AbortSignal,
  fs: ReturnType<typeof createArchiveFs>,
  client?: InstagramClient,
): Promise<number> {
  const unlock = lockArchive(options.outRoot);
  try {
    // Another command may have bound the archive while the browser connection was opening.
    if (client) {
      assertAccount(options, expectedArchiveAccount(options, true), client.accountId);
      assertOnlineRunnable(options, fs);
    } else {
      assertRunnable(fs, options.outRoot, options.resume);
    }
    const db = openArchiveDb(fs, options.outRoot);
    try {
      return await runArchive(options, signal, fs, db, client);
    } finally {
      db.close();
    }
  } finally {
    unlock();
  }
}

async function runArchive(
  options: CommandOptions,
  signal: AbortSignal,
  fs: ReturnType<typeof createArchiveFs>,
  db: ArchiveDb,
  client?: InstagramClient,
): Promise<number> {
  const reporter = createProgressReporter();

  if (options.command === "build") {
    const summary = buildSite(fs, db, options.outRoot, reporter, options.mediaDir);
    process.stdout.write(`Built ${summary.collections} collections and ${summary.posts} posts at ${summary.indexPath}\n`);
    return 0;
  }
  if (options.command === "compact") {
    const result = await compactMedia(fs, db, options.outRoot, options.mediaDir, reporter, signal);
    process.stdout.write(`Compacted ${result.files} duplicate media files (${result.bytes} bytes)\n`);
    return 0;
  }
  if (options.command === "info") {
    const info = inspectArchive(db);
    process.stdout.write(`${info.collections} collection(s), ${info.posts} post(s)\n`);
    for (const name of info.names) process.stdout.write("  " + name + "\n");
    return 0;
  }

  if (!client) throw new Error("Instagram archive command requires an admitted account.");
  const targets = targetsFor(options, db);
  if (targets.length === 0) throw new UsageError("No targets. Pass @username, --saved, or --tagged @username.\n\n" + USAGE);
  db.bindAccount(client.accountId);
  const now = () => Date.now();
  const pause = (pauseSignal: AbortSignal): Promise<void> => abortableSleep(options.pauseMs, pauseSignal);
  const media = new MediaStore(options.outRoot, db);
  let written = 0;
  let downloaded = 0;
  let skipped = 0;

  for (const target of targets) {
    if (signal.aborted) break;
    const onPark = (failure: InstagramRequestFailure, collection: string, last: string | null): void => {
      parkJob(fs, options.outRoot, {
        reason: failure.kind,
        message: failure.message,
        operation: failure.operation,
        collection,
        lastCompleted: last,
        parkedAt: new Date(now()).toISOString(),
      });
    };
    if (options.command === "scan" || options.command === "update") {
      const summary = await scanTarget({
        target,
        limit: options.limit,
      }, { client, db, reporter, now, signal, pause }, onPark);
      written += summary.written;
    }
    if (options.command === "get" || options.command === "update") {
      const summary = await getTarget({
        outRoot: options.outRoot,
        key: target.key,
        kind: target.kind,
        mediaDir: options.mediaDir,
        limit: options.limit,
        maxMediaBytes: options.maxMediaBytes,
      }, { client, fs, db, reporter, signal, pause, deduplicate: (path, mediaSignal) => media.deduplicate(path, mediaSignal) }, onPark);
      downloaded += summary.downloaded;
      skipped += summary.skipped;
    }
  }
  clearJob(fs, options.outRoot);
  process.stdout.write(`${options.command}: ${written} post(s) recorded, ${downloaded} media file(s) downloaded, ${skipped} skipped.\n`);
  process.stdout.write("Archive: " + options.outRoot + "\n");
  return signal.aborted ? 130 : 0;
}

export async function main(argv: readonly string[]): Promise<number> {
  const interrupt = createInterruptController(INTERRUPT_MESSAGE);
  let command: ReturnType<typeof parseArgs>;
  try {
    command = parseArgs(argv);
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
    process.stdout.write(USAGE);
    return 0;
  }
  if (command.kind === "version") {
    interrupt.close();
    process.stdout.write("instagram-archive 0.1.0\n");
    return 0;
  }
  try {
    const code = await run(command.options, interrupt.signal);
    if (code === 130) {
      process.stderr.write("Interrupted. Saved data is kept; re-running resumes.\n");
      return await dieBySignal(interrupt);
    }
    return code;
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(error.message + "\n");
      return 2;
    }
    if (interrupt.stopped()) {
      process.stderr.write("Interrupted. Saved data is kept; re-running resumes.\n");
      return await dieBySignal(interrupt);
    }
    if (error instanceof InstagramRequestFailure && parksJob(error)) {
      process.stderr.write("Instagram job parked: " + error.message + " Use --resume after resolving it.\n");
      return 3;
    }
    process.stderr.write(`instagram-archive failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    interrupt.close();
  }
}
