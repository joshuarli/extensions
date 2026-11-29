import { createInterruptController, dieBySignal, UsageError } from "../../lib/cli.ts";
import { createProgressReporter } from "../../lib/progress.ts";
import {
  abortableSleep,
  connectInstagram,
  InstagramRequestFailure,
  parksJob,
} from "../../instagram-client-core/src/index.ts";
import { parseArgs, USAGE, type CommandOptions } from "./args.ts";
import { lockArchive, openArchiveDb, type ArchiveDb } from "./archive-db.ts";
import { compactMedia, MediaStore } from "./media-store.ts";
import { buildSite } from "./build.ts";
import { createArchiveFs } from "./fs.ts";
import { getTarget } from "./get.ts";
import { assertRunnable, clearJob, parkJob } from "./job.ts";
import { inspectArchive } from "./info.ts";
import { listFollowing } from "./following.ts";
import { scanTarget } from "./scan.ts";
import { collectionKey } from "./store.ts";

const INTERRUPT_MESSAGE = "Stopping after the current post or media file. Saved data is kept; re-running resumes. Ctrl-C again to force exit.";

function targetsFor(options: CommandOptions, db: ArchiveDb): readonly string[] {
  if (options.targets.length > 0) return options.targets;
  if (options.collection === "saved") return ["account"];
  if (options.collection === "tagged") return [];
  return db.listCollections();
}

async function run(options: CommandOptions, signal: AbortSignal): Promise<number> {
  const fs = createArchiveFs();
  if (options.command === "following") {
    assertRunnable(fs, options.outRoot, options.resume);
    const client = await connectInstagram({
      backend: options.backend, session: options.session, cdpUrl: options.cdpUrl, signal,
      onStatus: (message) => process.stderr.write(message + "\n"),
    });
    try {
      const names = await listFollowing(client, createProgressReporter(), signal);
      process.stdout.write(names.join("\n") + (names.length > 0 ? "\n" : ""));
      return 0;
    } finally {
      await client.close();
    }
  }

  const unlock = lockArchive(options.outRoot);
  try {
    assertRunnable(fs, options.outRoot, options.resume);
    const db = openArchiveDb(fs, options.outRoot);
    try {
      return await runArchive(options, signal, fs, db);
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

  const client = await connectInstagram({
    backend: options.backend,
    session: options.session,
    cdpUrl: options.cdpUrl,
    signal,
    onStatus: (message) => process.stderr.write(message + "\n"),
  });
  try {
    if (options.command === "follow") {
      throw new UsageError("follow is not available in this port. Archiving commands only read the account.\n\n" + USAGE);
    }
    if (options.command === "get-post") {
      throw new UsageError("get-post is not available in this port. Use scan @username instead.\n\n" + USAGE);
    }

    const targets = targetsFor(options, db);
    if (targets.length === 0) throw new UsageError("No targets. Pass @username, --saved, or --tagged @username.\n\n" + USAGE);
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
          kind: options.collection,
          limit: options.limit,
        }, { client, db, reporter, now, signal, pause }, onPark);
        written += summary.written;
      }
      if (options.command === "get" || options.command === "update") {
        const { key, kind } = collectionKey(target, options.collection);
        const summary = await getTarget({
          outRoot: options.outRoot,
          key,
          kind,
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
  } finally {
    await client.close();
  }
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
