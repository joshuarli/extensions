##! Option parsing shared by Onefile, ChatGPT and X.

error Usage = Invalid

type Parsed = {values: Map[Str], value_names: List[Str], flags: List[Str], positional: List[Str]}

## Parse the options accepted by a subcommand.
export pure parse(argv: List[Str], values_allowed: List[Str], flags_allowed: List[Str], max_positionals: Int = 1) -> Result[Parsed, Error] {
  var values: Map[Str] = {}
  var value_names: List[Str] = []
  var flags: List[Str] = []
  var positional: List[Str] = []
  var index = 0
  var literal = false
  while index < argv.len() {
    let arg = argv[index]
    index += 1
    if !literal and arg == "--" {
      literal = true
      continue
    }
    if !literal and arg.starts_with("-") {
      let body = if arg.starts_with("--") { arg[2..] } else { arg[1..] }
      let pieces = body.split("=", maxsplit: 1)
      let name = pieces[0]
      if name in flags_allowed {
        if pieces.len() > 1 { return Err(Usage.Invalid(f"Option --{name} does not take a value")) }
        if name in flags { return Err(Usage.Invalid(f"Repeated option: --{name}")) }
        flags += [name]
      } else if name in values_allowed {
        if name in values { return Err(Usage.Invalid(f"Repeated option: --{name}")) }
        var value = ""
        if pieces.len() > 1 { value = pieces[1] } else if index < argv.len() and !argv[index].starts_with("-") {
          value = argv[index]
          index += 1
        }
        if value == "" { return Err(Usage.Invalid(f"Missing value for --{name}")) }
        values[name] = value
        value_names += [name]
      } else {
        return Err(Usage.Invalid(f"Unknown option: {arg}"))
      }
    } else {
      if positional.len() >= max_positionals { return Err(Usage.Invalid(f"Unexpected argument: {arg}")) }
      positional += [arg]
    }
  }
  Parsed(values:, value_names:, flags:, positional:)
}
