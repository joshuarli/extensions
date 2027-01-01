##! Command line, locking and crawl orchestration of the Letterboxd archiver.

use client
use control
use crawl
use model
use operations
use profile
use store

error Usage = Invalid

## Runtime limits; tests may supply smaller ones.
export type Limits = {
  write_batch: Int,
  rotation: Int,
  timing: client.Timing,
  launch_timeout_ms: Int,
}

## Default runtime limits.
export const DEFAULT_LIMITS = Limits(
  write_batch: 500,
  rotation: 15000,
  timing: client.DEFAULT_TIMING,
  launch_timeout_ms: 30000,
)

## Parsed command options.
export type Options = {
  year: Int,
  month: Int,
  all_years: Bool,
  slugs_file: Str?,
  slugs: List[Str]?,
  out_root: Str,
  pause_ms: Int,
  concurrency: Int,
  rate: Int,
  cdp_url: Str?,
}

## Parsed watched command options.
export type WatchedOptions = {
  username: Str,
  out: Str,
  pause_ms: Int,
  rate: Int,
  cdp_url: Str?,
}

type Parsed = {kind: Str, options: Options?, watched: WatchedOptions?}
type RunOutcome = {rotated: Bool}

const VERSION = "letterboxd-archive 0.1.0"
const FLAGS = ["all"]
const VALUES = ["year", "month", "out", "pause-ms", "rate", "concurrency", "cdp-url", "slugs-file"]
const WATCHED_VALUES = ["out", "pause-ms", "rate", "cdp-url"]
const SLUG = rx"(?i)^[a-z0-9]+(?:[-_][a-z0-9]+)*$"
const BUILD_REVISION = rx"(?i)^[0-9a-f]{7,40}$"
const USAGE_BODY = """
dl letterboxd — save public Letterboxd film metadata

Usage:
  dl letterboxd films [options]
  dl letterboxd <film-url-or-slug> [options]
  dl letterboxd watched USERNAME [options]

save metadata for films released in a month:
  pnpm dl letterboxd films --year 2025 --month 1

write a member's watched films and star ratings as CSV:
  pnpm dl letterboxd watched USERNAME --out watched.csv

Options:
  --year N           release year (default 2025)
  --month N          release month, 1 to 12 (default 1)
  --all              every release year, instead of one month
  --out DIR          archive root (default: $DL_ROOT/letterboxd, or
                     ~/.local/share/dl/letterboxd without DL_ROOT)
  --pause-ms N       wait between fetch chunks (default 250)
  --rate N           max requests per second (default unlimited)
  --concurrency N    films fetched at once (default 4)
  --cdp-url URL      attach to this CDP endpoint (or LETTERBOXD_CDP_URL) instead of the dedicated browser
  --slugs-file FILE  fetch exactly these film slugs (one per line) instead of crawling by year
  --help, -h         show this help
  --version, -v      print the version and source revision (or unbuilt)

watched options:
  --out FILE         CSV file to write (default: <username>-watched.csv in the
                     current directory)
  --pause-ms N       wait between fetch chunks (default 250)
  --rate N           max requests per second (default unlimited)
  --cdp-url URL      attach to this CDP endpoint (or LETTERBOXD_CDP_URL) instead of the dedicated browser
  --help, -h         show this help

The archive stores film identifiers, titles, release tables, descriptions,
genres, themes, studios, countries, languages, cast and crew, artwork URLs,
aggregate ratings, public statistics, and the twelve popular review cards
embedded on each film page. Long truncated review bodies are expanded through
Letterboxd's public full-text endpoint. It does not download images, comments,
recent reviews, lists, watch availability, or member activity. Public pages
need no login. Without --cdp-url the CLI starts Helium, Chromium, or Google
Chrome with a dedicated profile in ~/.local/state/dl/browser-profiles/letterboxd
(or $XDG_STATE_HOME/dl/...) and reuses that browser on later runs; your
everyday browser profile is not touched. If Letterboxd shows a Cloudflare
check, the page opens in that browser and the run waits up to five minutes for
you to complete it. If Letterboxd requires sign-in, the run stops with that
reason. With --slugs-file FILE, the
CLI fetches exactly the films listed there (one slug per line, blank lines and
# comments ignored) and skips slugs already in the archive, instead of crawling
a release year; use it to fill films the release index never lists.

SIGINT, SIGTERM, SIGHUP, and SIGQUIT stop after the current film. Pending
metadata is flushed and re-running resumes. A second stop signal forces exit by
the original signal. The command ends by the signal, which a shell reports as 130
for Ctrl-C. It exits with 0 when done, 1 on a failure and 2 for a wrong option.
"""

pure usage_text() -> Str { USAGE_BODY + "\n" }

pure usage(message: Str) -> Error { Usage.Invalid(f"{message}\n\n{usage_text()}") }

pure pad2(value: Int) -> Str {
  let text = f"{value}"
  if text.byte_len() >= 2 { text } else { "0" + text }
}

pure pad4(value: Int) -> Str {
  let text = f"{value}"
  if text.byte_len() >= 4 { return text }
  let zeros = "0".repeat(4 - text.byte_len()) ?? ""
  zeros + text
}

proc get_value(values: Map[Str], key: Str) -> Str? {
  match values.get(key) {
    Ok(found) => found
    Err(_) => null
  }
}

## Parse a slug list file's text, ignoring blanks and comments and deduplicating case-insensitively.
export proc parse_slug_list(text: Str) -> Result[List[Str], Error] {
  var slugs: List[Str] = []
  var seen: Set[Str] = set.empty()
  for raw in text.split("\n") {
    let slug = raw.trim()
    if slug == "" or slug.starts_with("#") { continue }
    if slug.count_chars() > 200 or !SLUG.matches(slug) {
      return Err(usage(f"Invalid film slug \"{slug}\" in slug list."))
    }
    let key = slug.lower()
    if key in seen { continue }
    seen = seen.add(key)
    slugs += [slug]
  }
  slugs
}

proc parse_number(value: Str?, name: Str, fallback: Int) -> Result[Int, Error] {
  guard value != null else { return fallback }
  let trimmed = (value ?? "").trim()
  if trimmed == "" { return 0 }
  let found = rx"^([+-]?)([0-9]+)(?:\.[0]+)?$".captures(trimmed)
  if found.len() < 3 { return Err(usage(f"--{name} must be an integer.")) }
  let digits = found[2]
  match digits.parse_int() {
    Ok(number) => if found[1] == "-" { -number } else { number }
    Err(_) => Err(usage(f"--{name} must be an integer."))
  }
}

proc parse_watched(rest: List[Str]) -> Result[Parsed, Error] {
  let is_help = proc_name_help
  let is_version = proc_name_version
  for argument in rest {
    if is_help(argument) { return Parsed(kind: "help", options: null, watched: null) }
  }
  for argument in rest {
    if is_version(argument) { return Parsed(kind: "version", options: null, watched: null) }
  }
  var values: Map[Str] = {}
  var positionals: List[Str] = []
  var index = 0
  var options_ended = false
  while index < rest.len() {
    let arg = rest[index]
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
      if name in WATCHED_VALUES {
        if values.get(name) is Ok(_) { return Err(usage(f"Repeated option: --{name}")) }
        var value = ""
        var has_value = pieces.len() > 1
        if has_value {
          value = pieces[1]
        } else if index < rest.len() {
          value = rest[index]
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
  if positionals.is_empty() { return Err(usage("Missing member username for watched.")) }
  if positionals.len() > 1 { return Err(usage(f"Unexpected argument: {positionals[1]}")) }
  let username = positionals[0]
  if !operations.is_member_username(username) { return Err(usage(f"Invalid member username: {username}")) }
  let pause_ms = parse_number(get_value(values, "pause-ms"), "pause-ms", 250)?
  let rate = parse_number(get_value(values, "rate"), "rate", 0)?
  if pause_ms < 0 or pause_ms > 60000 { return Err(usage("--pause-ms must be between 0 and 60000.")) }
  if rate < 0 or rate > 100 { return Err(usage("--rate must be between 0 (unlimited) and 100.")) }
  let out = get_value(values, "out") ?? f"{username.lower()}-watched.csv"
  Parsed(kind: "watched", options: null, watched: WatchedOptions(
    username: username.lower(),
    out:,
    pause_ms:,
    rate:,
    cdp_url: get_value(values, "cdp-url"),
  ))
}

## Parse one command line.
export proc parse_argv(argv: List[Str]) -> Result[Parsed, Error] {
  let is_help = proc_name_help
  let is_version = proc_name_version
  if argv.is_empty() { return Parsed(kind: "help", options: null, watched: null) }
  let command = argv[0]
  let rest = argv[1..]
  if command == "help" or is_help(command) { return Parsed(kind: "help", options: null, watched: null) }
  if is_version(command) { return Parsed(kind: "version", options: null, watched: null) }
  if command == "watched" { return parse_watched(rest) }
  if command == "films" { return parse_films(rest, null) }
    let slug = single_film_slug(command)?
    if slug == null { return Err(usage(f"Unknown command \"{command}\".")) }
    parse_films(rest, slug)
}

## A film slug from a letterboxd.com/film/<slug> URL or a hyphenated slug.
export proc single_film_slug(text: Str) -> Result[Str?, Error] {
  if operations.is_film_slug(text) and "-" in text { return text }
  let found = operations.film_key(text)
  if found is Err(_) { return null }
  let slug = found?
  if operations.is_film_slug(slug) { slug } else { null }
}

proc parse_films(rest: List[Str], single_slug: Str?) -> Result[Parsed, Error] {
  let is_help = proc_name_help
  let is_version = proc_name_version
  for argument in rest {
    if is_help(argument) { return Parsed(kind: "help", options: null, watched: null) }
  }
  for argument in rest {
    if is_version(argument) { return Parsed(kind: "version", options: null, watched: null) }
  }
  var flags: Set[Str] = set.empty()
  var values: Map[Str] = {}
  var positionals: List[Str] = []
  var index = 0
  var options_ended = false
  while index < rest.len() {
    let arg = rest[index]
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
      if name in FLAGS {
        if pieces.len() > 1 { return Err(usage(f"Option --{name} does not take a value")) }
        if name in flags { return Err(usage(f"Repeated option: --{name}")) }
        flags = flags.add(name)
        continue
      }
      if name in VALUES {
        if values.get(name) is Ok(_) { return Err(usage(f"Repeated option: --{name}")) }
        var value = ""
        var has_value = pieces.len() > 1
        if has_value {
          value = pieces[1]
        } else if index < rest.len() {
          value = rest[index]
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
    if positionals.len() >= 1 { return Err(usage(f"Unexpected argument: {arg}")) }
    positionals += [arg]
  }
  if positionals.len() > 0 { return Err(usage(f"Unexpected argument: {positionals[0]}")) }
  let all_years = "all" in flags
  let has_year = values.get("year") is Ok(_)
  let has_month = values.get("month") is Ok(_)
  let slugs_file = get_value(values, "slugs-file")
  if all_years and (has_year or has_month) {
    return Err(usage("--all cannot be combined with --year or --month."))
  }
  if slugs_file != null and (all_years or has_year or has_month) {
    return Err(usage("--slugs-file cannot be combined with --all, --year or --month."))
  }
  if single_slug != null and (all_years or has_year or has_month or slugs_file != null) {
    return Err(usage("A single film cannot be combined with --all, --year, --month or --slugs-file."))
  }
  let year = parse_number(get_value(values, "year"), "year", 2025)?
  let month = parse_number(get_value(values, "month"), "month", 1)?
  let pause_ms = parse_number(get_value(values, "pause-ms"), "pause-ms", 250)?
  let concurrency = parse_number(get_value(values, "concurrency"), "concurrency", 4)?
  let rate = parse_number(get_value(values, "rate"), "rate", 0)?
  if year < 1870 or year > 3000 { return Err(usage("--year must be between 1870 and 3000.")) }
  if month < 1 or month > 12 { return Err(usage("--month must be between 1 and 12.")) }
  if pause_ms < 0 or pause_ms > 60000 { return Err(usage("--pause-ms must be between 0 and 60000.")) }
  if concurrency < 1 or concurrency > 16 { return Err(usage("--concurrency must be between 1 and 16.")) }
  if rate < 0 or rate > 100 { return Err(usage("--rate must be between 0 (unlimited) and 100.")) }
  let dl_root = e"DL_ROOT" ?? ""
  let home = e"HOME" ?? ""
  let default_out = if dl_root != "" { f"{dl_root}/letterboxd" } else { f"{home}/.local/share/dl/letterboxd" }
  let out_root = get_value(values, "out") ?? default_out
  Parsed(kind: "run", options: Options(
    year:,
    month:,
    all_years:,
    slugs_file:,
    slugs: if single_slug == null { null } else { [single_slug?] },
    out_root:,
    pause_ms:,
    concurrency:,
    rate:,
    cdp_url: get_value(values, "cdp-url"),
  ), watched: null)
}

pure proc_name_help(argument: Str) -> Bool { argument == "--help" or argument == "-h" }
pure proc_name_version(argument: Str) -> Bool { argument == "--version" or argument == "-v" }

proc lock_archive(path: Path) -> Result[SqliteDb, Error] {
  if !path.exists()? {
    match path.write_new("") {
      Ok(_) => { let _ = path.chmod(0o600)? }
      Err(error) => {
        if !path.exists()? { return Err(error) }
        let meta = path.metadata()?
        if meta.kind != "file" { fail f"Cannot lock archive at {path.display()}" }
      }
    }
  } else {
    let meta = path.metadata()?
    if meta.kind != "file" { fail f"Cannot lock archive at {path.display()}" }
  }
  let db = match sqlite.open(path, busy_timeout: 0ms) {
    Ok(opened) => opened
    Err(_) => { fail f"Cannot lock archive at {path.display()}" }
  }
  match db.begin(.Immediate) {
    Ok(_) => Ok(db)
    Err(_) => {
      let _ = db.close()
      fail f"Cannot lock archive at {path.display()}"
    }
  }
}

proc current_year() -> Result[Int, Error] {
  let fields = time.to_calendar_ms(time.now(), utc: false)?
  Ok(fields.year)
}

proc crawl_all(session: client.Client, archive: store.Store, state: SqliteDb, run_: control.Run, limits: Limits) -> Result[Unit, Error] {
  let year_fields = time.to_calendar_ms(time.now(), utc: false)?
  var year = year_fields.year
  while year >= 1870 {
    if control.interrupted(run_)? { break }
    let done = store.completed_years(archive)?
    if year in done {
      year -= 1
      continue
    }
    control.status_line(f"Crawling release year {year}")?
    var resume: model.ScanPosition? = null
    if let position = store.scan_position(archive, year)? {
      resume = model.ScanPosition(lastPage: position.lastPage, lastHref: position.lastHref)
    }
    crawl.scan_year(session, archive, state, year, null, null, resume, true, limits.write_batch, limits.rotation)?
    if !control.interrupted(run_)? and !crawl.rotated(state)? {
      store.record_scan(archive, year, 0, store.film_count(archive)?)?
      store.clear_scan_position(archive, year)?
    }
    if crawl.rotated(state)? { break }
    year -= 1
  }
  Ok(())
}

proc run_archive(
  archive: store.Store,
  archive_path: Path,
  options: Options,
  run_: control.Run,
  limits: Limits,
  pace: Int,
) -> Result[RunOutcome, Error] {
  let cdp_url = resolve_cdp_url(run_, options.cdp_url, pace, limits)?
  let timing = {...limits.timing, page_delay_ms: options.pause_ms, film_concurrency: options.concurrency, rate: options.rate}
  let session = client.connect(run_, cdp_url, timing, pace)?
  let state = crawl.new_state()?
  var primary: Error? = null
  let crawl_outcome: Result[Unit, Error] = try {
    if options.all_years {
      crawl_all(session, archive, state, run_, limits)?
    } else if options.slugs != null {
      let slugs = options.slugs?
      control.status_line(f"Fetching film {slugs[0]}")?
      crawl.crawl_slugs(session, archive, state, slugs, limits.write_batch, limits.rotation)?
    } else if options.slugs_file != null {
      let slug_file = fp"{options.slugs_file ?? ""}"
      let text = slug_file.read_text()?
      let slugs = parse_slug_list(text)?
      control.status_line(f"Fetching {slugs.len()} film slug(s) from {options.slugs_file ?? ""}")?
      crawl.crawl_slugs(session, archive, state, slugs, limits.write_batch, limits.rotation)?
    } else {
      let month_start = f"{pad4(options.year)}-{pad2(options.month)}-01"
      let next_year = if options.month == 12 { options.year + 1 } else { options.year }
      let next_month = if options.month == 12 { 1 } else { options.month + 1 }
      let after_month = f"{pad4(next_year)}-{pad2(next_month)}-01"
      crawl.scan_year(session, archive, state, options.year, month_start, after_month, null, false, limits.write_batch, limits.rotation)?
    }
    ()
  }
  match crawl_outcome {
    Ok(_) => ()
    Err(error) => { primary = error }
  }
  match crawl.flush_pending(archive, state) {
    Ok(_) => ()
    Err(error) => {
      if primary != null {
        eprint f"Could not flush the Letterboxd archive after failure: {error.message}"
      } else {
        primary = error
      }
    }
  }
  match client.close(session) {
    Ok(_) => ()
    Err(error) => {
      if primary != null {
        eprint f"Could not close the Letterboxd browser page after failure: {error.message}"
      } else {
        primary = error
      }
    }
  }
  if let problem = primary { return Err(problem) }
  let rotated = crawl.rotated(state)?
  if !control.interrupted(run_)? and !rotated and !options.all_years and options.slugs_file == null and options.slugs == null {
    store.record_scan(archive, options.year, options.month, store.film_count(archive)?)?
  }
  let added = crawl.added_count(state)?
  let count = store.film_count(archive)?
  io.write_stdout(f"Saved {added} film metadata record(s); archive has {count} at {archive_path.display()}\n")
  Ok(RunOutcome(rotated:))
}

proc resolve_cdp_url(run_: control.Run, named: Str?, pace: Int, limits: Limits) -> Result[Str, Error] {
  var cdp_url = named ?? ""
  if cdp_url == "" { cdp_url = e"LETTERBOXD_CDP_URL" ?? "" }
  if cdp_url == "" {
    let profile_path = profile.profile_dir("letterboxd")?
    cdp_url = profile.ensure(run_, profile_path, pace, profile.CHROMIUM_EXECUTABLES, limits.launch_timeout_ms, 100)?
  }
  Ok(cdp_url)
}

proc run_watched(options: WatchedOptions, run_: control.Run, limits: Limits, pace: Int) -> Result[RunOutcome, Error] {
  let cdp_url = resolve_cdp_url(run_, options.cdp_url, pace, limits)?
  let timing = {...limits.timing, page_delay_ms: options.pause_ms, rate: options.rate}
  let session = client.connect(run_, cdp_url, timing, pace)?
  var outcome: Result[Unit, Error] = try {
    var entries: List[model.WatchedEntry] = []
    var page = 1
    var has_next = true
    while has_next {
      control.check(run_)?
      let url = if page == 1 { operations.watched_url(options.username)? } else { operations.watched_page_url(options.username, page)? }
      control.status_line(f"Reading {url}")?
      let results = client.read_watched_pages(session, [url])?
      if results.len() != 1 {
        fail f"Letterboxd page.js returned {results.len()} watched results for 1 request."
      }
      let result = results[0]
      if result.kind != "ok" {
        fail result.error ?? f"Letterboxd failed to read {url}"
      }
      let found = if let watched_page = result.page {
        watched_page
      } else {
        fail f"Letterboxd returned no watched record for {url}"
      }
      if found.entries.is_empty() and page == 1 {
        fail f"Letterboxd returned no watched films for {options.username}."
      }
      for entry in found.entries { entries += [entry] }
      has_next = found.hasNext
      page += 1
    }
    let out_path = path.absolute(fp"{options.out}")?
    out_path.parent().mkdir(parents: true)?
    out_path.write_new(operations.watched_csv(entries))?
    io.write_stdout(f"Wrote {entries.len()} watched film(s) to {out_path.display()}\n")
    Ok(())
  }
  match outcome {
    Ok(_) => ()
    Err(error) => {
      let _ = client.close(session)
      return Err(error)
    }
  }
  match client.close(session) {
    Ok(_) => ()
    Err(error) => { return Err(error) }
  }
  Ok(RunOutcome(rotated: false))
}

proc run_command(options: Options, run_: control.Run, limits: Limits, pace: Int) -> Result[RunOutcome, Error] {
  let root = path.absolute(fp"{options.out_root}")?
  root.mkdir()?
  let archive_path = store.archive_database_path(root)
  let lock_db = lock_archive(fp"{archive_path.display()}.lock")?
  let open_result: Result[store.Store, Error] = try { store.open(archive_path)? }
  let archive = match open_result {
    Ok(opened) => opened
    Err(error) => {
      let _ = lock_db.close()
      return Err(error)
    }
  }
  let ran = run_archive(archive, archive_path, options, run_, limits, pace)
  let closed = store.close(archive)
  let _ = lock_db.close()
  match ran {
    Ok(value) => {
      closed?
      Ok(value)
    }
    Err(error) => {
      let _ = closed
      Err(error)
    }
  }
}

## Run the command and return its exit status. pace scales every wait in percent.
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
    let revision = e"LETTERBOXD_BUILD_REVISION" ?? "unbuilt"
    if revision != "unbuilt" and !BUILD_REVISION.matches(revision) {
      eprint "LETTERBOXD_BUILD_REVISION must be a Git revision."
      return 1
    }
    print f"{VERSION} (git {revision})"
    return 0
  }
  let run_ = control.start(pace)?
  let outcome = if command.kind == "watched" {
    run_watched(command.watched ?? WatchedOptions(username: "", out: "", pause_ms: 250, rate: 0, cdp_url: null), run_, limits, pace)
  } else {
    run_command(command.options ?? Options(
      year: 2025, month: 1, all_years: false, slugs_file: null, slugs: null, out_root: "", pause_ms: 250,
      concurrency: 4, rate: 0, cdp_url: null,
    ), run_, limits, pace)
  }
  match outcome {
    Err(error) => {
      if control.interrupted(run_)? {
        eprint "Interrupted. Saved data is kept; re-running resumes."
        control.die(run_)?
        return 130
      }
      eprint $error.message
      if error is Usage.Invalid { 2 } else { 1 }
    }
    Ok(result) => {
      if result.rotated {
        eprint "Rotation budget reached; restarting cleanly to bound memory use."
        return 42
      }
      if control.interrupted(run_)? {
        eprint "Interrupted. Saved data is kept; re-running resumes."
        control.die(run_)?
        return 130
      }
      0
    }
  }
}
