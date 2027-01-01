##! Parse media download commands.

use cli_args

## What a YouTube address names.
export enum Target { Single(Str), Playlist(Str) }
## Kind of file to write.
export enum Kind { Video, Audio }
## A download and its options.
export type Options = {target: Target, kind: Kind, height: Int, out: Str?}
## Parsed download command.
export enum Parsed { Help, Run(Options) }

## Download usage text.
export const HELP = """youtube download — save a YouTube video, its audio, or a playlist

Usage:
  dl <youtube-url> [options]
  dl youtube download <youtube-url> [options]

Options:
  --audio         save the best audio stream without re-encoding (.webm or .m4a)
  --playlist      save the whole playlist when a video link also names one
  --max-height N  largest video height (default 1080)
  --out DIR       output directory (default $DL_ROOT/youtube)
  --help, -h      show help

Video is saved as MP4 with its original-language audio, chapters, metadata and
thumbnail. Subtitles in the original language go in a .srt file beside it.
A playlist is saved in a folder with its name, and its files are numbered.
Ctrl-C stops the download with exit status 130, and the same command resumes it.
Files that already exist are skipped.

ffmpeg must be on PATH. Node is needed only for videos that YouTube serves
with a JavaScript challenge, such as videos made for kids.

For a transcript, use `dl <youtube-url> --transcript`.
"""

pure usage(message: Str) -> Result[Parsed, Error] { Err(cli_args.Usage.Invalid(message)) }

pure target(input: Str, whole: Bool) -> Target? {
  let url = net.parse_url(input) ?? { |_| return null }
  var list = ""
  for param in url.params { if param.name == "list" and list == "" { list = param.value } }
  let id = cli_args.video_id(input)
  return null when id == null
  if (whole or url.path == "/playlist") and rx"^[A-Za-z0-9_-]{2,64}$".matches(list) { return .Playlist(list) }
  return null when whole
  if rx"^[A-Za-z0-9_-]{11}$".matches(id) { .Single(id) } else { null }
}

## Parse command-line arguments after `download`.
export pure parse(argv: List[Str]) -> Result[Parsed, Error] {
  return .Help when argv.is_empty() or "--help" in argv or "-h" in argv
  var input: Str? = null
  var out: Str? = null
  var kind: Kind = .Video
  var whole = false
  var height = 1080
  var index = 0
  var literal = false
  var seen: List[Str] = []
  while index < argv.len() {
    let arg = argv[index]
    index += 1
    if !literal and arg == "--" { literal = true; continue }
    if literal or !arg.starts_with("-") {
      return usage(f"Unexpected argument: {arg}") when input != null
      input = arg
      continue
    }
    let pieces = arg.split("=", maxsplit: 1)
    let name = pieces[0]
    return usage(f"Unknown option: {arg}") when name not in ["--audio", "--playlist", "--out", "--max-height"] or (pieces.len() == 2 and name in ["--audio", "--playlist"])
    return usage(f"Repeated option: {name}") when name in seen
    seen += [name]
    if name == "--audio" { kind = .Audio; continue }
    if name == "--playlist" { whole = true; continue }
    var value = ""
    if pieces.len() == 2 { value = pieces[1] } else if index < argv.len() and !argv[index].starts_with("-") { value = argv[index]; index += 1 }
    return usage(f"Missing value for {name}") when value == ""
    if name == "--out" { out = value } else {
      height = value.parse_int() ?? 0
      return usage("--max-height must be a positive number of pixels.") when height < 1
    }
  }
  let found = target(input ?? "", whole)
  return usage(if whole { "Expected a YouTube link that names a playlist." } else { "Expected a link to a YouTube video or playlist." }) when found == null
  Run(Options(target: found, kind:, height:, out:))
}
