##! Command line of the X profile archiver.

use browser
use collect
use control
use history
use html
use media
use model
use output
use page
use render
use shadowdriver
use store
use threads

error Usage = Invalid
enum Action { Download, Collect, Export, Post }
type Options = {targets: List[Str], action: Action, out: Path, render: Bool, single_file: Bool, context: Bool, offline: Bool, limit: Int, history: history.Span?, backend: Str, session: Str?, cdp_url: Str?}
type Summary = {folder: Str, json_file: Str, posts: Int, media: media.Tally, missing: Int, context: Int, reason: Str, pages: List[Str], failures: List[Str]}

const VERSION = "x-archive-cli 0.1.0"
const FLAGS = ["export-only", "collect-only", "no-render", "no-context", "offline", "single-file"]
const VALUES = ["out", "backend", "session", "cdp-url", "max-media-size", "history"]
const RESERVED = ["i", "home", "explore", "search", "notifications", "messages", "bookmarks", "compose", "settings", "privacy", "tos", "login", "signup", "premium", "jobs", "communities", "lists", "verified-orgs", "about", "download"]
const TABS = ["with_replies", "reposts", "media", "articles", "likes", "highlights", "followers", "following", "affiliates"]
const UNITS: Map[Int] = {b: 1, k: 1024, kb: 1024, m: 1048576, mb: 1048576, g: 1073741824, gb: 1073741824}
const PRIVACY = "This report holds no authorization headers, cookies or CSRF tokens."
const USAGE = """Archive X profiles: posts, replies, reposts, threads and media, as JSON and offline HTML.

Usage: x-profile [OPTIONS] HANDLE... | STATUS...

HANDLE is @handle, a bare handle or an x.com profile address. Several are
archived one after another; a failure stops the run. Running the same command
again resumes from the saved pages, or fetches only what is new.
A STATUS address (x.com/handle/status/ID) downloads just that post and its
media into the author's archive, which is created if needed.
Ctrl-C stops after the current page and exports what was saved. Press it again
to exit at once.

  x-profile someone                      Archive a profile
  x-profile someone --single-file        Also write one HTML file with its pictures
  x-profile someone --export-only        Rebuild every file from the saved data
  x-profile someone --history 2021-11    Also search one month for missed posts
  x-profile https://x.com/someone/status/123  Download one post and its media

Options:
  --export-only          skip X; rebuild JSON and HTML from saved data
  --collect-only         collect only; do not export
  --single-file          also write HANDLE.html, the whole profile in one file.
                         Offline it holds only the pictures already on disk
  --no-context           skip posts that archived replies answer
  --history MONTHS       also search X for posts its feeds left out, newest month
                         first: all, YYYY-MM or YYYY-MM..YYYY-MM. Finished months
                         are not searched again. Each search waits a minute
  --no-render            skip archive.html
  --offline              render from saved files only; --export-only implies it
  --max-media-size SIZE  largest file to save, in bytes or with a K, M or G suffix
                         (default 16MB; 0 for no limit)
  --out DIR              downloads root (default $X_ARCHIVE_DOWNLOADS, then
                         $DL_ROOT/x, then ~/.local/share/dl/x). A profile goes to
                         DIR/handle and is updated in place
  --cdp-url URL          browser to attach to (default $X_ARCHIVE_CDP_URL, then
                         http://127.0.0.1:9222)
  --backend NAME         helium (default) or bctl, which starts the session
  --session NAME         bctl session (default $X_ARCHIVE_SESSION, then xarchive)
  --help, -h             show this help
  --version, -v          print the version

The browser must be signed in to X. The archiver works in a hidden tab of its
own through shadowdriver-tab, found on PATH or at $X_ARCHIVE_SHADOWDRIVER.

Exit status: 0 done, 1 failed or finished with failures, 2 wrong usage.
"""

pure usage(message: Str) -> Error { Usage.Invalid(f"{message}\n\n{USAGE}") }

## The post id in a status address, or null.
export pure post_id(target: Str) -> Str? {
  let bare = rx"^@".replace(target, with: "")
  let path = if bare.starts_with("http") { rx"^https://(x|twitter)\.com(?:[/?#]|$)".replace(bare, with: "/") } else { return null }
  if !path.starts_with("/") { return null }
  let parts = path.split("?")[0].split("#")[0].split("/") |> where { . != "" }
  return null if parts.len() != 3 or parts[1].lower() != "status" or !rx"^[0-9]{1,20}$".matches(parts[2])
  parts[2]
}

## The profile name in a handle or profile address, or null.
export pure handle(target: Str) -> Str? {
  let bare = rx"^@".replace(target, with: "")
  let path = if bare.starts_with("http") { rx"^https://x\.com(?:[/?#]|$)".replace(bare, with: "/") } else { "/" + bare }
  return null if !path.starts_with("/")
  let parts = path.split("?")[0].split("#")[0].split("/") |> where { . != "" }
  return null if parts.is_empty() or parts.len() > 2 or !rx"^[A-Za-z0-9_]{1,15}$".matches(parts[0]) or parts[0].lower() in RESERVED
  if parts.len() == 1 or parts[1].lower() in TABS { parts[0] } else { null }
}

## A size with an optional unit, in bytes.
export pure size(text: Str) -> Result[Int, Error] {
  let found = rx"^([0-9]{1,15})(b|k|kb|m|mb|g|gb)?$".captures(text.lower())
  if found.is_empty() { return Err(usage(f"--max-media-size must be a non-negative integer with an optional B/KB/MB/GB suffix, got \"{text}\".")) }
  let unit = rx"^[0-9]+".replace(text.lower(), with: "")
  let number = rx"[a-z]+$".replace(text.lower(), with: "") as Int
  let factor = if unit == "" { 1 } else { UNITS[unit] }
  if number > 9007199254740991 / factor { return Err(usage(f"--max-media-size is too large, got \"{text}\".")) }
  number * factor
}

pure size_text(value: Int) -> Str {
  if value == 0 { "unlimited" } else if value % 1048576 == 0 { f"{value / 1048576} MB" } else if value % 1024 == 0 { f"{value / 1024} KB" } else { f"{value} B" }
}

proc downloads() -> Result[Path, Error] {
  let own = e"X_ARCHIVE_DOWNLOADS" ?? ""
  return fp"{own}" if own != ""
  let root = e"DL_ROOT" ?? ""
  (if root == "" { fp"{e"HOME"?}" / ".local/share/dl" } else { fp"{root}" }) / "x"
}

# The first dangling symlink on the way to out, or null. A dangling link
# (an unmounted volume, say) makes every mkdir beneath it fail with
# "File exists (os error 17)", so name it before any browser work.
proc dangling_link(out: Path) -> Result[Path?, Error] {
  var p = out
  while true {
    match p.is_symlink() {
      Ok(true) => if !p.exists()? { return Ok(p) }
      else => {}
    }
    let parent = p.parent()
    return Ok(null) if parent == p
    p = parent
  }
}

proc check_out(out: Path) -> Result[Unit, Error] {
  if let link = dangling_link(out)? {
    let wanted = link.readlink()?
    return Err(usage(f"The downloads root {out} passes through {link}, a symlink to {wanted}, which does not exist. Mount the volume, or pass --out to a directory that does."))
  }
  Ok(())
}

proc parse(argv: List[Str]) -> Result[Options, Error] {
  var flags: Set[Str] = set.empty()
  var values: Map[Str] = {}
  var index = 0
  var literal = false
  let targets: List[Str] = collect {
    while index < argv.len() {
      let arg = argv[index]
      index += 1
      if arg == "--" and !literal {
        literal = true
        continue
      }
      if literal or !arg.starts_with("-") {
        yield arg
        continue
      }
      let words = rx"^--?".replace(arg, with: "").split("=", maxsplit: 1)
      let name = words[0]
      if name in FLAGS {
        return Err(usage(f"Option --{name} does not take a value")) if words.len() > 1
        return Err(usage(f"Repeated option: --{name}")) if name in flags
        flags = flags.add(name)
      } else if name in VALUES {
        return Err(usage(f"Repeated option: --{name}")) if name in values
        var value = ""
        if words.len() > 1 { value = words[1] } else if index < argv.len() and !argv[index].starts_with("-") {
          value = argv[index]
          index += 1
        }
        return Err(usage(f"Missing value for --{name}")) if value == ""
        values[name] = value
      } else { return Err(usage(f"Unknown option: {arg}")) }
    }
  }
  return Err(usage("Name at least one profile or post: @handle, a profile address, or a status address.")) if targets.is_empty()
  return Err(usage("--export-only and --collect-only are mutually exclusive.")) if "export-only" in flags and "collect-only" in flags
  return Err(usage("--single-file needs an export, so it cannot be used with --collect-only.")) if "single-file" in flags and "collect-only" in flags
  let is_post = [target for target in targets if post_id(target) != null]
  let is_handle = [target for target in targets if post_id(target) == null and handle(target) != null]
  if is_post.len() != targets.len() and is_handle.len() != targets.len() {
    for target in targets {
      return Err(usage(f"Could not read a profile handle or post from \"{target}\". Pass @handle, a bare handle, a profile address, or a status address.")) if handle(target) == null and post_id(target) == null
    }
  }
  return Err(usage("--export-only and --collect-only cannot be used with a post address.")) if is_post.len() == targets.len() and ("export-only" in flags or "collect-only" in flags)
  return Err(usage("--history cannot be used with a post address.")) if is_post.len() == targets.len() and "history" in values
  let months = values.get("history") ?? ""
  let span = if months == "" { null } else { history.span(months) }
  return Err(usage(f"--history takes all, YYYY-MM or YYYY-MM..YYYY-MM, got \"{months}\".")) if months != "" and span == null
  return Err(usage("--history needs X, so it cannot be used with --export-only.")) if span != null and "export-only" in flags
  let named = values.get("backend") ?? e"X_ARCHIVE_BACKEND" ?? "helium"
  return Err(usage(f"Unknown backend \"{named}\" (expected \"helium\" or \"bctl\").")) if named not in ["helium", "bctl"]
  let out = if "out" in values { fp"{values["out"]}" } else { downloads()? }
  check_out(out)?
  Options(
    targets: targets,
    action: if is_post.len() == targets.len() { Post } else if "export-only" in flags { Export } else if "collect-only" in flags { Collect } else { Download },
    out: out,
    render: "no-render" not in flags,
    single_file: "single-file" in flags,
    context: "no-context" not in flags,
    offline: "offline" in flags or "export-only" in flags,
    limit: if "max-media-size" in values { size(values["max-media-size"])? } else { 16777216 },
    history: span,
    backend: named,
    session: values.get("session") ?? null,
    cdp_url: values.get("cdp-url") ?? null,
  )
}

pure stopped(problem: Error?) -> Bool {
  guard problem != null else { return false }
  match problem {
    control.RunError.Stopped {..} => true
    else => false
  }
}

proc gather(tab: browser.Tab, archive: store.Store, name: Str, facts: Map[Any], options: Options) {
  let run_ = tab.run_
  let scan = collect.profile(tab, archive, name, facts)
  if let Err(e) = scan {
    return Err(e) if !stopped(e)
    control.say(run_, "stopping", "Stopped; exporting what was saved.")
    return Ok(())
  }
  if let months = options.history {
    let created = time_of(model.text(facts, ["created_at"]))
    if let Err(e) = history.search(tab, archive, name, months, created) {
      return Err(e) if !stopped(e)
      control.say(run_, "stopping", "Search stopped; running the same command again resumes it.")
      return Ok(())
    }
  }
  if !options.context {
    control.say(run_, "threads", "Skipping thread context fetch (--no-context).")
    return Ok(())
  }
  match threads.fill(tab, archive) {
    Ok(found) => control.say(run_, "threads", f"Context: {found.stored} posts stored ({found.fetched} pages fetched, {found.failed} failed, {found.gone} unavailable).")
    Err(e) => control.say(run_, "threads", if stopped(e) { "Context backfill stopped; re-running resumes." } else { f"Context backfill failed: {e.message} Re-running resumes it; the archive exports with what it has." })
  }
  Ok(())
}

pure time_of(created: Str?) -> Int { html.epoch(created) ?? 1142899200000 }

proc connect(run_: control.Run, options: Options, url: Str, name: Str) -> Result[store.Store, Error] {
  control.say(run_, "session", f"Opening https://x.com/{name} in a hidden tab…")
  let tab = browser.open(run_, shadowdriver.executable("X_ARCHIVE")?, url, name)?
  var seen = browser.captured(tab, "UserByScreenName", 30000)?
  if seen == null {
    browser.visit(tab, name)
    seen = browser.captured(tab, "UserByScreenName", 30000)?
  }
  var facts: Map[Any]? = null
  if let observed = seen {
    let body = observed.reply?.body
    if let reason = model.closed(body) { fail f"@{name} {reason}." }
    facts = model.profile(body)
  }
  if facts == null { facts = browser.profile_facts(tab, name)? }
  guard let resolved = facts else { fail f"X could not resolve @{name} to a user id. Check the handle and that the account still exists." }
  let archive = store.open(options.out / name.lower(), model.text(resolved, ["user_id"]))?
  gather(tab, archive, name, resolved, options)
  browser.close(tab)
  archive
}

proc metadata(archive: store.Store, state: store.State, totals: Map[Int], name: Str) -> Result[Map[Any], Error] {
  let blank: Map[Any] = {user_id: archive.user, screen_name: null, name: null, profile_image_url: null, followers_count: 0, verified: false, description: null}
  let gaps = store.gaps(archive)?
  let windows = store.windows(archive)?
  var collection: Map[Any] = {posts: json.get(state, ["posts"], "not_checked"), reason: json.get(state, ["reason"], "not_scanned"), operation: json.get(state, ["operation"], "UserOriginalsTimeline"), feeds: json.get(state, ["ends"], {})}
  if windows != null { collection["search"] = windows }
  {
    tool: "x-profile-posts",
    schema_version: 2,
    kind: "cumulative",
    exported_at: control.now()?,
    user_id: store.viewer(archive)?,
    requested_profile: name,
    profile: json.get(state, ["profile"], blank),
    collection,
    stats: {
      total_posts: totals["total"],
      available_posts: totals["available"],
      unavailable_posts: totals["total"] - totals["available"],
      media_items: totals["media"],
      media_missing: totals["missing"],
      context_posts: totals["context"],
      context_failed: gaps.get("failed") ?? 0,
      context_unreachable: (gaps.get("unavailable") ?? 0) + (gaps.get("ok") ?? 0),
      context_unchecked: gaps.get("new") ?? 0,
    },
  }
}

proc write_debug(run_: control.Run, archive: store.Store, meta: Map[Any], name: Str, tally: media.Tally, failures: List[Str]) {
  let jobs = output.jobs(archive)?
  let report: Map[Any] = {
    tool: "x-profile-posts-debug",
    exported_at: control.now()?,
    extension_version: VERSION,
    account_id: json.get(meta, ["user_id"], null),
    requested_profile: name,
    export_folder: name.lower(),
    profile: meta["profile"],
    collection: meta["collection"],
    stats: meta["stats"],
    archive_meta: meta,
    media: {
      total: tally.total,
      downloaded: jobs |> where { .status == "downloaded" } |> count,
      stopped: tally.stopped,
      failed: [{filename: job.filename, error: job.error} for job in jobs if job.status == "failed"],
      skipped: [{filename: job.filename, bytes: job.bytes} for job in jobs if job.status == "skipped"],
    },
    failures,
    status_log: control.notes(run_)?,
    privacy_note: PRIVACY,
  }
  (archive.dir / "debug.json").write_atomic(json.encode(report)? + "\n")
}

proc publish(run_: control.Run, archive: store.Store, name: Str, options: Options) -> Result[Summary, Error] {
  let state = store.state(archive)?
  control.say(run_, "export", "Reading saved posts…")
  let totals = output.prepare(archive)?
  fail f"The local archive for @{name} under {archive.dir} is empty. Archive it without --export-only first." if totals["total"] == 0 and options.action is Export
  let limit = if options.limit > 0 { f"Skipping files over {size_text(options.limit)}." } else { "No size limit." }
  control.say(run_, "media", f"Media: {totals["media"]} items ({totals["missing"]} missing or unavailable). {limit}")
  let tally = media.save_all(run_, archive, options.limit, options.action is Export)?
  if tally.stopped { control.note(run_, "Media download stopped; saved media files are kept.") }
  let meta = metadata(archive, state, totals, name)?
  control.say(run_, "export", "Writing posts.json…")
  output.archive_json(archive, meta)
  var pages: List[Str] = []
  var failures: List[Str] = []
  if options.render {
    control.say(run_, "rendering", "Rendering archive.html…")
    match render.write(run_, archive, meta, options.offline) {
      Ok(_) => pages += ["archive.html"]
      Err(e) => failures += [f"Rendering failed: {e.message}"]
    }
  }
  if options.single_file {
    let file = f"{name.lower()}.html"
    control.say(run_, "rendering", f"Writing {file} with its pictures…")
    match page.write(run_, archive, file, meta, options.offline) {
      Ok(found) => {
        pages += [file]
        control.note(run_, f"Wrote {file} with {found.pictures} pictures{if found.missing > 0 { f"; {found.missing} could not be saved" } else { "" }}.")
      }
      Err(e) => failures += [f"Writing {file} failed: {e.message}"]
    }
  }
  write_debug(run_, archive, meta, name, tally, failures)
  Summary(folder: name.lower(), json_file: "posts.json", posts: totals["total"], media: tally, missing: tally.failed + totals["missing"], context: totals["context"], reason: model.text(state, ["reason"]) ?? "not_scanned", pages:, failures:)
}

# Download one post and its media into its author's archive.
proc download_post(run_: control.Run, options: Options, url: Str, id: Str) -> Result[Summary, Error] {
  let tab = browser.open(run_, shadowdriver.executable("X_ARCHIVE")?, url, f"i/web/status/{id}")?
  let post = threads.fetch_post(tab, id, control.now()?)?
  let author = json.get(post.post, ["author"], null).require(Map[Any]) ?? {}
  let author_id = model.text(author, ["user_id"]) ?? ""
  let author_name = model.text(author, ["screen_name"]) ?? ""
  let archive = store.open(options.out / author_name.lower(), author_id)?
  let state: store.State = {...store.state(archive)?, started_at: control.now()?, updated_at: control.now()?, posts: "partial", reason: "single_post", operation: "TweetDetail", profile: author}
  let _ = store.save_state(archive, state)?
  store.save_viewer(archive, tab.viewer)
  let done: store.State = {...state, posts: "complete", reason: "single_post"}
  let _ = store.save_page(archive, [post], [], control.now()?, done)?
  browser.close(tab)
  publish(run_, archive, author_name, options)
}

proc one(run_: control.Run, target: Str, options: Options, url: Str) -> Result[Summary, Error] {
  if options.action is Post {
    guard let id = post_id(target) else { fail f"Could not read a post id from \"{target}\"." }
    return download_post(run_, options, url, id)
  }
  let name = handle(target) ?? ""
  let saved = if options.action is Export { store.open(options.out / name.lower())? } else { connect(run_, options, url, name)? }
  return publish(run_, saved, name, options) unless options.action is Collect
  let none = media.Tally(total: 0, saved: 0, failed: 0, skipped: 0, stopped: false)
  Summary(folder: "-", json_file: "-", posts: store.count(saved, "posts")?, media: none, missing: 0, context: store.count(saved, "context_posts")?, reason: model.text(store.state(saved)?, ["reason"]) ?? "unknown", pages: [], failures: [])
}

pure sentence(target: Str, found: Summary) -> Str {
  [
    f"{target} → {found.folder}/{found.json_file} · {found.posts} posts · media {found.media.saved}/{found.media.total} downloaded",
    if found.missing > 0 { f" ({found.missing} unavailable)" } else { "" },
    if found.media.skipped > 0 { f" ({found.media.skipped} skipped: too large)" } else { "" },
    if found.context > 0 { f" · context {found.context} posts" } else { "" },
    if ! found.failures.is_empty() { f" · {found.failures.len()} failure(s)" } else { "" },
    f" · collection: {found.reason}",
    [f" · {file}" for file in found.pages].join(""),
  ].join("")
}

proc archive_all(run_: control.Run, options: Options) -> Result[List[Str], Error] {
  let url = if options.action is Export { "" } else { shadowdriver.resolve("X_ARCHIVE", "xarchive", options.backend, options.session, options.cdp_url)?.endpoint }
  var failures: List[Str] = []
  for index, target in options.targets {
    break when control.interrupted(run_)
    eprint f"[{index + 1}/{options.targets.len()}] {target}"
    var own = run_
    own.started = time.now()
    let found = one(own, target, options, url)?
    control.finish(own)
    eprint (sentence(target, found))
    failures += found.failures
  }
  failures
}

## Run the command and return its exit status. pace scales every wait in percent.
export proc start(argv: List[Str], pace: Int) -> Result[Int, Error] {
  if argv.is_empty() or "--help" in argv or "-h" in argv {
    io.write_stdout(USAGE)
    return 0
  }
  if argv[0] in ["--version", "-v"] {
    print $VERSION
    return 0
  }
  let parsed = parse(argv)
  if let Err(e) = parsed {
    eprint $e.message
    return if e is Usage.Invalid { 2 } else { 1 }
  }
  let run_ = control.start(pace)?
  let outcome = archive_all(run_, parsed?)
  if control.interrupted(run_) {
    if outcome is Err(_) { eprint "Interrupted. Saved data is kept; re-running resumes." }
    control.die(run_)
  }
  match outcome {
    Err(e) => {
      eprint f"x download failed: {e.message}"
      1
    }
    Ok(failures) => {
      return 0 when failures.is_empty()
      eprint f"x completed with failures:\n{[f"  {line}" for line in failures].join("\n")}"
      1
    }
  }
}
