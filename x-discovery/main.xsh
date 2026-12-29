use arguments
use candidates
use ledger
use derive
use records
use report
use interruption

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error] { interruption.stop(signals, "INT") }
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

const USAGE = "x discover — observe the X home feed and surface arthouse accounts\n\nUsage:\n  dl x discover collect [--feed=home-for-you] [--max-pages N]  Observe feed pages\n  dl x discover derive [--check-links]                        Rebuild judgments from saved posts\n  dl x discover report                                        Print the ranked account report\n  dl x discover bootstrap                                     Seed candidates from bookmarks and likes\n  dl x discover track                                         Record notable finds in the project ledger\n  dl x discover enrich --handles=a,b [--max-pages N]          Sample candidate profiles\n  dl x discover follow --handles=a,b [--dry-run]              Follow useful project accounts\n  pnpm x:discover <command> [options]                      Same commands without the x wrapper\n\ncollect starts a new observation run at the head of the feed and commits each page\ntransactionally: canonical post versions, per-run appearances, the checkpoint and\nthe raw response. A second run for the same account is refused until the first ends.\nderive and report read saved posts, so heuristics can improve without refetching.\n\nOptions:\n  --project NAME  discovery project, default movies (x-discovery-core/projects/<name>.json)\n  --feed NAME     home-for-you (default) or home-following\n  --cdp-url URL   CDP endpoint (default http://127.0.0.1:9222, or X_DISCOVERY_CDP_URL)\n  --backend NAME  helium or bctl\n  --session NAME  bctl session name\n  --max-pages N   page budget per run (default 20)\n  --out DIR       output directory (default $DL_ROOT/x/discovery/<project>, or X_DISCOVERY_OUT)\n  --check-links   probe up to three resource links per derivation\n  --dry-run       report follow decisions without following\n  --handles a,b   comma-separated account handles for enrich and follow\n  --ledger PATH   override the project ledger path for track and follow\n  --help, -h      show this help\n  --version, -v   print the version\n\nPress Ctrl-C to stop after the current page; press it again to force exit. The exit\ncode is 130. Saved pages and checkpoints are kept; a later run starts at the head.\n"
enum Action: Str { Derive = "derive", Bootstrap = "bootstrap", Report = "report", Track = "track" }
type Options = {out: Path, project: Str, file: Path}

proc options(words: List[Str]) -> Result[Options, Error] {
  let parsed = arguments.parse(words, ["feed", "cdp-url", "backend", "session", "max-pages", "out", "handles", "project", "ledger"], ["check-links", "dry-run"])?
  if !parsed.positional.is_empty() { fail f"Unexpected argument: {parsed.positional[0]}" }
  let values = parsed.values
  if (values.get("feed") ?? "home-for-you") not in ["home-for-you", "home-following"] { fail "--feed must be home-for-you or home-following." }
  if ((values.get("max-pages") ?? "20").parse_int() ?? 0) < 1 { fail "--max-pages must be a positive integer." }
  let project = values.get("project") ?? "movies"
  let override = values.get("out") ?? e"X_DISCOVERY_OUT" ?? ""
  let out = if override == "" { downloads()? / "x/discovery" / project } else { fp"{override}" }
  let file = if "ledger" in values { fp"{values["ledger"]}" } else { out / "finds.jsonl" }
  Options(out:, project:, file:)
}

proc downloads() -> Result[Path, Error] {
  let dl = e"DL_ROOT" ?? ""
  if dl == "" { fp"{e"HOME"?}/.local/share/dl" } else { fp"{dl}" }
}

proc project_config(id: Str) -> Result[derive.Config, Error] {
  let root = process.script_path()?.resolve()?.parent().parent()
  let path = root / "x-discovery-core/projects" / f"{id}.json"
  let raw = json.read(path)
  if let Err(e) = raw { fail f"Could not read project \"{id}\" at {path}: {e.message}" }
  let _ = json.get(raw?, ["resource_hosts"])?.require(List[Str])?
  let _ = json.get(raw?, ["label"])?.require(Str)?
  let _ = json.get(raw?, ["description"])?.require(Str)?
  derive.config(raw?)
}

proc start(argv: List[Str]) -> Result[Int, Error] {
  if argv.is_empty() or argv[0] in ["", "--help", "-h"] { io.write_stdout(USAGE); return 0 }
  if argv[0] in ["--version", "-v"] { print "x-discovery-cli 0.2.0"; return 0 }
  let action = argv[0].require(Action)
  if action is Ok(_) and ("--help" in argv or "-h" in argv) {
    io.write_stdout(USAGE)
    return 0
  }
  if action is Err(_) { eprint f"Unknown x discover command \"{argv[0]}\".\n\n{USAGE}"; return 2 }
  let parsed = options(argv[1..])
  if let Err(e) = parsed { eprint (e.message); return 2 }
  let opts = parsed?
  guard rx"^[a-z0-9-]+$".matches(opts.project) else { fail f"Invalid project id \"{opts.project}\"." }
  let config = project_config(opts.project)
  if let Err(e) = config { eprint (e.message); return 2 }
  let out = opts.out
  if action? != Bootstrap { records.initialize(out) }
  match action? {
    Derive => print (derive.rebuild(out, config?, "--check-links" in argv)?)
    Report => io.write_stdout(report.render(out)?)
    Bootstrap => {
      let configured = e"X_ARCHIVE_DOWNLOADS" ?? ""
      let root = if configured == "" { downloads()? / "x" } else { fp"{configured}" }
      let count = candidates.bootstrap(root, out)?
      print f"candidates={count} {out}/candidates.json"
    }
    Track => {
      let result = ledger.track(out, opts.file)?
      print f"added={result.added} duplicates={result.duplicates} accounts={result.accounts}"
    }
  }
  0
}

match start(args) {
  Ok(code) => exit code
  Err(error) => { eprint f"x discover failed: {error.message}"; exit 1 }
}
