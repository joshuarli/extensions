use browser
use candidates
use collect
use command
use derive
use follow
use interruption
use ledger
use observe
use records
use report
use shadowdriver

let signals = interruption.open()?
defer interruption.finish(signals)
on SIGINT [fs, process, error, io] {
  interruption.stop(signals, "INT")
  if !args.is_empty() and args[0] in ["collect", "enrich", "follow", "observe"] {
    eprint "Stopping after the current page. Saved pages, appearances and checkpoints are kept. Ctrl-C again to force exit."
    io.flush_stderr()
    Ok(())
  } else {
    Ok(())
  }
}
on SIGTERM [fs, process, error] { interruption.stop(signals, "TERM") }

proc downloads() -> Result[Path, Error] {
  let dl = e"DL_ROOT" ?? ""
  if dl == "" { fp"{e"HOME"?}/.local/share/dl" } else { fp"{dl}" }
}

proc project_config(id: Str) -> Result[derive.Config, Error] {
  let root = process.script_path()?.resolve()?.parent().parent()
  let path = root / "x-discovery/projects" / f"{id}.json"
  let raw = json.read(path)
  if let Err(e) = raw { fail f"Could not read project \"{id}\" at {path}: {e.message}" }
  let _ = json.get(raw?, ["resource_hosts"])?.require(List[Str])?
  let _ = json.get(raw?, ["label"])?.require(Str)?
  let _ = json.get(raw?, ["description"])?.require(Str)?
  derive.config(raw?)
}

proc die_stopped(signals: SqliteDb) {
  let signal = match interruption.stopped(signals) {
    Ok(found) => found ?? "INT"
    Err(_) => "INT"
  }
  interruption.clear(signals)
  process.set_signal_action(signal, "default")
  unix.exec(process.command_argv("kill", ["kill", "-s", signal, f"{process.current_pid()?}"]))
}

proc handles_list(raw: Str) -> List[Str] {
  var out: List[Str] = []
  for part in raw.split(",") {
    let trimmed = part.trim()
    if trimmed != "" { out += [trimmed] }
  }
  out
}

proc host(opts: command.Options) -> Result[Int, Error] {
  let max_pages = opts.pages.parse_int() ?? 0
  if max_pages < 1 { eprint "--max-pages must be a positive integer."; return 2 }
  let config = project_config(opts.project)?
  let _ = config
  let override = opts.out ?? e"X_DISCOVERY_OUT" ?? ""
  let out_dir = if override == "" { downloads()? / "x/discovery" / opts.project } else { fp"{override}" }
  let cdp_url = opts.cdpUrl ?? e"X_DISCOVERY_CDP_URL" ?? "http://127.0.0.1:9222"
  let resolved = shadowdriver.resolve("X_ARCHIVE", "xarchive", opts.backend, opts.session, cdp_url)?
  let hint = if resolved.session != null {
    let session_name = resolved.session ?? "xarchive"
    f"Not signed in to X in the bctl session \"{session_name}\". Run `bctl profile login {session_name}` once, then retry."
  } else {
    "Not signed in to X in this Helium (no twid cookie). Sign in to x.com first."
  }
  let root = process.script_path()?.resolve()?.parent().parent()
  let tab_result: Result[browser.Tab, Error] = match shadowdriver.executable("X_ARCHIVE") {
    Ok(driver) => browser.open(driver, resolved.endpoint, "home", [], signals, hint)
    Err(e) => Err(e)
  }
  let tab = tab_result?
  defer browser.close(tab)
  var code = 0
  var failure: Error? = null
  match opts.kind {
    "collect" => {
      match collect.collect_feed(tab, root, out_dir, opts.feed, max_pages, signals) {
        Ok(summary) => io.write_stdout(f"run={summary.runId} account={summary.accountId} pages={summary.pages} posts={summary.posts} new={summary.newPosts} reason={summary.stopReason}\n{summary.outDir}\n")
        Err(e) => failure = e
      }
    }
    "follow" => {
      let ledger_path = if let name = opts.ledger { fp"{name}" } else { out_dir / "finds.jsonl" }
      match follow.follow_handles(tab, ledger_path, out_dir, handles_list(opts.handles), opts.dryRun, signals) {
        Ok(result) => {
          io.write_stdout(f"followed={result.followed.join(",")} already={result.alreadyFollowing.join(",")} dry={result.skipped.join(",")} failures={result.failures.len()}\n")
          for line in result.failures { eprint (line) }
          if result.failures.len() > 0 { code = 1 }
        }
        Err(e) => failure = e
      }
    }
    "enrich" => {
      match collect.enrich(tab, root, out_dir, handles_list(opts.handles), max_pages, signals) {
        Ok(result) => {
          io.write_stdout(f"handles={result.handles} posts={result.posts} failures={result.failures.len()}\n")
          for line in result.failures { eprint (line) }
        }
        Err(e) => failure = e
      }
    }
    "observe" => {
      match observe.observe(tab, "HomeTimeline", tab.viewer, out_dir, signals) {
        Ok(result) => io.write_stdout(f"observations={result.observations} {result.recipePath}\n")
        Err(e) => failure = e
      }
    }
    else => fail f"Unknown x discover command \"{opts.kind}\"."
  }
  if let found = failure {
    var halted = false
    match interruption.stopped(signals) {
      Ok(found) => halted = found != null
      Err(_) => ()
    }
    if halted {
      eprint "Interrupted. Saved pages and checkpoints are kept; the next run starts at the head."
      die_stopped(signals)
    }
    eprint f"x discover failed: {found.message}"
    return 1
  }
  var halted_at_end = false
  match interruption.stopped(signals) {
    Ok(found) => halted_at_end = found != null
    Err(_) => ()
  }
  if halted_at_end { die_stopped(signals) }
  code
}

proc start(argv: List[Str]) -> Result[Int, Error] {
  let parsed = command.parse(argv)
  if let Err(e) = parsed { eprint (e.message); return 2 }
  match parsed? {
    command.Help => { io.write_stdout(command.usage()?); return 0 }
    command.Version => { print "x-discovery-cli 0.2.0"; return 0 }
    command.Offline(action, opts) => offline(action, opts)?
    command.Host(opts) => host(opts)?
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
