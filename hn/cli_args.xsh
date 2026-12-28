##! Hacker News command-line argument parsing.

## Invalid command-line arguments.
export error Usage = Invalid

## Archive output format.
export enum Format { Html, Json }
## Archive request options.
export type Options = {id: Int, format: Format, out: Str?}
## Parsed command-line request.
export enum Parsed { Help, Version, Run(Options) }

## CLI usage text.
export const HELP = """hackernews-archive — archive a public Hacker News discussion

Usage:
  dl hn <item-url|id> [--format html|json] [--out FILE]

Defaults to standalone HTML on stdout. JSON contains the same item records.
Comment permalinks resolve to the containing discussion.
"""

## Parse a safe positive numeric item ID.
export pure numeric_id(input: Str) -> Int? {
  if !rx"^[1-9][0-9]*$".matches(input) { return null }
  let value = input.parse_int() ?? 0
  if value > 9007199254740991 { return null }
  if value == 0 { return null }
  value
}

## Parse command-line arguments.
export pure parse(argv: List[Str]) -> Result[Parsed, Error] {
  if argv.is_empty() or "--help" in argv or "-h" in argv {
    return .Help
  }
  if argv.len() == 1 and argv[0] in ["--version", "-v"] {
    return .Version
  }
  var values: Map[Str] = {}
  var positional: List[Str] = []
  var index = 0
  var literal = false
  while index < argv.len() {
    let arg = argv[index]
    index += 1
    if !literal and arg == "--" { literal = true; continue }
    if !literal and arg.starts_with("-") {
      let body = if arg.starts_with("--") { arg[2..] } else { arg[1..] }
      let pieces = body.split("=", maxsplit: 1)
      let name = pieces[0]
      if name not in ["format", "out"] { return Err(Usage.Invalid(f"Unknown option: {arg}")) }
      if name in values { return Err(Usage.Invalid(f"Repeated option: --{name}")) }
      var value = ""
      if pieces.len() > 1 { value = pieces[1] } else if index < argv.len() and !argv[index].starts_with("-") {
        value = argv[index]
        index += 1
      }
      if value == "" { return Err(Usage.Invalid(f"Missing value for --{name}")) }
      values[name] = value
      continue
    }
    if positional.len() >= 1 { return Err(Usage.Invalid(f"Unexpected argument: {arg}")) }
    positional += [arg]
  }
  let input = if positional.is_empty() { "" } else { positional[0] }
  let id = numeric_id(input)
  if id == null { return Err(Usage.Invalid("Expected an HN item URL or positive integer item ID.")) }
  let format: Format = (match values.get("format") ?? "html" {
    "html" => .Html
    "json" => .Json
    else => { return Err(Usage.Invalid("Expected --format html or json.")) }
  })
  return Run(Options(id: id?, format: format, out: values.get("out") ?? null))
}
