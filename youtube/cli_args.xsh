##! Parse transcript commands.

## Invalid command-line arguments.
export error Usage = Invalid
## Output representation.
export enum Format { Markdown, Srt, Json }
## A YouTube link and its output options.
export type Options = {url: Str, id: Str, language: Str?, format: Format, out: Str?}
## Parsed transcript command.
export enum Parsed { Help, Version, Run(Options) }

## CLI usage text.
export const HELP = """youtube-transcript — fetch a YouTube transcript from the terminal

Usage:
  dl youtube <url> [options]
  dl youtube download <url> [options]  save video or audio (see its --help)

Options:
  --language CODE  preferred transcript language, e.g. en or zh-CN
  --format markdown|srt|json  output format (default markdown)
  --out FILE  write to FILE instead of stdout
  --help, -h  show help
  --version, -v  show version

Exit status:
  0  the transcript was written
  1  a request failed, or YouTube does not play the video
  2  wrong arguments
  3  YouTube plays the video, but it has no captions

Example:
  pnpm dl youtube https://www.youtube.com/watch?v=UH6HCSNs7Os --format=srt
"""

## The video id named by a YouTube address, empty when it names none.
export pure video_id(input: Str) -> Str? {
  let url = net.parse_url(input) ?? { |_| return null }
  let host = url.host ?? ""
  return url.path[1..].split("/")[0] when host == "youtu.be" and url.path != ""
  return null when host not in ["youtu.be", "youtube.com"] and !host.ends_with(".youtube.com")
  for prefix in ["/shorts/", "/live/", "/embed/"] { return url.path.split(prefix)[1].split("/")[0] when prefix in url.path }
  for param in url.params { return param.value when param.name == "v" }
  ""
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
      return Err(Usage.Invalid(f"Unknown option: {arg}")) when name not in ["language", "format", "out"]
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
  let id = video_id(input)
  return Err(Usage.Invalid("Expected a YouTube URL as the only positional argument.")) when id == null
  let name = values.get("format") ?? "markdown"
  let format: Format = match name {
    "markdown" => .Markdown
    "srt" => .Srt
    "json" => .Json
    else => { return Err(Usage.Invalid(f"Unknown format: {name} (expected markdown, srt, or json).")) }
  }
  Run(Options(url: input, id: id?, language: values.get("language") ?? null, format:, out: values.get("out") ?? null))
}
