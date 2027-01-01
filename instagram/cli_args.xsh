##! Command line parsing, messages and limits of the Instagram archiver.

## Invalid command line usage.
export error Usage = Invalid | Parse(message: Str)

## The version string printed by --version.
export const VERSION = "instagram-archive 0.1.0"
## Default delay between posts and pages in milliseconds.
export const DEFAULT_PAUSE_MS = 1500
## Default largest media file saved, in bytes (512 MB).
export const DEFAULT_MAX_MEDIA_BYTES = 536870912
## The default relative media directory of each collection.
export const DEFAULT_MEDIA_DIRECTORY = "media"
## The working commands accepted as argv[0].
export const COMMANDS = ["scan", "get", "update", "build", "compact", "info", "following", "post"]
const FLAGS = ["saved", "tagged", "resume"]
const VALUES = ["out", "media-dir", "pause-ms", "max-media-size", "limit", "backend", "session", "cdp-url", "expected-account-id"]
const OFFLINE_COMMANDS = ["build", "compact", "info"]

## Parsed options of one command run.
export type Options = {command: Str, collection: Str, out_text: Str, out: Path, media_dir: Str, pause_ms: Int, max_media_bytes: Int, limit: Int?, resume: Bool, expected_account_id: Str?, backend: Str?, session: Str?, cdp_url: Str?, targets: List[Str]}

## The result of parsing argv: a run, help or version request.
export type Parsed = {mode: Str, options: Options?}

## The full help text.
export const USAGE = """dl ig — archive Instagram posts and reels to your machine

Usage:
  dl ig <command> [options] [@username ...]
  dl ig <post-url-or-shortcode> [options]

Commands:
  scan        record profile, tagged, or saved membership
  get         download media for recorded posts
  update      rescan known collections, then download missing media
  build       render the static archive site
  compact     hard-link identical media within the archive
  info        summarize the archive
  following   print the logged-in account's following list
  post        fetch one post by URL or shortcode into its own collection

Options:
  --saved              target the logged-in account's saved collection
  --tagged             target a profile's Tagged tab (@username required)
  --out DIR            archive root (default: $DL_ROOT/ig, or INSTAGRAM_ARCHIVE_DOWNLOADS)
  --media-dir DIR      relative media directory in each collection (default: media)
  --pause-ms N         wait N ms between posts and pages (default: 1500)
  --max-media-size SIZE  skip media over SIZE (default: 512MB, 0 for unlimited)
  --limit N            stop after N posts in this run
  --expected-account-id ID  verify an account, explicitly bind an older unowned archive when writing
  --resume             deliberately resume a parked job
  --backend NAME       helium (default) or bctl
  --session NAME       bctl session name
  --cdp-url URL        attach to an existing CDP endpoint
  --help, -h           show this help
  --version, -v        print the version

Browser and sign-in:
  The default backend attaches to Helium on 127.0.0.1:9222. Sign in to Instagram
  once in that browser. Cookies and tokens are never written to disk.

Parking:
  A rate limit, login redirect, checkpoint, account warning or unrecognized
  response parks the whole job with its reason in job.json. Later runs refuse
  to continue until --resume is passed deliberately.

Interrupts:
  Ctrl-C stops after the current post or media file, keeps saved data and
  terminates by SIGINT (shell status 130); a second Ctrl-C exits immediately.
"""

pure usage(message: Str) -> Error { Usage.Invalid(message + "\n\n" + USAGE) }

pure get_value(values: Map[Str], name: Str) -> Str? {
  if name in values { return values[name] }
  null
}

## Parse a JavaScript-style integer option value.
export pure parse_js_int(value: Str) -> Int? {
  let trimmed = value.trim()
  if trimmed == "" { return 0 }
  if rx"^[+-]?[0-9]+$".matches(trimmed) {
    let digits = if trimmed.starts_with("+") { trimmed[1..] } else { trimmed }
    match digits.parse_int() {
      Ok(found) => return found
      Err(_) => return null
    }
  }
  if rx"^[+-]?0[xX][0-9a-fA-F]+$".matches(trimmed) {
    var negative = false
    var rest = trimmed
    if rest.starts_with("-") { negative = true; rest = rest[1..] }
    if rest.starts_with("+") { rest = rest[1..] }
    var result = 0
    for ch in rest[2..] {
      let lower = ch.lower()
      let digit = "0123456789abcdef".find(lower)
      if digit == null { return null }
      result = result * 16 + (digit ?? 0)
    }
    return if negative { -result } else { result }
  }
  if rx"^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$".matches(trimmed) {
    match trimmed.parse_float() {
      Ok(found) => {
        if found != found or found < -9007199254740991.0 or found > 9007199254740991.0 { return null }
        match found.floor() {
          Ok(whole) => {
            if whole.float() != found { return null }
            return whole
          }
          Err(_) => return null
        }
      }
      Err(_) => return null
    }
  }
  null
}

pure integer_option(value: Str?, name: Str, fallback: Int, minimum: Int) -> Result[Int, Error] {
  if value == null { return fallback }
  let text = value ?? ""
  if text == "" and minimum == 1 { return fallback }
  let parsed = parse_js_int(text)
  if parsed == null or parsed? < minimum {
    let qualifier = if minimum == 0 { "non-negative" } else { "positive" }
    return Err(usage(f"--{name} must be a {qualifier} integer, got \"{text}\"."))
  }
  parsed
}

## Parse a media size with an optional B/KB/MB/GB suffix.
export pure size(text: Str) -> Result[Int, Error] {
  let lower = text.lower()
  let found = rx"^([0-9]+)(b|k|kb|m|mb|g|gb)?$".captures(lower)
  if found.is_empty() {
    return Err(usage(f"--max-media-size must be a non-negative integer with an optional B/KB/MB/GB suffix, got \"{text}\"."))
  }
  let unit = found[2]
  let factor = match unit {
    "k" => 1024
    "kb" => 1024
    "m" => 1048576
    "mb" => 1048576
    "g" => 1073741824
    "gb" => 1073741824
    else => 1
  }
  let number = match found[1].parse_int() {
    Ok(value) => value
    Err(_) => { return Err(usage(f"--max-media-size is too large, got \"{text}\".")) }
  }
  if number < 0 or number > 9007199254740991 / factor {
    return Err(usage(f"--max-media-size is too large, got \"{text}\"."))
  }
  number * factor
}

proc out_root(options_text: Str?, env_downloads: Str, env_root: Str, env_home: Str) -> Result[Str, Error] {
  if options_text != null { return options_text ?? "" }
  if env_downloads != "" { return env_downloads }
  let base = if env_root == "" { fp"{env_home}/.local/share/dl" } else { path.absolute(fp"{env_root}")? }
  (base / "ig").display()
}

pure valid_media_dir(value: Str) -> Bool {
  if "\\" in value { return false }
  for ch in value {
    if (ch.ord() ?? 1) == 0 { return false }
  }
  for part in value.split("/") {
    if part == "" or part == "." or part == ".." { return false }
  }
  true
}

pure expected_id_valid(value: Str) -> Bool {
  if value == "" or value.trim() != value { return false }
  for ch in value {
    let code = ch.ord() ?? 0
    if code <= 31 { return false }
  }
  if rx"\s".matches(value) { return false }
  true
}

## A shortcode from an instagram.com post, reel or bare shortcode, or null.
export pure post_shortcode(text: Str) -> Str? {
  if rx"^[A-Za-z0-9_-]{11,22}$".matches(text) { return text }
  let url = net.parse_url(text) ?? { |_| return null }
  let host = url.host ?? ""
  if host != "instagram.com" and host != "www.instagram.com" { return null }
  let segments = [part for part in url.path.split("/") if part != ""]
  if segments.len() < 2 or segments[0] not in ["p", "reel", "reels", "tv"] { return null }
  let code = segments[1]
  if rx"^[A-Za-z0-9_-]{2,22}$".matches(code) { code } else { null }
}

proc parse_post(argv: List[Str], shortcode: Str) -> Result[Parsed, Error] {
  let rest = argv[1..]
  if "--help" in rest or "-h" in rest { return Parsed(mode: "help", options: null) }
  var values: Map[Str] = {}
  var positional: List[Str] = []
  var index = 0
  var literal = false
  while index < rest.len() {
    let arg = rest[index]
    index += 1
    if arg == "--" and !literal { literal = true; continue }
    if literal or !arg.starts_with("-") {
      if !positional.is_empty() { return Err(usage(f"Unexpected argument: {arg}")) }
      positional += [arg]
      continue
    }
    let body = if arg.starts_with("--") { arg[2..] } else { arg[1..] }
    let pieces = body.split("=", maxsplit: 1)
    let name = pieces[0]
    if name in VALUES {
      if name in values { return Err(usage(f"Repeated option: --{name}")) }
      var value = ""
      if pieces.len() > 1 { value = pieces[1] } else if index < rest.len() and !rest[index].starts_with("-") { value = rest[index]; index += 1 }
      if value == "" { return Err(usage(f"Missing value for --{name}")) }
      values[name] = value
      continue
    }
    if name in FLAGS {
      if pieces.len() > 1 { return Err(usage(f"Option --{name} does not take a value")) }
      if name in values { return Err(usage(f"Repeated option: --{name}")) }
      values[name] = "true"
      continue
    }
    return Err(usage(f"Unknown option: {arg}"))
  }
  if !positional.is_empty() { return Err(usage(f"Unexpected argument: {positional[0]}")) }
  let out_text = out_root(get_value(values, "out"), e"INSTAGRAM_ARCHIVE_DOWNLOADS" ?? "", e"DL_ROOT" ?? "", e"HOME" ?? "")?
  let options: Options = Options(
    command: "post",
    collection: "post",
    out_text:,
    out: path.absolute(fp"{out_text}")?,
    media_dir: get_value(values, "media-dir") ?? DEFAULT_MEDIA_DIRECTORY,
    pause_ms: integer_option(get_value(values, "pause-ms"), "pause-ms", DEFAULT_PAUSE_MS, 0)?,
    max_media_bytes: if get_value(values, "max-media-size") == null { DEFAULT_MAX_MEDIA_BYTES } else { size(get_value(values, "max-media-size") ?? "")? },
    limit: null,
    resume: "resume" in values,
    expected_account_id: get_value(values, "expected-account-id"),
    backend: get_value(values, "backend"),
    session: get_value(values, "session"),
    cdp_url: get_value(values, "cdp-url"),
    targets: [shortcode],
  )
  Parsed(mode: "run", options: options)
}

## Parse argv into help, version or run options.
export proc parse(argv: List[Str]) -> Result[Parsed, Error] {
  if argv.is_empty() { return Parsed(mode: "help", options: null) }
  let command = argv[0]
  if command in ["--help", "-h", "help"] { return Parsed(mode: "help", options: null) }
  if command in ["--version", "-v"] { return Parsed(mode: "version", options: null) }
  if command not in COMMANDS {
    let shortcode = post_shortcode(command)
    if shortcode == null { return Err(usage(f"Unknown command \"{command}\".")) }
    return parse_post(argv, shortcode)
  }
  let rest = argv[1..]
  if "--help" in rest or "-h" in rest { return Parsed(mode: "help", options: null) }
  var flags: Map[Bool] = {}
  var values: Map[Str] = {}
  var positional: List[Str] = []
  var index = 0
  var literal = false
  while index < rest.len() {
    let arg = rest[index]
    index += 1
    if arg == "--" and !literal {
      literal = true
      continue
    }
    if literal or !arg.starts_with("-") {
      if positional.len() >= 64 { return Err(usage(f"Unexpected argument: {arg}")) }
      positional += [arg]
      continue
    }
    let body = if arg.starts_with("--") { arg[2..] } else { arg[1..] }
    if body == "" { return Err(usage(f"Unknown option: {arg}")) }
    let pieces = body.split("=", maxsplit: 1)
    let name = pieces[0]
    if name == "" { return Err(usage(f"Unknown option: {arg}")) }
    if name in FLAGS {
      if pieces.len() > 1 { return Err(usage(f"Option --{name} does not take a value")) }
      if name in flags { return Err(usage(f"Repeated option: --{name}")) }
      flags[name] = true
      continue
    }
    if name in VALUES {
      if name in values { return Err(usage(f"Repeated option: --{name}")) }
      var value = ""
      if pieces.len() > 1 {
        value = pieces[1]
      } else if index < rest.len() and !rest[index].starts_with("-") {
        value = rest[index]
        index += 1
      }
      if value == "" { return Err(usage(f"Missing value for --{name}")) }
      values[name] = value
      continue
    }
    return Err(usage(f"Unknown option: {arg}"))
  }
  if "saved" in flags and "tagged" in flags {
    return Err(usage("--saved and --tagged cannot be combined."))
  }
  var expected: Str? = null
  if "expected-account-id" in values {
    let candidate = values["expected-account-id"]
    if !expected_id_valid(candidate) {
      return Err(usage("--expected-account-id must be a nonempty account ID."))
    }
    if command in OFFLINE_COMMANDS {
      return Err(usage("--expected-account-id applies only to commands that connect to Instagram."))
    }
    expected = candidate
  }
  let media_dir = get_value(values, "media-dir") ?? DEFAULT_MEDIA_DIRECTORY
  if !valid_media_dir(media_dir) {
    return Err(usage("--media-dir must be a relative directory within each collection."))
  }
  let pause_ms = integer_option(get_value(values, "pause-ms"), "pause-ms", DEFAULT_PAUSE_MS, 0)?
  let limit_value = get_value(values, "limit")
  var limit: Int? = null
  if limit_value != null {
    limit = integer_option(limit_value, "limit", 1, 1)?
  }
  let size_value = get_value(values, "max-media-size")
  let max_bytes = if size_value == null { DEFAULT_MAX_MEDIA_BYTES } else { size(size_value ?? "")? }
  let collection = if "saved" in flags { "saved" } else if "tagged" in flags { "tagged" } else { "profile" }
  let downloads_env = e"INSTAGRAM_ARCHIVE_DOWNLOADS" ?? ""
  let out_text = out_root(get_value(values, "out"), downloads_env, e"DL_ROOT" ?? "", e"HOME" ?? "")?
  let out_path = path.absolute(fp"{out_text}")?
  let options: Options = Options(
    command: command,
    collection: collection,
    out_text: out_text,
    out: out_path,
    media_dir: media_dir,
    pause_ms: pause_ms,
    max_media_bytes: max_bytes,
    limit: limit,
    resume: "resume" in flags,
    expected_account_id: expected,
    backend: get_value(values, "backend"),
    session: get_value(values, "session"),
    cdp_url: get_value(values, "cdp-url"),
    targets: positional,
  )
  Parsed(mode: "run", options: options)
}
