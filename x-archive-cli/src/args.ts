import { readFileSync } from "node:fs";
import { parseCliArgs, UsageError, type ArgSchema } from "../../lib/cli.ts";
import { DEFAULT_MAX_MEDIA_BYTES, parseMediaSize } from "../../lib/media.ts";
import { downloadsRoot } from "./state.ts";

export { UsageError };

export const USAGE = readFileSync(new URL("../../x-archive/usage.txt", import.meta.url), "utf8");

export interface ParsedArgs {
  command: string;
  targets: readonly string[];
  /** The options as given, for x-profile. */
  profileOptions: readonly string[];
  options: {
    action: "download" | "collect" | "export";
    outRoot: string;
    render: boolean;
    maxMediaBytes: number;
    backend: string | undefined;
    session: string | undefined;
    cdpUrl: string | undefined;
  };
}

export type Command =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "download"; args: ParsedArgs }
  | { kind: "lists"; args: ParsedArgs };

export { DEFAULT_MAX_MEDIA_BYTES };

export function parseMaxMediaSize(value: string): number {
  try {
    return parseMediaSize(value);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new UsageError(`${detail}\n\n${USAGE}`);
  }
}

const schema: ArgSchema = {
  values: ["out", "backend", "session", "cdp-url", "max-media-size", "history"],
  flags: ["export-only", "collect-only", "no-render", "no-context", "offline", "single-file"],
  maxPositionals: Number.POSITIVE_INFINITY,
};

export function parseArgs(argv: readonly string[]): Command {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") return { kind: "help" };
  if (command === "--version" || command === "-v") return { kind: "version" };
  if (command !== "download" && command !== "lists") throw new UsageError(`Unknown command "${command}".\n\n${USAGE}`);
  if (rest.includes("--help") || rest.includes("-h")) return { kind: "help" };
  const parsed = parseCliArgs(rest, command === "lists" ? { values: ["out", "backend", "session", "cdp-url"], flags: [], maxPositionals: 0 } : schema);
  if (command === "lists") {
    return { kind: "lists", args: {
      command,
      targets: [],
      profileOptions: [],
      options: {
        action: "download",
        outRoot: parsed.values.get("out") ?? downloadsRoot(),
        render: false,
        maxMediaBytes: DEFAULT_MAX_MEDIA_BYTES,
        backend: parsed.values.get("backend"),
        session: parsed.values.get("session"),
        cdpUrl: parsed.values.get("cdp-url"),
      },
    } };
  }
  const targets = parsed.positional;
  if (targets.length === 0) throw new UsageError(`download needs at least one target: self, @handle, or a profile URL.\n\n${USAGE}`);
  if (parsed.flags.has("export-only") && parsed.flags.has("collect-only")) {
    throw new UsageError(`--export-only and --collect-only are mutually exclusive.\n\n${USAGE}`);
  }
  if (parsed.flags.has("single-file") && (targets.includes("self") || parsed.flags.has("collect-only"))) {
    throw new UsageError(`--single-file works only when exporting profiles, not with self or --collect-only.\n\n${USAGE}`);
  }
  if (parsed.values.has("history") && targets.includes("self")) {
    throw new UsageError(`--history works only with profiles, not with self.\n\n${USAGE}`);
  }
  const action: ParsedArgs["options"]["action"] = parsed.flags.has("export-only") ? "export"
    : parsed.flags.has("collect-only") ? "collect"
    : "download";
  return { kind: "download", args: {
    command,
    targets,
    profileOptions: [
      ...[...parsed.flags].map((name) => `--${name}`),
      ...[...parsed.values].map(([name, value]) => `--${name}=${value}`),
    ],
    options: {
      action,
      outRoot: parsed.values.get("out") ?? downloadsRoot(),
      render: !parsed.flags.has("no-render"),
      maxMediaBytes: parsed.values.has("max-media-size")
        ? parseMaxMediaSize(parsed.values.get("max-media-size")!)
        : DEFAULT_MAX_MEDIA_BYTES,
      backend: parsed.values.get("backend"),
      session: parsed.values.get("session"),
      cdpUrl: parsed.values.get("cdp-url"),
    },
  } };
}
