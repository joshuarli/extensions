import { parseCliArgs, UsageError, type ArgSchema } from "../../lib/cli.ts";
import { DEFAULT_MAX_MEDIA_BYTES, parseMediaSize } from "../../lib/media.ts";
import { downloadsRoot } from "./state.ts";

export { UsageError };

export const USAGE = `x — archive X data to your machine

Usage:
  dl x lists                         Save your following and followers lists
  dl x download self                 Archive your bookmarks and likes
  dl x download <handle>             Archive a profile's posts, reposts and replies
  dl x download <handle> <handle>    Archive several profiles, one after another
  dl x download self <handle>        Combine self and profiles in one run
  dl x download <handle> --single-file
                                     Also save the profile as one HTML file
  dl x download <handle> --history 2021-11
                                     Also search one month for posts the profile leaves out
  dl x download self --export-only   Re-export from saved data (no re-collection)
  dl x download self --no-render     Skip archive.html rendering
  dl x download <handle> --offline   Render without fetching missing pictures
  dl x download <handle> --out DIR   Use DIR as the downloads root instead of the default

Multiple targets are processed serially in the order given. A failure stops the
run; re-running resumes each target from its saved checkpoint.
Press Ctrl-C once to stop after the current page; saved data is kept and the
next run resumes. Press it again to force exit.

Options:
  --export-only   skip collection; rebuild JSON and HTML from saved data. For
                  profiles nothing is downloaded; self still fetches missing media
  --collect-only  collect only; do not export
  --single-file   also write DIR/<handle>/<handle>.html: the whole profile with its
                  pictures in one file (videos link to X). With --export-only or
                  --offline it holds only the pictures already on disk
  --no-context    skip fetching the posts that archived replies answer (saves time on large backfills)
  --history MONTHS
                  also search X for profile posts its feeds left out, newest
                  month first: all, YYYY-MM or YYYY-MM..YYYY-MM. Finished months
                  are not searched again
  --out DIR       downloads root (default: $DL_ROOT/x, or X_ARCHIVE_DOWNLOADS).
                  Bookmarks, likes and social export under DIR/<your-handle>/;
                  a profile exports to DIR/<handle> and is updated in place
  --no-render     skip rendering archive.html
  --offline       render from saved files only; --export-only is always offline
  --max-media-size SIZE
                  largest media file to save (default 16MB; 0 disables the limit).
                  SIZE is bytes or a B/K/M/G suffix, e.g. 16MB or 500KB.
                  Oversized media stays in the archive data but is not written
                  to disk; if its size is unknown it is discarded once the
                  partial download passes the limit.
  --backend NAME  helium (default) or bctl — see "bctl" below
  --session NAME  bctl session to launch or attach to (default: xarchive,
                  or X_ARCHIVE_SESSION)
  --cdp-url URL   attach to an existing CDP endpoint instead of launching
                  helium (http://127.0.0.1:9222) or a bctl session
                  (X_ARCHIVE_CDP_URL)
  --help, -h      show this help
  --version, -v   print the version

Bookmarks, likes and lists read the X session from the browser backend over CDP:
cookies for authentication, and the query IDs/features captured from x.com.
The CLI hot-loads the X Archive extension into the browser and opens the
pages needed for missing credentials; no manual install is required.
If collection fails part-way through, re-running is safe — saved pages are
retained.
Bookmarks and likes resume from the saved checkpoint. A profile scan
starts from the newest posts and stops once it catches up to what is
already archived; the archive database travels in the profile's folder.

Profiles are archived by x-profile, which needs no extension. It works in a
hidden tab through shadowdriver-tab, found on PATH or at
$X_ARCHIVE_SHADOWDRIVER. It also fetches the posts that archived replies
answer — full text, author, metrics, no profile photos or media — so threads
render offline; pass --no-context to skip, and re-running resumes a
partly-finished backfill.

bctl appliance backend:
  x download self --backend bctl
  Uses the dedicated bctl session (default "xarchive") instead of everyday
  Helium: one manual sign-in (\`bctl profile login xarchive\`), then the run
  launches or reuses the appliance session. Requires \`bctl\` on PATH and a
  working Nanos runtime (\`bctl doctor\`).
  For bookmarks, likes and lists the CLI reads the X session cookies from the
  guest over CDP. The guest never reaches x.com; GraphQL and media stay
  host-HTTPS. The appliance has no extension, so seeding from Helium's
  IndexedDB is unavailable and credentials come from the credential cache
  (seeded by any normal Helium run). For profiles the guest's own hidden tab
  asks X, so the guest must reach x.com.
  X_ARCHIVE_BACKEND, X_ARCHIVE_SESSION and X_ARCHIVE_BCTL (binary path)
  override the defaults; X_ARCHIVE_CDP_URL attaches instead of launching.
`;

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
