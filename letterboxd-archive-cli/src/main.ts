import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Schema } from "effect";
import { lockArchiveFile } from "../../lib/archive-lock.ts";
import { UsageError } from "../../lib/cli.ts";
import {
  ArchiveSchema,
  upsertFilm,
  type Archive,
} from "../../letterboxd-archive-core/src/model.ts";
import { connectLetterboxd } from "../../letterboxd-client-core/src/client.ts";
import { parseArgs, USAGE, type Options } from "./options.ts";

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

function archivePath(root: string, year: number, month: number): string {
  return join(root, "films-" + year + "-" + String(month).padStart(2, "0") + ".json");
}

function readArchive(path: string, year: number, month: number): Archive {
  if (!existsSync(path)) {
    return { schemaVersion: 1, year, month, films: [], updatedAt: new Date().toISOString() };
  }
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  const archive = Schema.decodeUnknownSync(ArchiveSchema)(parsed);
  if (archive.year !== year || archive.month !== month) {
    throw new Error("Archive range does not match its file name: " + path);
  }
  return archive;
}

function writeArchive(path: string, archive: Archive): void {
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(Schema.encodeSync(ArchiveSchema)(archive), null, 2) + "\n", { flag: "wx" });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

async function run(options: Options, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new DOMException("Stopped", "AbortError");
  const root = resolve(options.outRoot);
  mkdirSync(root, { recursive: true });
  const path = archivePath(root, options.year, options.month);
  const unlock = lockArchiveFile(path + ".lock");
  try {
    await runArchive(path, options, signal);
  } finally {
    unlock();
  }
}

async function runArchive(path: string, options: Options, signal: AbortSignal): Promise<void> {
  let archive = readArchive(path, options.year, options.month);
  const client = await connectLetterboxd({
    cdpUrl: options.cdpUrl,
    signal,
    pageDelayMs: options.pauseMs,
    knownReleaseDates: new Map(archive.films.flatMap((film) => film.releaseDate === null ? [] : [[film.url, film.releaseDate]])),
    onStatus: (message) => process.stderr.write(message + "\n"),
  });
  let added = 0;
  let failed = false;
  try {
    for await (const film of client.filmsForMonth(options.year, options.month)) {
      if (signal.aborted) break;
      archive = {
        ...archive,
        films: upsertFilm(archive.films, film),
        updatedAt: new Date().toISOString(),
      };
      writeArchive(path, archive);
      added++;
    }
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    try {
      await client.close();
    } catch (error) {
      if (!failed) throw error;
      process.stderr.write("Could not close the Letterboxd browser page after failure: "
        + (error instanceof Error ? error.message : String(error)) + "\n");
    }
  }
  process.stdout.write(`Saved ${added} film metadata record(s); archive has ${archive.films.length} at ${path}\n`);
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
    await run(command.options, interrupt.signal);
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
