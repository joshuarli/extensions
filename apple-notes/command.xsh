##! Apple Notes command arguments.
## Command selected by the arguments.
export enum Kind { Help, List, Import }
type Options = {kind: Kind, folder: Str?, server: Str?, token_file: Str?}

## Parse command arguments.
export pure parse(argv: List[Str]) -> Result[Options, Error] {
  if argv.len() == 0 or "--help" in argv or "-h" in argv {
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
    } else if name in ["server", "token-file", "folder"] {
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
