##! Paging, resume and scan-state persistence for bookmark and like collection.

use browser
use interruption
use lists
use migration
use model
use progress
use status
use store
use timeline

## Persisted bookmark scan state.
export type ScanState = {started_at: Str, updated_at: Str, bookmarks: Str, folders: Str, reason: Str, cursors: Map[Str]}
## Persisted like scan state.
export type LikesScanState = {started_at: Str, updated_at: Str, likes: Str, reason: Str, cursors: Map[Str]}
type Coverage = {started: Str, bookmarks: Str, folders: Str, likes: Str, reason: Str}
type Outcome = {state: ScanState, reporter: progress.Reporter}
type LikesOutcome = {state: LikesScanState, reporter: progress.Reporter}
type ScanResult = {total: Int, reporter: progress.Reporter, cursors: Map[Str]}

const PAGE_DELAY_MS = 2500
const MAX_EMPTY_PAGES = 3

proc now_iso() -> Result[Str, Error] {
  time.format_ms(time.now(), "%Y-%m-%dT%H:%M:%S.000Z", utc: true)
}

proc run_store(root: Path, dir: Path, kind: Str, action: Str, input: Str) -> Result[Str, Error] {
  let runner = root / "xsh/run"
  let script = root / "x-archive/collection.xsh"
  let call = process.command_argv(runner, [runner.display(), script.display(), dir.display(), kind, action], stdin: bytes.from_text(input))
  let got = process.capture(call)?
  if !got.status.ok { fail got.stderr.decode_lossy() }
  got.stdout.decode_lossy()
}

proc initialize(root: Path, dir: Path, kind: Str) -> Result[Unit, Error] {
  let _ = run_store(root, dir, kind, "init", "")?
  Ok(())
}

## Counts from one committed legacy collection import.
export type SeedCounts = {records: Int, added: Int, updated: Int}

## Merge legacy rows and folders without replacing a newer local checkpoint.
export proc seed_collection(root: Path, dir: Path, collection: migration.Kind, input: Str) -> Result[SeedCounts, Error] {
  let kind = if collection == migration.Bookmarks { "bookmarks" } else { "likes" }
  initialize(root, dir, kind)?
  json.decode(run_store(root, dir, kind, "seed", input)?)?.require(SeedCounts)
}

proc load_bookmarks(root: Path, dir: Path) -> Result[ScanState?, Error] {
  let text = run_store(root, dir, "bookmarks", "state", "")?
  if text.trim() == "" { return null }
  json.decode(text)?.require(ScanState)
}

proc load_likes(root: Path, dir: Path) -> Result[LikesScanState?, Error] {
  let text = run_store(root, dir, "likes", "state", "")?
  if text.trim() == "" { return null }
  json.decode(text)?.require(LikesScanState)
}

proc persist_bookmarks(root: Path, dir: Path, cov: Coverage, cursors: Map[Str]) -> Result[Unit, Error] {
  let state = ScanState(started_at: cov.started, updated_at: now_iso()?, bookmarks: cov.bookmarks, folders: cov.folders, reason: cov.reason, cursors:)
  let _ = run_store(root, dir, "bookmarks", "save-state", json.encode(state)?)?
  Ok(())
}

proc persist_likes(root: Path, dir: Path, cov: Coverage, cursors: Map[Str]) -> Result[Unit, Error] {
  let state = LikesScanState(started_at: cov.started, updated_at: now_iso()?, likes: cov.likes, reason: cov.reason, cursors:)
  let _ = run_store(root, dir, "likes", "save-state", json.encode(state)?)?
  Ok(())
}

proc save_page(root: Path, dir: Path, kind: Str, items: List[Any], folder: Str?) -> Result[Unit, Error] {
  let _ = run_store(root, dir, kind, "save-page", json.encode({items, folder})?)?
  Ok(())
}

proc check_stopped(tab: browser.Tab) -> Result[Unit, Error] {
  if let _ = interruption.stopped(tab.signals)? { return Err(browser.Failure.Stopped("Stopped by user.")) }
  Ok(())
}

proc scan_timeline(tab: browser.Tab, root: Path, dir: Path, kind: Str, operation: Str, label: Str, folder: Str?, resume_key: Str, cov: Coverage, cursors_in: Map[Str], reporter_in: progress.Reporter, log: SqliteDb, user_id: Str) -> Result[ScanResult, Error] {
  var cursors = cursors_in
  var reporter = reporter_in
  var cursor: Str? = cursors.get(resume_key) ?? null
  var visited: List[Str] = []
  var pages = 0
  var total = 0
  var empty = 0
  var recovered = false
  var done = false
  while !done {
    check_stopped(tab)?
    var variables: Map[Any] = {count: 100}
    if operation == "BookmarkFolderTimeline" { variables = {bookmark_collection_id: folder ?? "", count: 50, includePromotedContent: false} }
    if operation == "Likes" { variables = {userId: user_id, count: 100, includePromotedContent: false, withClientEventToken: false, withBirdwatchNotes: false, withVoice: true} }
    if let current = cursor { variables["cursor"] = current }
    var reply: browser.Reply? = null
    match browser.graphql(tab, operation, variables) {
      Ok(found) => reply = found
      Err(e) => {
        var restart = false
        match e {
          browser.Failure.Query {transient: true} => {
            if cursor != null and !recovered and interruption.stopped(tab.signals)? == null { restart = true }
          }
          other => return Err(other)
        }
        if restart {
          status.report(log, f"{label}: X rejected the saved cursor; restarting the scan from the newest page.")?
          cursor = null
          visited = []
          pages = 0
          total = 0
          empty = 0
          recovered = true
          cursors = cursors.remove(resume_key)
          if kind == "bookmarks" { persist_bookmarks(root, dir, cov, cursors)? } else { persist_likes(root, dir, cov, cursors)? }
        } else {
          return Err(e)
        }
      }
    }
    if let found = reply {
      check_stopped(tab)?
      let at = now_iso()?
      let page = if operation == "Likes" { timeline.user_page(found.body, at) } else { timeline.bookmarks(found.body, at) }
      let valid = json.get(page, ["valid"], null)
      if valid != true {
        let detail = model.text(page, ["detail"])
        let message = if operation == "Bookmarks" or operation == "BookmarkFolderTimeline" { "X changed its timeline response. Partial results were preserved." } else { "X changed its likes timeline response. Partial results were preserved." }
        fail message + (if let text = detail { f" Details: {text}" } else { "" })
      }
      let items = model.items(page, ["bookmarks"])
      pages += 1
      if !items.is_empty() {
        save_page(root, dir, kind, items, folder)?
        total += items.len()
        empty = 0
      } else {
        empty += 1
      }
      status.report(log, f"{label}: {total} posts across {pages} pages saved.")?
      let phase = if operation == "Likes" { "likes" } else { "bookmarks" }
      reporter = progress.update(reporter, phase, total, null, f"{pages}" + (if pages == 1 { " page" } else { " pages" }))
      var next: Str? = null
      let terminated = json.get(page, ["terminated"], null) == true
      if !terminated { next = model.text(page, ["nextCursor"]) }
      if let value = next { cursors[resume_key] = value } else { cursors = cursors.remove(resume_key) }
      if kind == "bookmarks" { persist_bookmarks(root, dir, cov, cursors)? } else { persist_likes(root, dir, cov, cursors)? }
      if next == null {
        done = true
      } else {
        let repeated = next in visited or next == cursor
        if repeated {
          if items.is_empty() {
            done = true
          } else {
            fail "X returned a repeated cursor. Collection is partial."
          }
        } else if empty >= MAX_EMPTY_PAGES {
          fail "X returned three empty pages. Collection is partial."
        } else {
          visited += [next]
          cursor = next
          browser.rest(tab, PAGE_DELAY_MS + (random.bytes(1)?.byte_at(0) ?? 0) * 1250 / 256)?
        }
      }
    }
  }
  ScanResult(total:, reporter:, cursors:)
}

proc collect_folders(tab: browser.Tab, root: Path, dir: Path, log: SqliteDb) -> Result[List[store.Folder], Error] {
  var folders: List[store.Folder] = []
  var visited: List[Str] = []
  var cursor: Str? = null
  var done = false
  while !done {
    check_stopped(tab)?
    var variables: Map[Any] = {}
    if let current = cursor { variables["cursor"] = current }
    let reply = browser.graphql(tab, "BookmarkFoldersSlice", variables)?
    check_stopped(tab)?
    let page = lists.folders(reply.body)
    if json.get(page, ["valid"], null) != true { fail "X changed its bookmark folders response. Folder coverage is partial." }
    let rows = match json.get(page, ["folders"], null).require(List[store.Folder]) { Ok(found) => found ?? [], Err(_) => [] }
    let _ = run_store(root, dir, "bookmarks", "save-folders", json.encode(rows)?)?
    for row in rows {
      if row not in folders { folders += [row] }
    }
    let next = model.text(page, ["nextCursor"])
    if next == null {
      done = true
    } else if next in visited or next == cursor {
      fail "X returned a repeated folder cursor. Folder coverage is partial."
    } else {
      visited += [next]
      cursor = next
      browser.rest(tab, PAGE_DELAY_MS)?
    }
  }
  folders
}

## Collect every bookmark timeline and folder, resuming from saved cursors.
export proc bookmarks(tab: browser.Tab, root: Path, dir: Path, user_id: Str, log: SqliteDb, reporter_in: progress.Reporter) -> Result[Outcome, Error] {
  initialize(root, dir, "bookmarks")?
  let saved = load_bookmarks(root, dir)?
  var cov = Coverage(started: now_iso()?, bookmarks: "partial", folders: "not_checked", likes: "partial", reason: "in_progress")
  var cursors: Map[Str] = saved?.cursors ?? {}
  var reporter = reporter_in
  persist_bookmarks(root, dir, cov, cursors)?
  match bookmarks_inner(tab, root, dir, user_id, log, reporter, cov, cursors) {
    Ok(found) => Ok(Outcome(state: found.state, reporter: found.reporter))
    Err(e) => {
      cov = Coverage(started: cov.started, bookmarks: cov.bookmarks, folders: cov.folders, likes: cov.likes, reason: e.message)
      let _ = persist_bookmarks(root, dir, cov, cursors)
      Err(e)
    }
  }
}

proc bookmarks_inner(tab: browser.Tab, root: Path, dir: Path, user_id: Str, log: SqliteDb, reporter_in: progress.Reporter, cov_in: Coverage, cursors_in: Map[Str]) -> Result[Outcome, Error] {
  var cov = cov_in
  var cursors = cursors_in
  var reporter = reporter_in
  status.report(log, "Scanning all bookmarks. Existing saved posts will be retained.")?
  let main = scan_timeline(tab, root, dir, "bookmarks", "Bookmarks", "Bookmarks", null, "Bookmarks", cov, cursors, reporter, log, user_id)?
  cursors = main.cursors
  reporter = main.reporter
  cov = Coverage(started: cov.started, bookmarks: "complete", folders: cov.folders, likes: cov.likes, reason: "main_timeline_complete")
  persist_bookmarks(root, dir, cov, cursors)?
  if !browser.has_capture(tab, "BookmarkFoldersSlice")? {
    cov = Coverage(started: cov.started, bookmarks: cov.bookmarks, folders: cov.folders, likes: cov.likes, reason: "folder_query_not_captured")
    status.report(log, "Main bookmarks complete. Open the X bookmarks page to capture the folder-list request.")?
    persist_bookmarks(root, dir, cov, cursors)?
    return Outcome(state: ScanState(started_at: cov.started, updated_at: now_iso()?, bookmarks: cov.bookmarks, folders: cov.folders, reason: cov.reason, cursors:), reporter:)
  }
  cov = Coverage(started: cov.started, bookmarks: cov.bookmarks, folders: "partial", likes: cov.likes, reason: cov.reason)
  persist_bookmarks(root, dir, cov, cursors)?
  let folders = collect_folders(tab, root, dir, log)?
  if !folders.is_empty() and !browser.has_capture(tab, "BookmarkFolderTimeline")? {
    cov = Coverage(started: cov.started, bookmarks: cov.bookmarks, folders: cov.folders, likes: cov.likes, reason: "folder_timeline_query_not_captured")
    status.report(log, "Folder names saved; open a bookmark folder on X to capture folder timeline requests.")?
    persist_bookmarks(root, dir, cov, cursors)?
    return Outcome(state: ScanState(started_at: cov.started, updated_at: now_iso()?, bookmarks: cov.bookmarks, folders: cov.folders, reason: cov.reason, cursors:), reporter:)
  }
  for folder in folders {
    check_stopped(tab)?
    status.report(log, "Scanning folder: " + folder.name)?
    let scanned = scan_timeline(tab, root, dir, "bookmarks", "BookmarkFolderTimeline", "BookmarkFolderTimeline", folder.id, "BookmarkFolderTimeline:" + folder.id, cov, cursors, reporter, log, user_id)?
    cursors = scanned.cursors
    reporter = scanned.reporter
    browser.rest(tab, PAGE_DELAY_MS)?
  }
  cov = Coverage(started: cov.started, bookmarks: cov.bookmarks, folders: "complete", likes: cov.likes, reason: "complete")
  persist_bookmarks(root, dir, cov, cursors)?
  status.report(log, "Collection complete. Export the accumulated archive to JSON.")?
  Outcome(state: ScanState(started_at: cov.started, updated_at: now_iso()?, bookmarks: cov.bookmarks, folders: cov.folders, reason: cov.reason, cursors:), reporter:)
}

## Collect every like, resuming from the saved cursor.
export proc likes(tab: browser.Tab, root: Path, dir: Path, user_id: Str, log: SqliteDb, reporter_in: progress.Reporter) -> Result[LikesOutcome, Error] {
  initialize(root, dir, "likes")?
  let saved = load_likes(root, dir)?
  var cov = Coverage(started: now_iso()?, bookmarks: "partial", folders: "not_checked", likes: "partial", reason: "in_progress")
  var cursors: Map[Str] = saved?.cursors ?? {}
  var reporter = reporter_in
  persist_likes(root, dir, cov, cursors)?
  match likes_inner(tab, root, dir, user_id, log, reporter, cov, cursors) {
    Ok(found) => {
      reporter = found.reporter
      Ok(LikesOutcome(state: found.state, reporter:))
    }
    Err(e) => {
      cov = Coverage(started: cov.started, bookmarks: cov.bookmarks, folders: cov.folders, likes: cov.likes, reason: e.message)
      let _ = persist_likes(root, dir, cov, cursors)
      Err(e)
    }
  }
}

proc likes_inner(tab: browser.Tab, root: Path, dir: Path, user_id: Str, log: SqliteDb, reporter_in: progress.Reporter, cov_in: Coverage, cursors_in: Map[Str]) -> Result[LikesOutcome, Error] {
  var cov = cov_in
  var cursors = cursors_in
  var reporter = reporter_in
  if !browser.has_capture(tab, "Likes")? {
    return Err(browser.Failure.Query(message: "The likes request was never captured. Open https://x.com/i/history/likes once in this browser, then try again.", transient: false))
  }
  status.report(log, "Scanning all likes. Existing saved posts are retained.")?
  let scanned = scan_timeline(tab, root, dir, "likes", "Likes", "Likes", null, "Likes", cov, cursors, reporter, log, user_id)?
  cursors = scanned.cursors
  reporter = scanned.reporter
  cov = Coverage(started: cov.started, bookmarks: cov.bookmarks, folders: cov.folders, likes: "complete", reason: "complete")
  persist_likes(root, dir, cov, cursors)?
  status.report(log, "Likes collection complete. Run `x download self` to export JSON and media.")?
  LikesOutcome(state: LikesScanState(started_at: cov.started, updated_at: now_iso()?, likes: cov.likes, reason: cov.reason, cursors:), reporter:)
}

## Count saved posts without loading them as records.
export proc count_posts(root: Path, dir: Path, kind: Str) -> Result[Int, Error] {
  let text = run_store(root, dir, kind, "posts", "")?
  if text.trim() == "" { return 0 }
  text.trim().lines().len()
}

## The persisted bookmark scan state, if any.
export proc bookmarks_state(root: Path, dir: Path) -> Result[ScanState?, Error] {
  load_bookmarks(root, dir)
}

## The persisted like scan state, if any.
export proc likes_state(root: Path, dir: Path) -> Result[LikesScanState?, Error] {
  load_likes(root, dir)
}
