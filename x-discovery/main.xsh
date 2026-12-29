use command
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
  let parsed = command.parse(argv)
  if let Err(e) = parsed { eprint (e.message); return 2 }
  match parsed? {
    command.Help => { io.write_stdout(command.usage()?); return 0 }
    command.Version => { print "x-discovery-cli 0.2.0"; return 0 }
    command.Offline(action, opts) => offline(action, opts)?
    command.Host(opts) => {
      let node = process.which("node")?
      let host = process.script_path()?.resolve()?.parent().parent() / "x-discovery-cli/src/main.ts"
      unix.exec(process.command_argv(node, [node.display(), host.display(), json.encode(opts)?]))?
      0
    }
  }
}

proc offline(action: command.Local, opts: command.Options) -> Result[Int, Error] {
  if (opts.pages.parse_int() ?? 0) < 1 { eprint "--max-pages must be a positive integer."; return 2 }
  guard rx"^[a-z0-9-]+$".matches(opts.project) else { fail f"Invalid project id \"{opts.project}\"." }
  let config = project_config(opts.project)
  if let Err(e) = config { eprint (e.message); return 2 }
  let override = opts.out ?? e"X_DISCOVERY_OUT" ?? ""
  let out = if override == "" { downloads()? / "x/discovery" / opts.project } else { fp"{override}" }
  if action != command.Bootstrap { records.initialize(out) }
  match action {
    command.Derive => print (derive.rebuild(out, config?, opts.checkLinks)?)
    command.Report => io.write_stdout(report.render(out)?)
    command.Bootstrap => {
      let configured = e"X_ARCHIVE_DOWNLOADS" ?? ""
      let root = if configured == "" { downloads()? / "x" } else { fp"{configured}" }
      let count = candidates.bootstrap(root, out)?
      print f"candidates={count} {out}/candidates.json"
    }
    command.Track => {
      let file = if let name = opts.ledger { fp"{name}" } else { out / "finds.jsonl" }
      let result = ledger.track(out, file)?
      print f"added={result.added} duplicates={result.duplicates} accounts={result.accounts}"
    }
  }
  0
}

match start(args) {
  Ok(code) => exit code
  Err(error) => { eprint f"x discover failed: {error.message}"; exit 1 }
}
