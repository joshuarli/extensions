##! Apple Notes command arguments.
use app
use importer
use tansu

type Option = {name: Str, label: Str, description: Str}
const OPTIONS = [
  Option(name: "list", label: "--list", description: "count the notes in each folder and import nothing"),
  Option(name: "server", label: "--server URL", description: "the address of Tansu, such as https://notes.example.com"),
  Option(name: "token-file", label: "--token-file FILE", description: "a file with a token from: tansu client add NAME --scopes save,import"),
  Option(name: "folder", label: "--folder NAME", description: "only the notes in this folder"),
  Option(name: "help", label: "--help, -h", description: "show help"),
]

pure help() -> Result[Str, Error] {
  let options = ["  " + option.label + " ".repeat(19 - option.label.count_chars())? + option.description for option in OPTIONS]
  f"""apple-notes — copy Apple Notes into Tansu once

Usage:
  dl apple-notes --list [--folder NAME]
  dl apple-notes --server URL --token-file FILE [--folder NAME]

Options:
{options.join("\n")}

Ctrl-C stops the import and ends the command with SIGINT (130 in a shell). A
second Ctrl-C stops at once. Run the same command again to continue. Notes that
were imported before are skipped. Apple Notes is only read, never changed.
"""
}

## Command selected by the arguments.
export enum Kind { Help, List, Import }
type Options = {kind: Kind, folder: Str?, server: Str?, token_file: Str?}

## Parse command arguments.
export pure parse(argv: List[Str]) -> Result[Options, Error] {
  if argv.is_empty() or "--help" in argv or "-h" in argv {
    return Options(kind: .Help, folder: null, server: null, token_file: null)
  }
  var values: Map[Str] = {}
  var listing = false
  var ended = false
  var i = 0
  while i < argv.len() {
    let arg = argv[i]
    if !ended and arg == "--" {
      ended = true
      i += 1
      continue
    }
    if ended or !arg.starts_with("-") { fail f"Unexpected argument: {arg}" }
    let body = if arg.starts_with("--") { arg[2..] } else { arg[1..] }
    let parts = body.split("=")
    let name = parts[0]
    if name == "list" {
      if parts.len() > 1 { fail "Option --list does not take a value" }
      if listing { fail "Repeated option: --list" }
      listing = true
    } else if name in [option.name for option in OPTIONS if option.name != "help"] {
      if name in values { fail f"Repeated option: --{name}" }
      var value = ""
      if parts.len() > 1 {
        value = parts[1..].join("=")
      } else {
        if i + 1 >= argv.len() { fail f"Missing value for --{name}" }
        i += 1
        value = argv[i]
        if value.starts_with("-") { fail f"Missing value for --{name}" }
      }
      if value == "" { fail f"Missing value for --{name}" }
      values[name] = value
    } else {
      fail f"Unknown option: {arg}"
    }
    i += 1
  }
  let folder = values.get("folder") ?? null
  let server = values.get("server") ?? null
  let token_file = values.get("token-file") ?? null
  if listing {
    if server != null or token_file != null { fail "--list takes no --server or --token-file." }
    return Options(kind: .List, folder:, server: null, token_file: null)
  }
  if server == null or token_file == null {
    fail "An import needs --server and --token-file. Use --list to see the folders first."
  }
  Options(kind: .Import, folder:, server:, token_file:)
}

proc execute(options: Options) -> Result[Int, Error] {
  let system = run.text uname -s
  guard system.trim() == "Darwin" else { fail "Apple Notes can only be read on a Mac." }
  if options.kind == .List {
    let notes = app.list_notes(options.folder)?
    var counts: Map[Int] = {}
    var locked: Map[Int] = {}
    let folders: List[Str] = collect {
      for ref in notes {
        yield ref.folder when ref.folder not in counts
        counts[ref.folder] = (counts.get(ref.folder) ?? 0) + 1
        if ref.locked { locked[ref.folder] = (locked.get(ref.folder) ?? 0) + 1 }
      }
    }
    for name in folders {
      let detail = if name in locked { f" ({locked[name]} locked)" } else { "" }
      print f"{counts[name]}\t{name}{detail}"
    }
    return 0
  }
  guard options.token_file != null and options.server != null else { fail "Missing import options." }
  let path = options.token_file?
  let token = fp"{path}".read_text()?
  importer.run_import(tansu.connection(options.server?, token)?, options.folder)
}

proc usage(message: Str) -> Int {
  eprint f"dl apple-notes: {message}\nSee: dl apple-notes --help"
  2
}

## Dispatch an Apple Notes command and keep usage errors separate from import failures.
export proc start(argv: List[Str]) -> Result[Int, Error] {
  let options = parse(argv) ?? { return usage(.message) }
  if options.kind == .Help { io.write_stdout(help()?); return 0 }
  match execute(options) {
    Ok(code) => code
    Err(error) => {
      if error is tansu.Failure.Usage { return usage("--server or --token-file cannot be used. " + error.message) }
      eprint f"dl apple-notes: {error.message}"
      1
    }
  }
}
