##! Run mixed download batches in order and apply the host exit rules.

use interruption
use summary

type Options = {kind: Str, batches: List[Any], profileOptions: List[Str], action: Str, render: Bool, maxMediaBytes: Int, out: Str?, backend: Str?, session: Str?, cdpUrl: Str?}
type Lists = {folder: Str, following: Int, followers: Int, reason: Str}
type Outcome = {code: Int, failures: List[Str]}

pure signal_name(number: Int) -> Str? {
  match number {
    1 => "HUP"
    2 => "INT"
    3 => "QUIT"
    6 => "ABRT"
    15 => "TERM"
    else => null
  }
}

proc override(name: Str) -> List[Str]? {
  let words = match name {
    "DL_X_LISTS_CMD" => e"DL_X_LISTS_CMD" ?? ""
    "DL_X_SELF_CMD" => e"DL_X_SELF_CMD" ?? ""
    else => e"DL_X_PROFILE_CMD" ?? ""
  }
  if words == "" { null } else { words.split(" ") }
}

proc summaries(path: Path) -> Result[List[summary.Summary], Error] {
  json.decode(path.read_text()?)?.require(List[summary.Summary])
}

proc lists_summary(path: Path) -> Result[Lists, Error] {
  json.decode(path.read_text()?)?.require(Lists)
}

proc run_lists(root: Path, options: Options) -> Result[Int, Error] {
  let words = override("DL_X_LISTS_CMD") ?? [root.display() + "/xsh/run", (root / "x-archive/lists-host.xsh").display()]
  let path = root / ".work/tmp" / f"x-lists-summary-{process.current_pid()?}.json"
  path.parent().mkdir(parents: true)?
  let child = Options(kind: "lists", batches: options.batches, profileOptions: options.profileOptions, action: options.action, render: options.render, maxMediaBytes: options.maxMediaBytes, out: options.out, backend: options.backend, session: options.session, cdpUrl: options.cdpUrl)
  let env = {X_ARCHIVE_SUMMARY_FILE: path.display()}
  var code = 1
  match process.run(process.command_argv(words[0], words + [json.encode(child)?], env:)) {
    Ok(result) => {
      if result.signaled() {
        if let name = signal_name(result.signal_number()?) { interruption.reraise(name) }
      } else {
        code = result.exit_code() ?? 1
        if code == 0 {
          let lists = lists_summary(path)?
          print (summary.lists_line(lists.folder, lists.following, lists.followers, lists.reason))
        }
      }
    }
    Err(e) => eprint f"x lists failed: {e.message}"
  }
  code
}

proc run_self(root: Path, label: Str, options: Options) -> Result[Outcome, Error] {
  eprint $label
  let words = override("DL_X_SELF_CMD") ?? [root.display() + "/xsh/run", (root / "x-archive/self-host.xsh").display()]
  let path = root / ".work/tmp" / f"x-self-summary-{process.current_pid()?}.json"
  path.parent().mkdir(parents: true)?
  let child = Options(kind: "self", batches: options.batches, profileOptions: options.profileOptions, action: options.action, render: options.render, maxMediaBytes: options.maxMediaBytes, out: options.out, backend: options.backend, session: options.session, cdpUrl: options.cdpUrl)
  let env = {X_ARCHIVE_SUMMARY_FILE: path.display()}
  var code = 1
  var failures: List[Str] = []
  match process.run(process.command_argv(words[0], words + [json.encode(child)?], env:)) {
    Ok(result) => {
      if result.signaled() {
        if let name = signal_name(result.signal_number()?) { interruption.reraise(name) }
      } else {
        code = result.exit_code() ?? 1
        if code == 0 {
          for item in summaries(path)? {
            eprint (summary.line("self", item))
            failures += item.failures
          }
        }
      }
    }
    Err(e) => eprint f"x download failed: {e.message}"
  }
  Outcome(code:, failures:)
}

proc run_profile(root: Path, targets: List[Str], options: Options) -> Result[Int, Error] {
  let words = override("DL_X_PROFILE_CMD") ?? [root.display() + "/xsh/run", (root / "x-profile/main.xsh").display()]
  let env = {}
  var code = 1
  match process.run(process.command_argv(words[0], words + targets + options.profileOptions, env:)) {
    Ok(result) => {
      if result.signaled() {
        if let name = signal_name(result.signal_number()?) { interruption.reraise(name) }
      } else {
        code = result.exit_code() ?? 1
      }
    }
    Err(e) => eprint (e.message)
  }
  code
}

## Run the parsed download or lists command and return its exit status.
export proc start(raw: Str, root: Path) -> Result[Int, Error] {
  let options = json.decode(raw)?.require(Options)?
  if options.kind == "lists" { return run_lists(root, options) }
  var failures: List[Str] = []
  for batch in options.batches {
    var label: Str? = null
    match json.get(batch, ["self"], null).require(Str) {
      Ok(found) => label = found
      Err(_) => ()
    }
    if let text = label {
      let outcome = run_self(root, text, options)?
      if outcome.code != 0 { return outcome.code }
      failures += outcome.failures
    } else {
      let targets = [value.require(Str)? for value in batch.require(List[Any])?]
      let code = run_profile(root, targets, options)?
      if code != 0 { return code }
    }
  }
  if failures.is_empty() { return 0 }
  eprint (summary.failures_block(failures))
  1
}
