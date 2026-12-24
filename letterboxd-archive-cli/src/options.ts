import { join } from "node:path";
import { parseCliArgs, UsageError, type ArgSchema } from "../../lib/cli.ts";
import { downloadRoot } from "../../lib/download-root.ts";
import { isFilmSlug } from "../../letterboxd-client-core/src/operations.ts";

export { UsageError };

const OPTIONS = [
  { name: "year", value: "N", description: "release year (default 2025)" },
  { name: "month", value: "N", description: "release month, 1 to 12 (default 1)" },
  { name: "out", value: "DIR", description: "archive root (default: $DL_ROOT/letterboxd)" },
  { name: "pause-ms", value: "N", description: "wait between fetch chunks (default 250)" },
  { name: "rate", value: "N", description: "max requests per second (default unlimited)" },
  { name: "concurrency", value: "N", description: "films fetched at once (default 4)" },
  { name: "cdp-url", value: "URL", description: "attach to this CDP endpoint (or LETTERBOXD_CDP_URL) instead of the dedicated browser" },
  { name: "slugs-file", value: "FILE", description: "fetch exactly these film slugs (one per line) instead of crawling by year" },
] as const;

const FLAGS = [
  { name: "all", description: "crawl every release year, newest first" },
] as const;

const HELP_OPTIONS = [
  { name: "help", short: "h", description: "show this help" },
  { name: "version", short: "v", description: "print the version and source revision (or unbuilt)" },
] as const;

const COMMAND = {
  name: "films",
  description: "save metadata for films released in a month",
  example: "pnpm dl letterboxd films --year 2025 --month 1",
} as const;

export const USAGE = `dl letterboxd — save public Letterboxd film metadata

Usage:
  dl letterboxd ${COMMAND.name} [options]

${COMMAND.description}:
  ${COMMAND.example}

Options:
${OPTIONS.map((option) => `  ${(`--${option.name} ${option.value}`).padEnd(18)} ${option.description}`).join("\n")}
${HELP_OPTIONS.map((option) => `  ${(`--${option.name}, -${option.short}`).padEnd(18)} ${option.description}`).join("\n")}

The archive stores film identifiers, titles, release tables, descriptions,
genres, themes, studios, countries, languages, cast and crew, artwork URLs,
aggregate ratings, public statistics, and the twelve popular review cards
embedded on each film page. Long truncated review bodies are expanded through
Letterboxd's public full-text endpoint. It does not download images, comments,
recent reviews, lists, watch availability, or member activity. Public pages
need no login. Without --cdp-url the CLI starts Helium, Chromium, or Google
Chrome with a dedicated profile in ~/.local/state/dl/browser-profiles/letterboxd
(or $XDG_STATE_HOME/dl/...) and reuses that browser on later runs; your
everyday browser profile is not touched. If Letterboxd requires sign-in or
presents a Cloudflare challenge, the run stops with that reason; solve the
challenge in the dedicated browser window and retry. With --slugs-file FILE, the
CLI fetches exactly the films listed there (one slug per line, blank lines and
# comments ignored) and skips slugs already in the archive, instead of crawling
a release year; use it to fill films the release index never lists.

SIGINT, SIGTERM, SIGHUP, and SIGQUIT stop after the current film. Pending
metadata is flushed and re-running resumes. A second stop signal forces exit by
the original signal.
`;

export function parseSlugList(text: string): string[] {
  const slugs: string[] = [];
  const seen = new Set<string>();
  for (const raw of text.split("\n")) {
    const slug = raw.trim();
    if (slug === "" || slug.startsWith("#")) continue;
    if (!isFilmSlug(slug)) throw new UsageError('Invalid film slug "' + slug + '" in slug list.\n\n' + USAGE);
    const key = slug.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    slugs.push(slug);
  }
  return slugs;
}

export interface Options {
  readonly year: number;
  readonly month: number;
  readonly all: boolean;
  readonly slugsFile: string | undefined;
  readonly outRoot: string;
  readonly pauseMs: number;
  readonly concurrency: number;
  readonly rate: number;
  readonly cdpUrl: string | undefined;
}

export type ParsedCommand =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "run"; readonly options: Options };

const schema: ArgSchema = {
  values: OPTIONS.map((option) => option.name),
  flags: FLAGS.map((flag) => flag.name),
  maxPositionals: 1,
};

function numberOption(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new UsageError("--" + name + " must be an integer.\n\n" + USAGE);
  return parsed;
}

export function parseArgs(argv: readonly string[]): ParsedCommand {
  const [command, ...rest] = argv;
  const helpOption = HELP_OPTIONS[0];
  const versionOption = HELP_OPTIONS[1];
  const isHelp = (argument: string): boolean => argument === "--" + helpOption.name || argument === "-" + helpOption.short;
  const isVersion = (argument: string): boolean => argument === "--" + versionOption.name || argument === "-" + versionOption.short;
  if (command === undefined || command === "help" || command !== undefined && isHelp(command)) return { kind: "help" };
  if (command !== undefined && isVersion(command)) return { kind: "version" };
  if (command !== "films") throw new UsageError('Unknown command "' + command + '".\n\n' + USAGE);
  if (rest.some(isHelp)) return { kind: "help" };
  if (rest.some(isVersion)) return { kind: "version" };
  const parsed = parseCliArgs(rest, schema);
  if (parsed.positional.length > 0) throw new UsageError("Unexpected argument: " + parsed.positional[0] + "\n\n" + USAGE);
  const all = parsed.flags.has("all");
  if (all && (parsed.values.has("year") || parsed.values.has("month"))) throw new UsageError("--all cannot be combined with --year or --month.\n\n" + USAGE);
  const slugsFile = parsed.values.get("slugs-file");
  if (slugsFile !== undefined && (all || parsed.values.has("year") || parsed.values.has("month"))) {
    throw new UsageError("--slugs-file cannot be combined with --all, --year or --month.\n\n" + USAGE);
  }
  const year = numberOption(parsed.values.get("year"), "year", 2025);
  const month = numberOption(parsed.values.get("month"), "month", 1);
  const pauseMs = numberOption(parsed.values.get("pause-ms"), "pause-ms", 250);
  const concurrency = numberOption(parsed.values.get("concurrency"), "concurrency", 4);
  const rate = numberOption(parsed.values.get("rate"), "rate", 0);
  if (year < 1870 || year > 3000) throw new UsageError("--year must be between 1870 and 3000.\n\n" + USAGE);
  if (month < 1 || month > 12) throw new UsageError("--month must be between 1 and 12.\n\n" + USAGE);
  if (pauseMs < 0 || pauseMs > 60_000) throw new UsageError("--pause-ms must be between 0 and 60000.\n\n" + USAGE);
  if (concurrency < 1 || concurrency > 16) throw new UsageError("--concurrency must be between 1 and 16.\n\n" + USAGE);
  if (rate < 0 || rate > 100) throw new UsageError("--rate must be between 0 (unlimited) and 100.\n\n" + USAGE);
  return {
    kind: "run",
    options: {
      year,
      month,
      all,
      slugsFile,
      outRoot: parsed.values.get("out") ?? join(downloadRoot(), "letterboxd"),
      pauseMs,
      concurrency,
      rate,
      cdpUrl: parsed.values.get("cdp-url"),
    },
  };
}
