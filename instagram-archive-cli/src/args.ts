import { DEFAULT_MEDIA_DIRECTORY, type CollectionKind } from "../../instagram-archive-core/src/index.ts";
import { parseCliArgs, UsageError, type ArgSchema } from "../../lib/cli.ts";
import { parseMediaSize } from "../../lib/media.ts";
import { join } from "node:path";
import { downloadRoot } from "../../lib/download-root.ts";

export { UsageError };

export const DEFAULT_PAUSE_MS = 1500;
export const DEFAULT_MAX_MEDIA_BYTES = 512 * 1024 * 1024;

export function parseMaxMediaSize(value: string): number {
  try {
    return parseMediaSize(value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new UsageError(detail + "\n\n" + USAGE);
  }
}

export const COMMANDS = ["scan", "get", "update", "build", "compact", "info", "following"] as const;
export type CommandName = (typeof COMMANDS)[number];

export const USAGE = `dl ig — archive Instagram posts and reels to your machine

Usage:
  dl ig <command> [options] [@username ...]

Commands:
  scan        record profile, tagged, or saved membership
  get         download media for recorded posts
  update      rescan known collections, then download missing media
  build       render the static archive site
  compact     hard-link identical media within the archive
  info        summarize the archive
  following   print the logged-in account's following list

Options:
  --saved              target the logged-in account's saved collection
  --tagged             target a profile's Tagged tab (@username required)
  --out DIR            archive root (default: $DL_ROOT/ig, or INSTAGRAM_ARCHIVE_DOWNLOADS)
  --media-dir DIR      relative media directory in each collection (default: ${DEFAULT_MEDIA_DIRECTORY})
  --pause-ms N         wait N ms between posts and pages (default: 1500)
  --max-media-size SIZE  skip media over SIZE (default: 512MB, 0 for unlimited)
  --limit N            stop after N posts in this run
  --expected-account-id ID  verify an account, explicitly bind an older unowned archive when writing
  --resume             deliberately resume a parked job
  --backend NAME       helium (default) or bctl
  --session NAME       bctl session name
  --cdp-url URL        attach to an existing CDP endpoint
  --help, -h           show this help
  --version, -v        print the version

Browser and sign-in:
  The default backend attaches to Helium on 127.0.0.1:9222. Sign in to Instagram
  once in that browser. Cookies and tokens are never written to disk.

Parking:
  A rate limit, login redirect, checkpoint, account warning or unrecognized
  response parks the whole job with its reason in job.json. Later runs refuse
  to continue until --resume is passed deliberately.

Interrupts:
  Ctrl-C stops after the current post or media file, keeps saved data and
  terminates by SIGINT (shell status 130); a second Ctrl-C exits immediately.
`;

export interface CommandOptions {
  readonly command: CommandName;
  readonly collection: CollectionKind;
  readonly outRoot: string;
  readonly mediaDir: string;
  readonly pauseMs: number;
  readonly maxMediaBytes: number;
  readonly limit: number | null;
  readonly resume: boolean;
  readonly expectedAccountId?: string | undefined;
  readonly backend: string | undefined;
  readonly session: string | undefined;
  readonly cdpUrl: string | undefined;
  readonly targets: readonly string[];
}

export type ParsedCommand =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "run"; readonly options: CommandOptions };

const schema: ArgSchema = {
  values: ["out", "media-dir", "pause-ms", "max-media-size", "limit", "backend", "session", "cdp-url", "expected-account-id"],
  flags: ["saved", "tagged", "resume"],
  maxPositionals: 64,
};

function nonNegative(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new UsageError(`--${name} must be a non-negative integer, got "${value}".\n\n${USAGE}`);
  }
  return parsed;
}

function positive(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new UsageError(`--${name} must be a positive integer, got "${value}".\n\n${USAGE}`);
  }
  return parsed;
}

export function parseArgs(argv: readonly string[]): ParsedCommand {
  const [command, ...rest] = argv;
  if (command === undefined || command === "--help" || command === "-h" || command === "help") return { kind: "help" };
  if (command === "--version" || command === "-v") return { kind: "version" };
  if (!(COMMANDS as readonly string[]).includes(command)) {
    throw new UsageError(`Unknown command "${command}".\n\n${USAGE}`);
  }
  if (rest.includes("--help") || rest.includes("-h")) return { kind: "help" };
  const parsed = parseCliArgs(rest, schema);
  if (parsed.flags.has("saved") && parsed.flags.has("tagged")) {
    throw new UsageError("--saved and --tagged cannot be combined.\n\n" + USAGE);
  }
  const expectedAccountId = parsed.values.get("expected-account-id");
  if (expectedAccountId !== undefined &&
      (expectedAccountId === "" || expectedAccountId.trim() !== expectedAccountId || /[\s\u0000-\u001f]/u.test(expectedAccountId))) {
    throw new UsageError("--expected-account-id must be a nonempty account ID.\n\n" + USAGE);
  }
  if (expectedAccountId !== undefined && (command === "build" || command === "compact" || command === "info")) {
    throw new UsageError("--expected-account-id applies only to commands that connect to Instagram.\n\n" + USAGE);
  }
  const limit = parsed.values.get("limit");
  const maxMediaSize = parsed.values.get("max-media-size");
  const mediaDir = parsed.values.get("media-dir") ?? DEFAULT_MEDIA_DIRECTORY;
  if (mediaDir.split("/").some((part) => part === "" || part === "." || part === "..") || mediaDir.includes("\\") || mediaDir.includes("\0")) {
    throw new UsageError("--media-dir must be a relative directory within each collection.\n\n" + USAGE);
  }
  return {
    kind: "run",
    options: {
      command: command as CommandName,
      collection: parsed.flags.has("saved") ? "saved" : parsed.flags.has("tagged") ? "tagged" : "profile",
      outRoot: parsed.values.get("out") ?? (process.env["INSTAGRAM_ARCHIVE_DOWNLOADS"] || join(downloadRoot(), "ig")),
      mediaDir,
      pauseMs: nonNegative(parsed.values.get("pause-ms"), "pause-ms", DEFAULT_PAUSE_MS),
      maxMediaBytes: maxMediaSize === undefined ? DEFAULT_MAX_MEDIA_BYTES : parseMaxMediaSize(maxMediaSize),
      limit: limit === undefined ? null : positive(limit, "limit", 1),
      resume: parsed.flags.has("resume"),
      expectedAccountId,
      backend: parsed.values.get("backend"),
      session: parsed.values.get("session"),
      cdpUrl: parsed.values.get("cdp-url"),
      targets: parsed.positional,
    },
  };
}
