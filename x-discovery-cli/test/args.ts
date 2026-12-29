import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseCliArgs, UsageError, type ArgSchema } from "../../lib/cli.ts";
import { downloadRoot } from "../../lib/download-root.ts";

export { UsageError };

export const USAGE = `x discover — observe the X home feed and surface arthouse accounts

Usage:
  dl x discover collect [--feed=home-for-you] [--max-pages N]  Observe feed pages
  dl x discover derive [--check-links]                        Rebuild judgments from saved posts
  dl x discover report                                        Print the ranked account report
  dl x discover bootstrap                                     Seed candidates from bookmarks and likes
  dl x discover track                                         Record notable finds in the project ledger
  dl x discover enrich --handles=a,b [--max-pages N]          Sample candidate profiles
  dl x discover follow --handles=a,b [--dry-run]              Follow useful project accounts
  pnpm x:discover <command> [options]                      Same commands without the x wrapper

collect starts a new observation run at the head of the feed and commits each page
transactionally: canonical post versions, per-run appearances, the checkpoint and
the raw response. A second run for the same account is refused until the first ends.
derive and report read saved posts, so heuristics can improve without refetching.

Options:
  --project NAME  discovery project, default movies (x-discovery-core/projects/<name>.json)
  --feed NAME     home-for-you (default) or home-following
  --cdp-url URL   CDP endpoint (default http://127.0.0.1:9222, or X_DISCOVERY_CDP_URL)
  --backend NAME  helium or bctl
  --session NAME  bctl session name
  --max-pages N   page budget per run (default 20)
  --out DIR       output directory (default $DL_ROOT/x/discovery/<project>, or X_DISCOVERY_OUT)
  --check-links   probe up to three resource links per derivation
  --dry-run       report follow decisions without following
  --handles a,b   comma-separated account handles for enrich and follow
  --ledger PATH   override the project ledger path for track and follow
  --help, -h      show this help
  --version, -v   print the version

Press Ctrl-C to stop after the current page; press it again to force exit. The exit
code is 130. Saved pages and checkpoints are kept; a later run starts at the head.
`;

const SCHEMA: ArgSchema = {
  values: ["feed", "cdp-url", "backend", "session", "max-pages", "out", "handles", "project", "ledger"],
  flags: ["check-links", "dry-run"],
  maxPositionals: 0,
};

export interface DiscoverArgs {
  cdpUrl: string;
  outDir: string;
  maxPages: number;
  feed: "home-for-you" | "home-following";
  backend: string | undefined;
  session: string | undefined;
  checkLinks: boolean;
  dryRun: boolean;
  project: string;
  ledger: string | undefined;
}

export type Command =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "collect" | "derive" | "report" | "bootstrap" | "track" | "observe" | "enrich" | "follow"; args: DiscoverArgs & { handles: string[] } };

function defaultOutDir(project: string): string {
  if (process.env["X_DISCOVERY_OUT"]) return process.env["X_DISCOVERY_OUT"];
  return join(downloadRoot(), "x", "discovery", project);
}

export function parseArgs(argv: readonly string[]): Command {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") return { kind: "help" };
  if (command === "--version" || command === "-v") return { kind: "version" };
  if (!["collect", "derive", "report", "bootstrap", "track", "observe", "enrich", "follow"].includes(command)) {
    throw new UsageError("Unknown x discover command \"" + command + "\".\n\n" + USAGE);
  }
  if (rest.includes("--help") || rest.includes("-h")) return { kind: "help" };
  const parsed = parseCliArgs(rest, SCHEMA);
  const feed = parsed.values.get("feed") ?? "home-for-you";
  if (feed !== "home-for-you" && feed !== "home-following") {
    throw new UsageError("--feed must be home-for-you or home-following.");
  }
  const rawMaxPages = parsed.values.get("max-pages") ?? "20";
  const maxPages = Number(rawMaxPages);
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new UsageError("--max-pages must be a positive integer.");
  }
  return {
    kind: command as "collect" | "derive" | "report" | "bootstrap" | "track" | "observe" | "enrich" | "follow",
    args: {
      handles: (parsed.values.get("handles") ?? "").split(",").map((handle) => handle.trim()).filter(Boolean),
      project: parsed.values.get("project") ?? "movies",
      ledger: parsed.values.get("ledger"),
      cdpUrl: parsed.values.get("cdp-url") ?? process.env["X_DISCOVERY_CDP_URL"] ?? "http://127.0.0.1:9222",
      outDir: parsed.values.get("out") ?? defaultOutDir(parsed.values.get("project") ?? "movies"),
      maxPages,
      feed,
      backend: parsed.values.get("backend"),
      session: parsed.values.get("session"),
      checkLinks: parsed.flags.has("check-links"),
      dryRun: parsed.flags.has("dry-run"),
    },
  };
}

export function nativeOptions(argv: readonly string[]): string {
  const root = join(import.meta.dirname, "../..");
  const result = spawnSync(join(root, "xsh/run"), [join(root, "x-discovery/options.xsh"), ...argv], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status === 2) throw new UsageError(result.stderr.replace(/\n$/u, ""));
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout;
}
