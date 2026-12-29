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
  return null unless rx"^[1-9][0-9]*$".matches(input)
  let value = input.parse_int() ?? 0
  return null when value > 9007199254740991
  return null when value == 0
  value
}

pure thread_id(input: Str) -> Int? {
  let id = numeric_id(input)
  return id when id != null
  let url = net.parse_url(input) ?? { |_| return null }
  if url.origin != "https://news.ycombinator.com" or url.path != "/item" or url.username != "" or url.password != "" { return null }
  let ids = [param.value for param in url.params if param.name == "id"]
  if ids.len() == 1 { numeric_id(ids[0]) } else { null }
}

## Parse command-line arguments.
export pure parse(argv: List[Str]) -> Result[Parsed, Error] {
  return .Help when argv.is_empty() or "--help" in argv or "-h" in argv
  return .Version when argv.len() == 1 and argv[0] in ["--version", "-v"]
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
      return Err(Usage.Invalid(f"Unknown option: {arg}")) when name not in ["format", "out"]
      return Err(Usage.Invalid(f"Repeated option: --{name}")) when name in values
      var value = ""
      if pieces.len() > 1 { value = pieces[1] } else if index < argv.len() and !argv[index].starts_with("-") {
        value = argv[index]
        index += 1
      }
      return Err(Usage.Invalid(f"Missing value for --{name}")) when value == ""
      values[name] = value
      continue
    }
    return Err(Usage.Invalid(f"Unexpected argument: {arg}")) when positional.len() >= 1
    positional += [arg]
  }
  let input = if positional.is_empty() { "" } else { positional[0] }
  let id = thread_id(input)
  if id == null { return Err(Usage.Invalid("Expected an HN item URL or positive integer item ID.")) }
  let format: Format = match values.get("format") ?? "html" {
    "html" => .Html
    "json" => .Json
    else => { return Err(Usage.Invalid("Expected --format html or json.")) }
  }
  Run(Options(id: id?, format:, out: values.get("out") ?? null))
}
