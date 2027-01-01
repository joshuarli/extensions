##! Command line of the Instagram archiver.

use archive_db
use cli_args
use browser
use build
use compact
use control
use failures
use fsutil
use get
use job
use layout
use model
use scan

proc account_mismatch(options: cli_args.Options, expected: Str, actual: Str) -> Error {
  cli_args.Usage.Invalid(f"Archive --out {options.out_text} expects Instagram account {expected} but received {actual}. Use the matching account or a new --out. No archive data was saved.")
}

proc expected_archive_account(options: cli_args.Options, writing: Bool) -> Result[Str?, Error] {
  let identity = archive_db.inspect_identity(options.out)?
  let account_id = model.as_text(json.get(identity, ["account_id"], null))
  let historical = json.get(identity, ["historical"], false) == true
  let supplied = options.expected_account_id
  if account_id != null and supplied != null and account_id != supplied {
    return Err(account_mismatch(options, account_id ?? "", supplied ?? ""))
  }
  if writing and account_id == null and supplied == null and historical {
    return Err(cli_args.Usage.Invalid(f"Archive --out {options.out_text} predates account ownership. Pass --expected-account-id with its known original account ID, or choose a new --out. No archive data was saved."))
  }
  if supplied != null { return supplied }
  account_id
}

proc assert_account(options: cli_args.Options, expected: Str?, actual: Str) -> Result[Unit, Error] {
  if actual == "" {
    return Err(cli_args.Usage.Invalid(f"Missing Instagram account identity for --out {options.out_text}."))
  }
  if expected != null and expected != actual {
    return Err(account_mismatch(options, expected ?? "", actual))
  }
  Ok(())
}

proc assert_online_runnable(options: cli_args.Options) -> Result[Unit, Error] {
  let path = job.job_path(options.out)
  match fs.stat(path, follow_symlinks: false) {
    Ok(meta) => {
      if meta.kind != "file" {
        return Err(cli_args.Usage.Invalid(f"Instagram parked job must be a regular file: {path}"))
      }
    }
    Err(e) => {
      if !fsutil.not_found(e) { return Err(e) }
    }
  }
  job.assert_runnable(options.out, options.resume)
}

proc connect_for_archive(options: cli_args.Options, run_: control.Run, expected: Str?) -> Result[browser.Client, Error] {
  let connected = browser.connect(run_, expected, options.backend, options.session, options.cdp_url)
  let client = match connected {
    Ok(found) => found
    Err(e) => {
      match e {
        failures.Failure.AccountMismatch {expected: wanted, actual, ..} => {
          return Err(account_mismatch(options, wanted, actual))
        }
        else => { return Err(e) }
      }
    }
  }
  match try { assert_account(options, expected, client.account_id)? } {
    Ok(_) => client
    Err(e) => {
      let _ = browser.close(client.tab)
      Err(e)
    }
  }
}

proc targets_for(options: cli_args.Options, db: SqliteDb) -> Result[List[Map[Any]], Error] {
  if !options.targets.is_empty() {
    var out: List[Map[Any]] = []
    for candidate in options.targets {
      out += [layout.collection_target(candidate, options.collection)?]
    }
    return out
  }
  if options.collection == "saved" { return [layout.collection_target(null, "saved")?] }
  if options.collection == "tagged" {
    let empty: List[Map[Any]] = []
    return empty
  }
  var out: List[Map[Any]] = []
  for key in archive_db.list_collections(db)? {
    let state = archive_db.collection(db, key)?
    if state == null { fail f"Missing collection: {key}" }
    let kind = model.as_text(json.get(state?, ["kind"], null)) ?? "profile"
    out += [layout.stored_target(key, kind)]
  }
  out
}

proc inspect_archive(db: SqliteDb) -> Result[Map[Any], Error] {
  var collections = 0
  var posts = 0
  var names: List[Str] = []
  for key in archive_db.list_collections(db)? {
    collections += 1
    let found = archive_db.post_count(db, key)?
    posts += found
    let state = archive_db.collection(db, key)?
    if state == null { fail f"Missing collection: {key}" }
    let kind = model.as_text(json.get(state?, ["kind"], null)) ?? "profile"
    let label = if kind == "saved" {
      let trimmed = if key.count_chars() >= layout.SAVED_SUFFIX.count_chars() { key[..key.count_chars() - layout.SAVED_SUFFIX.count_chars()] } else { key }
      "Saved from @" + trimmed
    } else if kind == "tagged" {
      let trimmed = if key.count_chars() >= layout.TAGGED_SUFFIX.count_chars() { key[..key.count_chars() - layout.TAGGED_SUFFIX.count_chars()] } else { key }
      "Tagged from @" + trimmed
    } else { "@" + key }
    names += [f"{label}: {found}"]
  }
  let out: Map[Any] = {collections: collections, posts: posts, names: names}
  out
}

proc run_archive(options: cli_args.Options, run_: control.Run, db: SqliteDb, client: browser.Client?) -> Result[Int, Error] {
  if options.command == "build" {
    let summary = build.build_site(db, options.out, options.media_dir, run_)?
    io.write_stdout(f"Built {summary.collections} collections and {summary.posts} posts at {summary.index_path}\n")
    return 0
  }
  if options.command == "compact" {
    let result = compact.compact_media(db, options.out, options.media_dir, run_)?
    let files = json.get(result, ["files"], 0).require(Int) ?? 0
    let bytes = json.get(result, ["bytes"], 0).require(Int) ?? 0
    io.write_stdout(f"Compacted {files} duplicate media files ({bytes} bytes)\n")
    return 0
  }
  if options.command == "info" {
    let info = inspect_archive(db)?
    let collections = json.get(info, ["collections"], 0).require(Int) ?? 0
    let posts = json.get(info, ["posts"], 0).require(Int) ?? 0
    io.write_stdout(f"{collections} collection(s), {posts} post(s)\n")
    for name in model.array(json.get(info, ["names"], null)) {
      io.write_stdout("  " + (model.as_text(name) ?? "") + "\n")
    }
    return 0
  }
  if client == null { fail "Instagram archive command requires an admitted account." }
  let active = client?
  var written = 0
  var downloaded = 0
  var skipped = 0
  archive_db.bind_account(db, active.account_id)?
  if options.command == "post" {
    let shortcode = options.targets[0]
    let summary = scan.scan_post(db, active, shortcode, options.out, run_)?
    written += json.get(summary, ["written"], 0).require(Int) ?? 0
    let target: Map[Any] = {key: "post-" + shortcode, kind: "post", username: null}
    let got = get.get_target(db, active, compact.open_store(options.out)?, target, options.out, options.media_dir, null, options.max_media_bytes, options.pause_ms, run_)?
    downloaded += json.get(got, ["downloaded"], 0).require(Int) ?? 0
    skipped += json.get(got, ["skipped"], 0).require(Int) ?? 0
    job.clear_job(options.out)?
    io.write_stdout(f"post: {written} post(s) recorded, {downloaded} media file(s) downloaded, {skipped} skipped.\n")
    io.write_stdout(f"Archive: {options.out_text}\n")
    return 0
  }
  let targets = targets_for(options, db)?
  if targets.is_empty() {
    return Err(cli_args.Usage.Invalid("No targets. Pass @username, --saved, or --tagged @username.\n\n" + cli_args.USAGE))
  }
  let store = compact.open_store(options.out)?
  for target in targets {
    if control.interrupted(run_)? { break }
    if options.command in ["scan", "update"] {
      let summary = scan.scan_target(db, active, target, options.limit, options.pause_ms, options.out, run_)?
      written += json.get(summary, ["written"], 0).require(Int) ?? 0
    }
    if options.command in ["get", "update"] {
      let summary = get.get_target(db, active, store, target, options.out, options.media_dir, options.limit, options.max_media_bytes, options.pause_ms, run_)?
      downloaded += json.get(summary, ["downloaded"], 0).require(Int) ?? 0
      skipped += json.get(summary, ["skipped"], 0).require(Int) ?? 0
    }
  }
  job.clear_job(options.out)?
  io.write_stdout(f"{options.command}: {written} post(s) recorded, {downloaded} media file(s) downloaded, {skipped} skipped.\n")
  io.write_stdout(f"Archive: {options.out_text}\n")
  0
}

proc run_locked_archive(options: cli_args.Options, run_: control.Run, client: browser.Client?) -> Result[Int, Error] {
  let lock = archive_db.lock_archive(options.out)?
  var lock_open = true
  defer { if lock_open { let _ = archive_db.unlock_archive(lock) } }
  if client != null {
    let active = client?
    let expected = expected_archive_account(options, true)?
    assert_account(options, expected, active.account_id)?
    assert_online_runnable(options)?
  } else {
    job.assert_runnable(options.out, options.resume)?
  }
  let db = archive_db.open_db(options.out)?
  var db_open = true
  defer { if db_open { let _ = archive_db.close_db(db) } }
  let code = run_archive(options, run_, db, client)?
  let _ = archive_db.close_db(db)
  db_open = false
  let _ = archive_db.unlock_archive(lock)
  lock_open = false
  code
}

proc run_command(options: cli_args.Options, run_: control.Run) -> Result[Int, Error] {
  if options.command in ["build", "compact", "info"] {
    return run_locked_archive(options, run_, null)
  }
  let writing = options.command != "following"
  let expected = expected_archive_account(options, writing)?
  assert_online_runnable(options)?
  let client = connect_for_archive(options, run_, expected)?
  var client_open = true
  defer { if client_open { let _ = browser.close(client.tab) } }
  if options.command == "following" {
    let again = expected_archive_account(options, false)?
    assert_account(options, again, client.account_id)?
    let names = browser.list_following(client.tab, client.account_id, run_)?
    var text = ""
    for name in names { text += name + "\n" }
    io.write_stdout(text)
    let _ = browser.close(client.tab)
    client_open = false
    return 0
  }
  let code = run_locked_archive(options, run_, client)?
  let _ = browser.close(client.tab)
  client_open = false
  code
}

## Run the command and return its exit status. pace scales every wait in percent.
export proc start(argv: List[Str], pace: Int) -> Result[Int, Error] {
  let parsed_result = cli_args.parse(argv)
  let parsed = match parsed_result {
    Ok(found) => found
    Err(e) => {
      eprint $e.message
      if e is cli_args.Usage.Invalid or e is cli_args.Usage.Parse { return 2 }
      return 1
    }
  }
  let mode = model.as_text(json.get(parsed, ["mode"], null)) ?? "run"
  if mode == "help" {
    io.write_stdout(cli_args.USAGE)
    return 0
  }
  if mode == "version" {
    print $cli_args.VERSION
    return 0
  }
  let maybe_options = parsed.options
  if maybe_options == null { fail "Missing options." }
  let options = maybe_options
  let run_ = control.start(pace)?
  let outcome = run_command(options, run_)
  match outcome {
    Ok(code) => {
      if control.interrupted(run_)? {
        eprint "Interrupted. Saved data is kept; re-running resumes."
        control.die(run_)
        return 130
      }
      code
    }
    Err(e) => {
      match e {
        cli_args.Usage.Invalid {message} => {
          eprint $message
          2
        }
        cli_args.Usage.Parse {message} => {
          eprint $message
          2
        }
        else => {
          if control.interrupted(run_)? {
            eprint "Interrupted. Saved data is kept; re-running resumes."
            control.die(run_)
            return 130
          }
          let info = failures.failure_info(e)
          if info != null and info?.kind in ["auth", "rate_limit", "checkpoint", "warning", "unrecognized"] {
            eprint f"Instagram job parked: {e.message} Use --resume after resolving it."
            3
          } else {
            eprint f"instagram-archive failed: {e.message}"
            1
          }
        }
      }
    }
  }
}
