##! Command line for `dl resolve`: bypass one ad link and print its result.

use backend
use client
use control
use vision

error Usage = Invalid

## Parsed resolve options.
export type Options = {
  link: Str,
  backend: Str?,
  cdp_url: Str?,
}

## Runtime limits; fixtures may supply smaller ones.
export type Limits = {timing: client.Timing}

## Default runtime limits.
export const DEFAULT_LIMITS = Limits(timing: client.DEFAULT_TIMING)

const VERSION = "dl-resolve 0.1.0"
const VALUES = ["backend", "cdp-url"]
const USAGE_BODY = """
dl resolve — bypass an ad link through bypass.vip and print the resolved URL

Usage:
  dl resolve <url> [options]

The link is submitted through bypass.vip in a hidden browser tab attached
to Helium over CDP (port 9222 by default). When the invisible hCaptcha
needs a human, the page opens in a visible tab for you to complete; the
run then resumes and prints the resolved URL on stdout. No API key, no
Python and no extra browser framework are involved. The input URL is
never stored or printed.

Options:
  --backend NAME   helium (default)
  --cdp-url URL    attach to this CDP endpoint (or RESOLVE_CDP_URL)
                   instead of Helium on http://127.0.0.1:9222
  --help, -h       show this help
  --version, -v    print the version

Start Helium with CDP enabled first (the usr launcher does this). The
browser stays user-owned: resolve never launches or terminates it, and
only opens a tab on it.

SIGINT, SIGTERM, SIGHUP and SIGQUIT stop the run. The result is printed
once, on stdout, when it is known.
"""

pure usage_text() -> Str { USAGE_BODY + "\n" }

pure usage(message: Str) -> Error { Usage.Invalid(f"{message}\n\n{usage_text()}") }

pure proc_name_help(argument: Str) -> Bool { argument == "--help" or argument == "-h" }
pure proc_name_version(argument: Str) -> Bool { argument == "--version" or argument == "-v" }

proc get_value(values: Map[Str], key: Str) -> Str? {
  match values.get(key) {
    Ok(found) => found
    Err(_) => null
  }
}

pure valid_link(link: Str) -> Bool {
  match net.parse_url(link) {
    Ok(parsed) => parsed.scheme in ["http", "https"] and (parsed.host ?? "") != ""
    Err(_) => false
  }
}

## Parse one command line.
export proc parse_argv(argv: List[Str]) -> Result[Parsed, Error] {
  if argv.is_empty() { return Parsed(kind: "help", options: null) }
  for argument in argv {
    if proc_name_help(argument) { return Parsed(kind: "help", options: null) }
  }
  for argument in argv {
    if proc_name_version(argument) { return Parsed(kind: "version", options: null) }
  }
  var values: Map[Str] = {}
  var positionals: List[Str] = []
  var index = 0
  var options_ended = false
  while index < argv.len() {
    let arg = argv[index]
    index += 1
    if !options_ended and arg == "--" {
      options_ended = true
      continue
    }
    if !options_ended and arg.starts_with("-") {
      let body = if arg.starts_with("--") { arg.byte_slice(2, arg.byte_len() - 2) } else { arg.byte_slice(1, arg.byte_len() - 1) }
      let pieces = body.split("=", maxsplit: 1)
      let name = pieces[0]
      if name == "" { return Err(usage(f"Unknown option: {arg}")) }
      if name in VALUES {
        if values.get(name) is Ok(_) { return Err(usage(f"Repeated option: --{name}")) }
        var value = ""
        var has_value = pieces.len() > 1
        if has_value {
          value = pieces[1]
        } else if index < argv.len() {
          value = argv[index]
          index += 1
        } else {
          return Err(usage(f"Missing value for --{name}"))
        }
        if value == "" or (!has_value and value.starts_with("-")) {
          return Err(usage(f"Missing value for --{name}"))
        }
        values = values.set(name, value)
        continue
      }
      return Err(usage(f"Unknown option: {arg}"))
    }
    positionals += [arg]
  }
  if positionals.is_empty() { return Err(usage("Missing link URL.")) }
  if positionals.len() > 1 { return Err(usage(f"Unexpected argument: {positionals[1]}")) }
  let link = positionals[0]
  if !valid_link(link) { return Err(usage(f"Not an http(s) URL: {link}")) }
  Parsed(
    kind: "run",
    options: Options(
      link:,
      backend: get_value(values, "backend"),
      cdp_url: get_value(values, "cdp-url"),
    ),
  )
}

type Parsed = {kind: Str, options: Options?}

# Run one resolve and print the resolved URL on stdout.
proc run_command(options: Options, run_: control.Run, limits: Limits) -> Result[Unit, Error] {
  let resolved = backend.resolve(options.backend, options.cdp_url)?
  backend.attachable(resolved.endpoint)?
  let vision_backend = if (e"RESOLVE_NO_VISION" ?? "") == "" { vision.default_backend()? } else { null }
  let session = client.connect(run_, resolved.endpoint, limits.timing, vision_backend)?
  let outcome: Result[Str, Error] = try { client.resolve_link(session, options.link)? }
  match outcome {
    Ok(url) => {
      let closed = client.close(session)
      closed?
      io.write_stdout(url + "\n")
      Ok(())
    }
    Err(error) => {
      let _ = client.close(session)
      Err(error)
    }
  }
}

## Run the command and return its exit status.
export proc start(argv: List[Str], pace: Int = 100, limits: Limits = DEFAULT_LIMITS) -> Result[Int, Error] {
  let parsed = parse_argv(argv)
  let command = match parsed {
    Ok(value) => value
    Err(error) => {
      eprint $error.message
      return if error is Usage.Invalid { 2 } else { 1 }
    }
  }
  if command.kind == "help" {
    io.write_stdout(usage_text())
    return 0
  }
  if command.kind == "version" {
    print $VERSION
    return 0
  }
  let run_ = control.start(pace)?
  let outcome = run_command(command.options ?? Options(link: "", backend: null, cdp_url: null), run_, limits)
  match outcome {
    Err(error) => {
      if control.interrupted(run_)? {
        eprint "Interrupted."
        control.die(run_)?
        return 130
      }
      eprint $error.message
      if error is Usage.Invalid { 2 } else { 1 }
    }
    Ok(_) => {
      if control.interrupted(run_)? {
        eprint "Interrupted."
        control.die(run_)?
        return 130
      }
      0
    }
  }
}
