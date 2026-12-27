##! Command line, help text and command dispatch of the Oedo researcher.

use browser
use control
use failures
use store

use repair
use render
use research

## Invalid command line usage.
export error Usage = Invalid(message: Str)

type Parsed = {values: Map[Str], flags: Map[Bool]}

const COMMAND_NAMES = ["research", "build", "repair", "stats"]
const FLAG_NAMES = ["resume", "extend"]
const VALUE_NAMES = ["out", "media-dir", "queries", "limit-posts", "limit-vendors", "pages", "max-images", "pause-ms", "max-media-size", "rate-limit-retries", "repair-limit", "vendor-posts", "vendor-limit", "cdp-url", "backend", "session"]

const USAGE = """
oedo researcher — collect photos and vendor intel from the Oedo Antique Market

Usage:
  dl oedo <command> [options]

Commands:
  research   search Instagram for market photos and rank vendors
  build      regenerate the gallery and vendor pages from stored data
  repair     re-download missing photos and refresh expired media URLs
  stats      print counts and output paths

Options:
  --out DIR               output root (default: $DL_ROOT/oedo-researcher)
  --media-dir DIR         photo directory inside the output root (default: photos)
  --queries FILE          newline-delimited search queries (overrides defaults; a line starting with "# " is a comment)
  --limit-posts N         stop after N unique posts (default: 3000)
  --limit-vendors N       rank and enrich N vendors (default: 50)
  --pages N               maximum search pages per query (default: 40)
  --max-images N          maximum photos per carousel post (default: 12)
  --pause-ms N            wait N ms between requests (default: 1200)
  --max-media-size SIZE   skip media over SIZE, e.g. 20MB (default: 0 = unlimited)
  --rate-limit-retries N  retries after a 429 before parking (default: 3)
  --repair-limit N        posts to check when repairing media (0 = all) (default: 0)
  --vendor-posts N        recent posts to scan per vendor (0 disables) (default: 0)
  --vendor-limit N        vendor profiles to scan when --vendor-posts is set (default: 100)
  --resume                continue a parked job
  --extend                continue previously capped queries from their cursors
  --cdp-url URL           CDP endpoint (default: http://127.0.0.1:9222)
  --backend NAME          helium or bctl (default: helium)
  --session NAME          bctl session name
  --help, -h               show this help

Examples:
  dl oedo research --limit-posts 3000 --limit-vendors 50
  dl oedo build --out ./oedo-researcher
  dl oedo repair --out ./oedo-researcher
  dl oedo stats --out ./oedo-researcher

Exit codes: 0 success, 1 runtime failure, 2 usage error, 3 parked job, 130 interrupt.

Ctrl-C stops after the current request and keeps saved data; a second Ctrl-C
forces exit (shell status 130). Re-run with --resume to continue.

Results are written to <out>/posts.jsonl, vendors.jsonl, state.json and a
browsable index.html. Only still photos are downloaded; videos and reels are
skipped. Sign in to Instagram in the attached browser once before running.
"""

## The full help text.
export proc usage_text() -> Str { USAGE + "\n" }

proc option_error(message: Str) -> Error {
  Usage.Invalid(message: "oedo: " + message + " Try 'dl oedo -h'.")
}

proc parse_rest(rest: List[Str]) -> Result[Parsed, Error] {
  var flags: Map[Bool] = {}
  var values: Map[Str] = {}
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
      return Err(option_error("Unexpected argument: " + arg))
    }
    let body = if arg.starts_with("--") { arg[2..] } else { arg[1..] }
    if body == "" { return Err(option_error("Unknown option: " + arg)) }
    let pieces = body.split("=", maxsplit: 1)
    let name = pieces[0]
    if name == "" { return Err(option_error("Unknown option: " + arg)) }
    if name in FLAG_NAMES {
      if pieces.len() > 1 { return Err(option_error("Option --" + name + " does not take a value")) }
      if name in flags { return Err(option_error("Repeated option: --" + name)) }
      flags[name] = true
      continue
    }
    if name in VALUE_NAMES {
      if name in values { return Err(option_error("Repeated option: --" + name)) }
      var value = ""
      var separate = false
      if pieces.len() > 1 {
        value = pieces[1]
      } else if index < rest.len() and !rest[index].starts_with("-") {
        value = rest[index]
        separate = true
      }
      if value == "" { return Err(option_error("Missing value for --" + name)) }
      values[name] = value
      if separate { index += 1 }
      continue
    }
    return Err(option_error("Unknown option: " + arg))
  }
  Parsed(values: values, flags: flags)
}

proc value(parsed: Parsed, name: Str) -> Str? {
  match parsed.values.get(name) {
    Ok(found) => found
    Err(_) => null
  }
}

proc has_flag(parsed: Parsed, name: Str) -> Bool { name in parsed.flags }

pure float_to_integer(value: Float) -> Int? {
  if value != value or value > 1.0e308 or value < -1.0e308 { return null }
  let floored = value.floor() ?? 0
  if floored.float() == value { floored } else { null }
}

proc js_number(text: Str) -> Float? {
  let trimmed = store.trim_js(text)
  if trimmed == "" { return 0.0 }
  if rx"^0[xX][0-9a-fA-F]+$".matches(trimmed) {
    var value = 0.0
    for character in trimmed[2..] {
      let digit = "0123456789abcdef".find(character.lower())
      if digit == null { return null }
      value = value * 16.0 + (digit ?? 0).float()
    }
    return value
  }
  if rx"^0[bB][01]+$".matches(trimmed) {
    var value = 0.0
    for character in trimmed[2..] {
      let digit = if character == "1" { 1 } else { 0 }
      value = value * 2.0 + digit.float()
    }
    return value
  }
  if rx"^0[oO][0-7]+$".matches(trimmed) {
    var value = 0.0
    for character in trimmed[2..] {
      let digit = "01234567".find(character)
      if digit == null { return null }
      value = value * 8.0 + (digit ?? 0).float()
    }
    return value
  }
  if !rx"^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$".matches(trimmed) { return null }
  match trimmed.parse_float() {
    Ok(found) => if found == found { found } else { null }
    Err(_) => null
  }
}

proc positive(parsed: Parsed, name: Str) -> Result[Int, Error] {
  let raw = value(parsed, name)
  let fallback = match name {
    "limit-posts" => 3000
    "limit-vendors" => 50
    "pages" => 40
    "max-images" => 12
    "vendor-limit" => 100
    else => 1
  }
  if raw == null { return fallback }
  let text = raw?
  let number = js_number(text)
  if number == null {
    return Err(Usage.Invalid(message: "oedo: --" + name + " must be a positive integer, got \"" + text + "\". Try 'dl oedo -h'."))
  }
  let integer = float_to_integer(number?)
  if integer == null or (integer ?? 0) < 1 {
    return Err(Usage.Invalid(message: "oedo: --" + name + " must be a positive integer, got \"" + text + "\". Try 'dl oedo -h'."))
  }
  integer?
}

proc nonnegative(parsed: Parsed, name: Str) -> Result[Int, Error] {
  let raw = value(parsed, name)
  let fallback = match name {
    "pause-ms" => 1200
    "rate-limit-retries" => 3
    "repair-limit" => 0
    "vendor-posts" => 0
    else => 0
  }
  if raw == null { return fallback }
  let text = raw?
  let number = js_number(text)
  if number == null {
    return Err(Usage.Invalid(message: "oedo: --" + name + " must be non-negative, got \"" + text + "\". Try 'dl oedo -h'."))
  }
  let integer = float_to_integer(number?)
  if integer == null or (integer ?? -1) < 0 {
    return Err(Usage.Invalid(message: "oedo: --" + name + " must be non-negative, got \"" + text + "\". Try 'dl oedo -h'."))
  }
  integer?
}

proc parse_size(raw: Str?) -> Result[Int, Error] {
  if raw == null { return 0 }
  let text = raw?
  let trimmed = store.trim_js(text)
  let found = rx"(?i)^([0-9]+)([kmg]?b?)?$".captures(trimmed)
  if found.len() < 2 {
    return Err(Usage.Invalid(message: "oedo: invalid --max-media-size: " + text + ". Try 'dl oedo -h'."))
  }
  let unit = found[2].upper()
  let factor = if unit.starts_with("G") {
    1073741824
  } else if unit.starts_with("M") {
    1048576
  } else if unit.starts_with("K") {
    1024
  } else {
    1
  }
  let count = match found[1].parse_int() {
    Ok(found_count) => found_count
    Err(_) => { return Err(Usage.Invalid(message: "oedo: invalid --max-media-size: " + text + ". Try 'dl oedo -h'.")) }
  }
  count * factor
}

## Keep nonempty query lines that do not start with a comment marker.
export pure parse_query_file(text: Str) -> List[Str] {
  var out: List[Str] = []
  for line in text.split("\n") {
    let trimmed = store.trim_js(line)
    if trimmed != "" and !trimmed.starts_with("# ") {
      out += [trimmed]
    }
  }
  out
}

proc download_root() -> Result[Str, Error] {
  let env_root = e"DL_ROOT" ?? ""
  if env_root != "" {
    return path.absolute(fp"{env_root}")?.display()
  }
  let home = e"HOME" ?? ""
  path.absolute(fp"{home}/.local/share/dl")?.display()
}

proc does_park(error: Error) -> Bool {
  match error {
    failures.Failure.Auth {..} => true
    failures.Failure.RateLimit {..} => true
    failures.Failure.Checkpoint {..} => true
    failures.Failure.Warning {..} => true
    failures.Failure.Unrecognized {..} => true
    failures.Failure.Transport {..} => true
    failures.Failure.Shape {..} => true
    failures.Failure.AccountMismatch {..} => true
    else => false
  }
}

proc park_reason(error: Error) -> Str {
  match error {
    failures.Failure.Auth {..} => "auth"
    failures.Failure.AccountMismatch {..} => "auth"
    failures.Failure.RateLimit {..} => "rate_limit"
    failures.Failure.Checkpoint {..} => "checkpoint"
    failures.Failure.Warning {..} => "warning"
    failures.Failure.Unrecognized {..} => "unrecognized"
    failures.Failure.Transport {..} => "transport"
    failures.Failure.Shape {..} => "shape"
    else => "unknown"
  }
}

proc park_operation(error: Error) -> Str {
  match error {
    failures.Failure.Auth {operation, ..} => operation
    failures.Failure.RateLimit {operation, ..} => operation
    failures.Failure.Checkpoint {operation, ..} => operation
    failures.Failure.Warning {operation, ..} => operation
    failures.Failure.Unrecognized {operation, ..} => operation
    failures.Failure.Transport {operation, ..} => operation
    failures.Failure.Shape {operation, ..} => operation
    failures.Failure.AccountMismatch {..} => "session"
    else => "session"
  }
}

proc do_stats(store_: store.ResearchStore) -> Result[Int, Error] {
  let posts = store.load_posts(store_)?
  let vendors = store.load_vendors(store_)?
  io.write_stdout(f"{posts.len()} post(s), {vendors.len()} vendor(s) at {store_.root_text}\n")
  io.write_stdout("photos: " + store_.media_text + "\n")
  0
}

proc do_build(parsed: Parsed, store_: store.ResearchStore, run_: control.Run) -> Result[Int, Error] {
  store.init_store(store_)?
  var lock_held = false
  defer { if lock_held { let _ = store.release_lock(store_) } }
  store.acquire_lock(store_)?
  lock_held = true
  let posts = store.load_posts(store_)?
  let vendors = store.load_vendors(store_)?
  let pages = render.render_site(store_, posts, vendors)?
  io.write_stdout("Built " + pages.index_path + "\n")
  0
}

proc do_repair(parsed: Parsed, store_: store.ResearchStore, run_: control.Run) -> Result[Int, Error] {
  store.init_store(store_)?
  var lock_held = false
  defer { if lock_held { let _ = store.release_lock(store_) } }
  store.acquire_lock(store_)?
  lock_held = true
  let pause_ms = nonnegative(parsed, "pause-ms")?
  let client = browser.connect(run_, null, value(parsed, "backend"), value(parsed, "session"), value(parsed, "cdp-url"))?
  var client_open = true
  defer { if client_open { let _ = browser.close(client.tab) } }
  let max_bytes = parse_size(value(parsed, "max-media-size"))?
  let max_images = positive(parsed, "max-images")?
  let limit = nonnegative(parsed, "repair-limit")?
  let options = repair.RepairOptions(max_bytes: max_bytes, max_images_per_post: max_images, limit: limit)
  let result = repair.repair_media(client.tab, store_, options, pause_ms, run_)?
  io.write_stdout(f"repair: checked {result.checked}, downloaded {result.downloaded}, refreshed {result.refreshed}, failed {result.failed}, posts still missing photos {result.remaining}\n")
  for failure in result.failures {
    eprint ("repair failure " + failure.shortcode + ": " + failure.message)
  }
  0
}

proc do_research(parsed: Parsed, store_: store.ResearchStore, run_: control.Run) -> Result[Int, Error] {
  var job: store.Job? = null
  let job_exists = match fs.stat(store_.job_path) {
    Ok(_) => true
    Err(_) => false
  }
  if job_exists {
    let unreadable = "oedo: unreadable job file at " + store_.job_path.display() + ". Try 'dl oedo -h'."
    let text = match try { store_.job_path.read_text()? } {
      Ok(found) => found
      Err(_) => { return Err(Usage.Invalid(message: unreadable)) }
    }
    let decoded = json.decode(text)
    if decoded is Err(_) { return Err(Usage.Invalid(message: unreadable)) }
    let decoded_job = store.decode_job(decoded ?? null, store_.job_path.display())?
    job = decoded_job
    if decoded_job.state == "parked" and !has_flag(parsed, "resume") {
      eprint ("Research job parked (" + decoded_job.reason + "): " + decoded_job.message + " Resolve it, then re-run with --resume.")
      return 3
    }
  }
  let queries_file = value(parsed, "queries")
  var queries: List[Str] = []
  if queries_file == null {
    for query in research.DEFAULT_QUERIES { queries += [query] }
  } else {
    let file = queries_file?
    let text = fp"{file}".read_text()?
    queries = parse_query_file(text)
  }
  if queries.is_empty() {
    let file_text = if queries_file == null { "" } else { queries_file ?? "" }
    return Err(Usage.Invalid(message: "oedo: no search queries found in " + file_text + ". Try 'dl oedo -h'."))
  }
  let options = research.ResearchOptions(
    queries: queries,
    limit_posts: positive(parsed, "limit-posts")?,
    limit_vendors: positive(parsed, "limit-vendors")?,
    pages_per_query: positive(parsed, "pages")?,
    max_images_per_post: positive(parsed, "max-images")?,
    pause_ms: nonnegative(parsed, "pause-ms")?,
    max_bytes: parse_size(value(parsed, "max-media-size"))?,
    rate_limit_retries: nonnegative(parsed, "rate-limit-retries")?,
    resume: has_flag(parsed, "resume"),
    extend: has_flag(parsed, "extend"),
    vendor_posts: nonnegative(parsed, "vendor-posts")?,
    vendor_limit: positive(parsed, "vendor-limit")?,
  )
  store.init_store(store_)?
  var lock_held = false
  defer { if lock_held { let _ = store.release_lock(store_) } }
  store.acquire_lock(store_)?
  lock_held = true
  if job != null {
    let current_job = job?
    if current_job.state == "parked" {
      store.write_running_job(store_, current_job)?
    }
  }
  let client = browser.connect(run_, null, value(parsed, "backend"), value(parsed, "session"), value(parsed, "cdp-url"))?
  var client_open = true
  defer { if client_open { let _ = browser.close(client.tab) } }
  match research.run_research(client.tab, store_, options, run_) {
    Ok(report) => {
      if control.interrupted(run_)? {
        eprint "Interrupted. Progress is kept; re-run with --resume."
        control.die(run_)
        return 130
      }
      let posts = store.load_posts(store_)?
      let vendors = store.load_vendors(store_)?
      let pages = render.render_site(store_, posts, vendors)?
      io.write_stdout(f"{report.posts} photo posts, {report.images} images, {report.vendors} vendors, {report.skipped_videos} videos/reels skipped.\n")
      io.write_stdout("Gallery: " + pages.index_path + "\nVendors: " + pages.vendors_path + "\nData: " + report.state_path + "\n")
      0
    }
    Err(e) => {
      var parked = false
      if does_park(e) {
        let current_posts = store.load_posts(store_)?
        let parked_at = control.now()?
        let job_record = store.Job(state: "parked", reason: park_reason(e), message: e.message, operation: park_operation(e), posts: current_posts.len(), parked_at: parked_at, legacy: false)
        store.write_parked_job(store_, job_record)?
        parked = true
      }
      if control.interrupted(run_)? {
        eprint "Interrupted. Progress is kept; re-run with --resume."
        control.die(run_)
        return 130
      }
      if parked {
        eprint ("Instagram job parked: " + e.message + " Use --resume after resolving it.")
        return 3
      }
      Err(e)
    }
  }
}

proc run_command(command: Str, rest: List[Str], run_: control.Run) -> Result[Int, Error] {
  let parsed = parse_rest(rest)?
  var out_root = store.join_text(download_root()?, "oedo-researcher")
  if let selected = value(parsed, "out") { out_root = selected }
  let media_name = value(parsed, "media-dir") ?? "photos"
  let store_ = store.research_store(out_root, media_name)?
  if command == "stats" { return do_stats(store_)? }
  if command == "build" { return do_build(parsed, store_, run_)? }
  if command == "repair" { return do_repair(parsed, store_, run_)? }
  do_research(parsed, store_, run_)
}

## Run the command and return its exit status. pace scales every wait in percent.
export proc start(argv: List[Str], pace: Int) -> Result[Int, Error] {
  if argv.is_empty() {
    io.write_stdout(usage_text())
    return 0
  }
  let first = argv[0]
  if first in ["--help", "-h", "help"] {
    io.write_stdout(usage_text())
    return 0
  }
  if first not in COMMAND_NAMES {
    eprint ("oedo: unknown command \"" + first + "\". Try 'dl oedo -h'.")
    return 2
  }
  let rest = argv[1..]
  if "--help" in rest or "-h" in rest {
    io.write_stdout(usage_text())
    return 0
  }
  let run_ = control.start(pace)?
  match run_command(first, rest, run_) {
    Ok(code) => code
    Err(e) => {
      match e {
        Usage.Invalid {message} => {
          eprint $message
          return 2
        }
        else => {
          if control.interrupted(run_)? {
            eprint "Interrupted. Progress is kept; re-run with --resume."
            control.die(run_)
            return 130
          }
          eprint ("oedo research failed: " + e.message)
          1
        }
      }
    }
  }
}
