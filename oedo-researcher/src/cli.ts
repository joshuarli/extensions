import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { UsageError, createInterruptController, dieBySignal, parseCliArgs, type ArgSchema } from "../../lib/cli.ts";
import { createProgressReporter } from "../../lib/progress.ts";
import { downloadRoot } from "../../lib/download-root.ts";
import { abortableSleep, connectInstagram, InstagramRequestFailure } from "../../instagram-client-core/src/index.ts";
import { renderSite } from "./render.ts";
import { repairMedia } from "./repair.ts";
import { DEFAULT_QUERIES, parkJob, runResearch, type ResearchOptions } from "./research.ts";
import { decodeJob } from "./schema.ts";
import { writeAtomic, ResearchStore } from "./store.ts";
import type { JobRecord } from "./types.ts";

interface OptionSpec {
  readonly name: string;
  readonly valueName?: string;
  readonly fallback?: string;
  readonly description: string;
}

interface CommandSpec {
  readonly name: string;
  readonly description: string;
  readonly example: string;
}

const COMMANDS: readonly CommandSpec[] = [
  { name: "research", description: "search Instagram for market photos and rank vendors", example: "dl oedo research --limit-posts 3000 --limit-vendors 50" },
  { name: "build", description: "regenerate the gallery and vendor pages from stored data", example: "dl oedo build --out ./oedo-researcher" },
  { name: "repair", description: "re-download missing photos and refresh expired media URLs", example: "dl oedo repair --out ./oedo-researcher" },
  { name: "stats", description: "print counts and output paths", example: "dl oedo stats --out ./oedo-researcher" },
];

const OPTIONS: readonly OptionSpec[] = [
  { name: "out", valueName: "DIR", fallback: "$DL_ROOT/oedo-researcher", description: "output root" },
  { name: "media-dir", valueName: "DIR", fallback: "photos", description: "photo directory inside the output root" },
  { name: "queries", valueName: "FILE", description: "newline-delimited search queries (overrides defaults; a line starting with \"# \" is a comment)" },
  { name: "limit-posts", valueName: "N", fallback: "3000", description: "stop after N unique posts" },
  { name: "limit-vendors", valueName: "N", fallback: "50", description: "rank and enrich N vendors" },
  { name: "pages", valueName: "N", fallback: "40", description: "maximum search pages per query" },
  { name: "max-images", valueName: "N", fallback: "12", description: "maximum photos per carousel post" },
  { name: "pause-ms", valueName: "N", fallback: "1200", description: "wait N ms between requests" },
  { name: "max-media-size", valueName: "SIZE", fallback: "0 = unlimited", description: "skip media over SIZE, e.g. 20MB" },
  { name: "rate-limit-retries", valueName: "N", fallback: "3", description: "retries after a 429 before parking" },
  { name: "repair-limit", valueName: "N", fallback: "0", description: "posts to check when repairing media (0 = all)" },
  { name: "vendor-posts", valueName: "N", fallback: "0", description: "recent posts to scan per vendor (0 disables)" },
  { name: "vendor-limit", valueName: "N", fallback: "100", description: "vendor profiles to scan when --vendor-posts is set" },
  { name: "resume", description: "continue a parked job" },
  { name: "extend", description: "continue previously capped queries from their cursors" },
  { name: "cdp-url", valueName: "URL", fallback: "http://127.0.0.1:9222", description: "CDP endpoint" },
  { name: "backend", valueName: "NAME", fallback: "helium", description: "helium or bctl" },
  { name: "session", valueName: "NAME", description: "bctl session name" },
];

const ARG_SCHEMA: ArgSchema = {
  values: OPTIONS.filter((option) => option.valueName !== undefined).map((option) => option.name),
  flags: OPTIONS.filter((option) => option.valueName === undefined).map((option) => option.name),
  maxPositionals: 0,
};

function renderUsage(): string {
  const commands = COMMANDS.map((command) => `  ${command.name.padEnd(10)} ${command.description}`).join("\n");
  const options = OPTIONS.map((option) => {
    const label = "--" + option.name + (option.valueName === undefined ? "" : " " + option.valueName);
    const suffix = option.fallback === undefined ? "" : " (default: " + option.fallback + ")";
    return "  " + label.padEnd(24) + option.description + suffix;
  }).join("\n");
  const examples = COMMANDS.map((command) => "  " + command.example).join("\n");
  return `oedo researcher — collect photos and vendor intel from the Oedo Antique Market

Usage:
  dl oedo <command> [options]

Commands:
${commands}

Options:
${options}
  --help, -h               show this help

Examples:
${examples}

Exit codes: 0 success, 1 runtime failure, 2 usage error, 3 parked job, 130 interrupt.

Ctrl-C stops after the current request and keeps saved data; a second Ctrl-C
forces exit (shell status 130). Re-run with --resume to continue.

Results are written to <out>/posts.jsonl, vendors.jsonl, state.json and a
browsable index.html. Only still photos are downloaded; videos and reels are
skipped. Sign in to Instagram in the attached browser once before running.
`;
}

export const USAGE = renderUsage();

function value(name: string, parsed: ReturnType<typeof parseCliArgs>): string | undefined {
  return parsed.values.get(name);
}

function positive(parsed: ReturnType<typeof parseCliArgs>, name: string): number {
  const raw = value(name, parsed);
  if (raw === undefined) return Number(OPTIONS.find((option) => option.name === name)!.fallback);
  const parsedNumber = Number(raw);
  if (!Number.isInteger(parsedNumber) || parsedNumber < 1) {
    throw new UsageError(`oedo: --${name} must be a positive integer, got "${raw}". Try 'dl oedo -h'.`);
  }
  return parsedNumber;
}

function nonNegative(parsed: ReturnType<typeof parseCliArgs>, name: string): number {
  const raw = value(name, parsed);
  if (raw === undefined) return Number(OPTIONS.find((option) => option.name === name)!.fallback);
  const parsedNumber = Number(raw);
  if (!Number.isInteger(parsedNumber) || parsedNumber < 0) {
    throw new UsageError(`oedo: --${name} must be non-negative, got "${raw}". Try 'dl oedo -h'.`);
  }
  return parsedNumber;
}

function parseSize(parsed: ReturnType<typeof parseCliArgs>): number {
  const raw = value("max-media-size", parsed);
  if (raw === undefined) return 0;
  const match = /^(\d+)([KMG]?B?)?$/iu.exec(raw.trim());
  if (match === null) throw new UsageError(`oedo: invalid --max-media-size: ${raw}. Try 'dl oedo -h'.`);
  const unit = (match[2] ?? "").toUpperCase();
  const factor = unit.startsWith("G") ? 1024 ** 3 : unit.startsWith("M") ? 1024 ** 2 : unit.startsWith("K") ? 1024 : 1;
  return Number(match[1]) * factor;
}

function parseCommandArgs(argv: readonly string[]): ReturnType<typeof parseCliArgs> {
  try {
    return parseCliArgs(argv, ARG_SCHEMA);
  } catch (error) {
    if (error instanceof UsageError) throw new UsageError(`oedo: ${error.message} Try 'dl oedo -h'.`);
    throw error;
  }
}

export function parseQueryFile(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("# "));
}

export async function main(argv: readonly string[]): Promise<number> {
  const [first, ...rest] = argv;
  if (first === undefined || first === "--help" || first === "-h" || first === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  const command = COMMANDS.find((candidate) => candidate.name === first);
  if (command === undefined) {
    process.stderr.write(`oedo: unknown command "${first}". Try 'dl oedo -h'.\n`);
    return 2;
  }
  if (rest.includes("--help") || rest.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }

  const interrupt = createInterruptController("Stopping after the current request. Progress is kept; re-run with --resume.");
  let releaseLock: (() => void) | undefined;
  let parked = false;
  try {
    const parsed = parseCommandArgs(rest);
    const outRoot = value("out", parsed) ?? join(downloadRoot(), "oedo-researcher");
    const store = new ResearchStore(outRoot, value("media-dir", parsed) ?? "photos");

    if (command.name === "stats") {
      const posts = await store.loadPosts();
      const vendors = await store.loadVendors();
      process.stdout.write(`${posts.length} post(s), ${vendors.length} vendor(s) at ${outRoot}\n`);
      process.stdout.write(`photos: ${store.mediaDirectory}\n`);
      return 0;
    }
    if (command.name === "build") {
      store.init();
      releaseLock = store.acquireLock();
      const pages = renderSite(store, await store.loadPosts(), await store.loadVendors());
      process.stdout.write("Built " + pages.indexPath + "\n");
      return 0;
    }

    if (command.name === "repair") {
      store.init();
      releaseLock = store.acquireLock();
      const pauseMs = nonNegative(parsed, "pause-ms");
      const client = await connectInstagram({
        backend: value("backend", parsed),
        session: value("session", parsed),
        cdpUrl: value("cdp-url", parsed),
        signal: interrupt.signal,
        onStatus: (message) => process.stderr.write(message + "\n"),
      });
      try {
        const result = await repairMedia({
          maxBytes: parseSize(parsed),
          maxImagesPerPost: positive(parsed, "max-images"),
          limit: nonNegative(parsed, "repair-limit"),
        }, {
          client,
          store,
          signal: interrupt.signal,
          report: (message) => process.stderr.write(message + "\n"),
          pause: (signal) => abortableSleep(pauseMs, signal),
        });
        process.stdout.write(`repair: checked ${result.checked}, downloaded ${result.downloaded}, refreshed ${result.refreshed}, failed ${result.failed}, posts still missing photos ${result.remaining}\n`);
        for (const failure of result.failures) process.stderr.write(`repair failure ${failure.shortcode}: ${failure.message}\n`);
        return 0;
      } finally {
        await client.close();
      }
    }

    let job: JobRecord | undefined;
    if (statSyncSafe(store.jobPath) !== null) {
      let value: unknown;
      try {
        value = JSON.parse(readFileSync(store.jobPath, "utf8"));
      } catch {
        throw new UsageError(`oedo: unreadable job file at ${store.jobPath}. Try 'dl oedo -h'.`);
      }
      job = decodeJob(value, store.jobPath);
      if (job.state === "parked" && !parsed.flags.has("resume")) {
        process.stderr.write(`Research job parked (${job.reason}): ${job.message} Resolve it, then re-run with --resume.\n`);
        return 3;
      }
    }

    const queriesFile = value("queries", parsed);
    const queries = queriesFile === undefined
      ? [...DEFAULT_QUERIES]
      : parseQueryFile(readFileSync(queriesFile, "utf8"));
    if (queries.length === 0) {
      throw new UsageError(`oedo: no search queries found in ${queriesFile}. Try 'dl oedo -h'.`);
    }

    const options: ResearchOptions = {
      outRoot,
      mediaDirectory: value("media-dir", parsed) ?? "photos",
      queries,
      limitPosts: positive(parsed, "limit-posts"),
      limitVendors: positive(parsed, "limit-vendors"),
      pagesPerQuery: positive(parsed, "pages"),
      maxImagesPerPost: positive(parsed, "max-images"),
      pauseMs: nonNegative(parsed, "pause-ms"),
      maxBytes: parseSize(parsed),
      rateLimitRetries: nonNegative(parsed, "rate-limit-retries"),
      resume: parsed.flags.has("resume"),
      extend: parsed.flags.has("extend"),
      vendorPosts: nonNegative(parsed, "vendor-posts"),
      vendorLimit: positive(parsed, "vendor-limit"),
    };

    const reporter = createProgressReporter();
    store.init();
    releaseLock = store.acquireLock();
    if (job?.state === "parked") {
      writeAtomic(store.jobPath, JSON.stringify({ ...job, state: "running" }));
    }
    const client = await connectInstagram({
      backend: value("backend", parsed),
      session: value("session", parsed),
      cdpUrl: value("cdp-url", parsed),
      signal: interrupt.signal,
      onStatus: (message) => process.stderr.write(message + "\n"),
    });
    try {
      const report = await runResearch(options, {
        client,
        store,
        signal: interrupt.signal,
        report: (message) => {
          process.stderr.write(message + "\n");
          reporter.update({ phase: "research", done: 0, total: 0, note: message });
        },
        onImage: () => {},
      });
      if (interrupt.stopped()) {
        process.stderr.write("Interrupted. Progress is kept; re-run with --resume.\n");
        return await dieBySignal(interrupt);
      }
      const pages = renderSite(store, await store.loadPosts(), await store.loadVendors());
      process.stdout.write(`${report.posts} photo posts, ${report.images} images, ${report.vendors} vendors, ${report.skippedVideos} videos/reels skipped.\n`);
      process.stdout.write("Gallery: " + pages.indexPath + "\nVendors: " + pages.vendorsPath + "\nData: " + report.statePath + "\n");
      return 0;
    } catch (error) {
      if (error instanceof InstagramRequestFailure && error.kind !== "stopped") {
        parkJob(store, error, (await store.loadPosts()).length);
        parked = true;
      }
      throw error;
    } finally {
      await client.close();
    }
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(error.message + "\n");
      return 2;
    }
    if (interrupt.stopped()) {
      process.stderr.write("Interrupted. Progress is kept; re-run with --resume.\n");
      return await dieBySignal(interrupt);
    }
    if (error instanceof InstagramRequestFailure && error.kind !== "stopped" && parked) {
      process.stderr.write("Instagram job parked: " + error.message + " Use --resume after resolving it.\n");
      return 3;
    }
    process.stderr.write("oedo research failed: " + (error instanceof Error ? error.message : String(error)) + "\n");
    return 1;
  } finally {
    releaseLock?.();
    interrupt.close();
  }
}

function statSyncSafe(path: string): ReturnType<typeof statSync> | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}
