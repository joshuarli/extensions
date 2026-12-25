import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { lockArchiveFile } from "../../lib/archive-lock.ts";
import { UsageError } from "../../lib/cli.ts";
import { browserProfileDir, ensureProfileBrowser } from "../../lib/profile-browser.ts";
import type { FilmMetadata } from "../../letterboxd-archive-core/src/model.ts";
import { connectLetterboxd } from "../../letterboxd-client-core/src/client.ts";
import { parseArgs, parseSlugList, USAGE, type Options } from "./options.ts";
import { archiveDatabasePath, openArchiveStore } from "./sqlite-store.ts";

const WRITE_BATCH_SIZE = 500;
const FILM_ROTATION_BUDGET = 15_000;
export const ROTATION_EXIT_CODE = 42;

type StopSignal = "SIGINT" | "SIGTERM" | "SIGHUP" | "SIGQUIT";

interface InterruptController {
  readonly signal: AbortSignal;
  stopped(): boolean;
  stopSignal(): StopSignal | null;
  close(): void;
}

function createInterruptController(message: string): InterruptController {
  const controller = new AbortController();
  const signals: readonly StopSignal[] = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];
  let received: StopSignal | null = null;
  const listeners = new Map<StopSignal, () => void>();
  const close = (): void => {
    for (const [signal, listener] of listeners) process.off(signal, listener);
  };
  for (const signal of signals) {
    const listener = (): void => {
      if (received !== null) {
        const exitSignal = received;
        close();
        process.kill(process.pid, exitSignal);
        return;
      }
      received = signal;
      process.stderr.write("\n" + message + "\n");
      controller.abort();
    };
    listeners.set(signal, listener);
    process.on(signal, listener);
  }
  return {
    signal: controller.signal,
    stopped: () => controller.signal.aborted,
    stopSignal: () => received,
    close,
  };
}

function dieBySignal(interrupt: InterruptController): Promise<never> {
  const signal = interrupt.stopSignal() ?? "SIGINT";
  interrupt.close();
  process.kill(process.pid, signal);
  return new Promise<never>(() => {});
}

export async function run(options: Options, signal: AbortSignal, connect: typeof connectLetterboxd = connectLetterboxd): Promise<boolean> {
  if (signal.aborted) throw new DOMException("Stopped", "AbortError");
  const root = resolve(options.outRoot);
  mkdirSync(root, { recursive: true });
  const path = archiveDatabasePath(root);
  const unlock = lockArchiveFile(path + ".lock");
  try {
    return await runArchive(path, options, signal, connect);
  } finally {
    unlock();
  }
}

async function runArchive(path: string, options: Options, signal: AbortSignal, connect: typeof connectLetterboxd): Promise<boolean> {
  const store = openArchiveStore(path);
  try {
    let added = 0;
    let pending: FilmMetadata[] = [];
    let failed = false;
    const flush = (): void => {
      if (pending.length === 0) return;
      store.saveFilms(pending);
      pending = [];
    };
    const onStatus = (message: string): void => {
      process.stderr.write(message + "\n");
    };
    const cdpUrl = options.cdpUrl ?? (process.env["LETTERBOXD_CDP_URL"] || undefined)
      ?? await ensureProfileBrowser({ profileDir: browserProfileDir("letterboxd"), signal, onStatus });
    const client = await connect({
      cdpUrl,
      signal,
      pageDelayMs: options.pauseMs,
      filmConcurrency: options.concurrency,
      requestRatePerSec: options.rate > 0 ? options.rate : undefined,
      knownReleaseDate: (href) => store.knownReleaseDateByHref(href),
      onStatus,
      onScanPageComplete: (year, pageNumber, lastEntryHref) => {
        flush();
        if (options.all) store.saveScanPosition(year, pageNumber, lastEntryHref);
      },
    });
    let rotate = false;
    const crawl = async (films: AsyncIterable<FilmMetadata>): Promise<void> => {
      for await (const film of films) {
        if (signal.aborted || rotate) break;
        pending.push(film);
        added++;
        if (added % WRITE_BATCH_SIZE === 0) flush();
        if (added >= FILM_ROTATION_BUDGET) rotate = true;
      }
    };
    try {
      if (options.all) {
        const done = store.completedYears();
        const currentYear = new Date().getFullYear();
        for (let year = currentYear; year >= 1870 && !signal.aborted; year--) {
          if (done.has(year)) continue;
          process.stderr.write("Crawling release year " + year + "\n");
          const resume = store.scanPosition(year);
          await crawl(client.filmsForYear(year, resume === null ? undefined : { pageNumber: resume.lastPage, lastEntryHref: resume.lastHref }));
          if (!signal.aborted && !rotate) {
            store.recordScan(year, 0, store.filmCount());
            store.clearScanPosition(year);
          }
          if (rotate) break;
        }
      } else if (options.slugsFile !== undefined) {
        const slugs = parseSlugList(readFileSync(options.slugsFile, "utf8"));
        process.stderr.write("Fetching " + slugs.length + " film slug(s) from " + options.slugsFile + "\n");
        await crawl(client.filmsBySlug(slugs));
      } else {
        await crawl(client.filmsForMonth(options.year, options.month));
      }
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      try {
        flush();
      } catch (error) {
        if (!failed) throw error;
        process.stderr.write("Could not flush the Letterboxd archive after failure: "
          + (error instanceof Error ? error.message : String(error)) + "\n");
      }
      try {
        await client.close();
      } catch (error) {
        if (!failed) throw error;
        process.stderr.write("Could not close the Letterboxd browser page after failure: "
          + (error instanceof Error ? error.message : String(error)) + "\n");
      }
    }
    if (!signal.aborted && !rotate && !options.all && options.slugsFile === undefined) store.recordScan(options.year, options.month, store.filmCount());
    process.stdout.write(`Saved ${added} film metadata record(s); archive has ${store.filmCount()} at ${path}\n`);
    return rotate;
  } finally {
    store.close();
  }
}

export async function main(argv: readonly string[]): Promise<number> {
  const interrupt = createInterruptController("Stopping after the current film. Saved metadata is kept; re-running resumes. Another stop signal forces exit.");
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
    const revision = process.env["LETTERBOXD_BUILD_REVISION"] ?? "unbuilt";
    if (revision !== "unbuilt" && !/^[0-9a-f]{7,40}$/iu.test(revision)) {
      process.stderr.write("LETTERBOXD_BUILD_REVISION must be a Git revision.\n");
      return 1;
    }
    process.stdout.write("letterboxd-archive 0.1.0 (git " + revision + ")\n");
    return 0;
  }
  try {
    const rotated = await run(command.options, interrupt.signal);
    if (rotated) {
      process.stderr.write("Rotation budget reached; restarting cleanly to bound memory use.\n");
      return 42;
    }
    if (interrupt.stopped()) {
      process.stderr.write("Interrupted. Saved data is kept; re-running resumes.\n");
      return await dieBySignal(interrupt);
    }
    return 0;
  } catch (error) {
    if (interrupt.stopped()) {
      process.stderr.write("Interrupted. Saved data is kept; re-running resumes.\n");
      return await dieBySignal(interrupt);
    }
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
    return 1;
  } finally {
    interrupt.close();
  }
}
