##! Parse discovery commands before selecting a host.

use arguments

type Option = {name: Str, value: Str, description: Str}

pure options() -> List[Option] {
  [
    Option(name: "project", value: "NAME", description: "discovery project, default movies (x-discovery-core/projects/<name>.json)"),
    Option(name: "feed", value: "NAME", description: "home-for-you (default) or home-following"),
    Option(name: "cdp-url", value: "URL", description: "CDP endpoint (default http://127.0.0.1:9222, or X_DISCOVERY_CDP_URL)"),
    Option(name: "backend", value: "NAME", description: "helium or bctl"),
    Option(name: "session", value: "NAME", description: "bctl session name"),
    Option(name: "max-pages", value: "N", description: "page budget per run (default 20)"),
    Option(name: "out", value: "DIR", description: "output directory (default $DL_ROOT/x/discovery/<project>, or X_DISCOVERY_OUT)"),
    Option(name: "check-links", value: "", description: "probe up to three resource links per derivation"),
    Option(name: "dry-run", value: "", description: "report follow decisions without following"),
    Option(name: "handles", value: "a,b", description: "comma-separated account handles for enrich and follow"),
    Option(name: "ledger", value: "PATH", description: "override the project ledger path for track and follow"),
  ]
}

## Keep help aligned with accepted option names and values.
export pure usage() -> Result[Str, Error] {
  let template = r"""x discover — observe the X home feed and surface arthouse accounts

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
{options}
  --help, -h      show this help
  --version, -v   print the version

Press Ctrl-C to stop after the current page; press it again to force exit. The exit
code is 130. Saved pages and checkpoints are kept; a later run starts at the head.
"""
  var rows: List[Str] = []
  for option in options() {
    let label = "  --" + option.name + (if option.value == "" { "" } else { " " + option.value })
    rows += [label + " ".repeat(18 - label.count_chars())? + option.description]
  }
  template.replace("{options}", with: rows.join("\n"))
}

## Validated discovery flags shared by the native commands and collection host.
export type Options = {
  kind: Str, project: Str, out: Str?, ledger: Str?, feed: Str, pages: Str,
  handles: Str, checkLinks: Bool, dryRun: Bool, cdpUrl: Str?, backend: Str?, session: Str?,
}

## Operations on saved archives.
export enum Local: Str { Derive = "derive", Bootstrap = "bootstrap", Report = "report", Track = "track" }

## Help and version exit before opening any project.
export enum Parsed { Help, Version, Offline(Local, Options), Host(Options) }

## The host converts page limits with JavaScript Number and trims handle lists.
export pure parse(words: List[Str]) -> Result[Parsed, Error] {
  let kind = if words.is_empty() { "" } else { words[0] }
  if kind in ["", "--help", "-h"] { return Help }
  if kind in ["--version", "-v"] { return Version }
  let local = kind.require(Local)
  if local is Err(_) and kind not in ["collect", "observe", "enrich", "follow"] {
    fail f"Unknown x discover command \"{kind}\".\n\n{usage()?}"
  }
  if "--help" in words or "-h" in words { return Help }
  let values = [opt.name for opt in options() if opt.value != ""]
  let flags = [opt.name for opt in options() if opt.value == ""]
  let parsed = arguments.parse(words[1..], values, flags, max_positionals: 0)?
  let v = parsed.values
  let feed = v.get("feed") ?? "home-for-you"
  if feed not in ["home-for-you", "home-following"] { fail "--feed must be home-for-you or home-following." }
  let opts = Options(
    kind:, project: v.get("project") ?? "movies", out: v.get("out") ?? null, ledger: v.get("ledger") ?? null,
    feed:, pages: v.get("max-pages") ?? "20", handles: v.get("handles") ?? "",
    checkLinks: "check-links" in parsed.flags, dryRun: "dry-run" in parsed.flags,
    cdpUrl: v.get("cdp-url") ?? null, backend: v.get("backend") ?? null, session: v.get("session") ?? null,
  )
  if let Ok(action) = local { Offline(action, opts) } else { Host(opts) }
}
