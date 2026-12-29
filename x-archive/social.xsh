##! Following and follower list collection through the native browser tab.

use browser
use interruption
use layout
use lists
use model
use progress
use publish_run
use status

## The outcome of one social lists run.
export type Summary = {folder: Str, following: Int, followers: Int, reason: Str}
type Outcome = {users: List[Any], reason: Str, reporter: progress.Reporter}
type Download = {summary: Summary, reporter: progress.Reporter}

const OPERATIONS = ["Following", "Followers"]
const MAX_PAGES = 100

proc now_iso() -> Result[Str, Error] {
  time.format_ms(time.now(), "%Y-%m-%dT%H:%M:%S.000Z", utc: true)
}

proc say(log: SqliteDb, reporter: progress.Reporter, plain: Bool, text: Str) -> Result[progress.Reporter, Error] {
  if plain {
    status.add(log, text)?
    io.write_stderr(text + "\n")
    io.flush_stderr()
    return reporter
  }
  status.say(log, reporter, "session", text)
}

proc place_for(operation: Str, screen_name: Str) -> Str {
  screen_name + "/" + operation.lower()
}

proc collect_list(tab: browser.Tab, root: Path, operation: Str, screen_name: Str, log: SqliteDb, reporter_in: progress.Reporter, plain: Bool) -> Result[Outcome, Error] {
  var reporter = reporter_in
  var users: List[Any] = []
  var seen: List[Str] = []
  var cursor: Str? = null
  var reason = "complete"
  var refreshed = false
  var done = false
  for _page in range(MAX_PAGES) {
    if done { break }
    if let _ = interruption.stopped(tab.signals)? {
      reason = "stopped"
      break
    }
    var variables: Map[Any] = {userId: tab.viewer, count: 20, includePromotedContent: false, withGrokTranslatedBio: true}
    if let current = cursor { variables["cursor"] = current }
    var reply: browser.Reply? = null
    match browser.graphql(tab, operation, variables) {
      Ok(found) => reply = found
      Err(e) => {
        var failure_message = e.message
        var is_query = false
        match e {
          browser.Failure.Query {..} => is_query = true
          browser.Failure.Stopped {..} => { reason = "stopped" }
          other => ()
        }
        if is_query and !refreshed {
          refreshed = true
          reporter = say(log, reporter, plain, f"{operation} query was rejected; re-observing it from the browser…")?
          match browser.visit(tab, place_for(operation, screen_name), [operation]) {
            Ok(_) => continue
            Err(refresh_error) => {
              reason = "refresh_failed"
              reporter = say(log, reporter, plain, "Refresh failed: " + refresh_error.message)?
              done = true
            }
          }
        } else {
          if reason != "stopped" { reason = "request_failed" }
          reporter = say(log, reporter, plain, f"{operation} stopped after {users.len()} users: {failure_message}")?
          done = true
        }
      }
    }
    if let found = reply {
      let page = lists.users(found.body, now_iso()?)
      if json.get(page, ["valid"], null) != true {
        reason = "unexpected_shape"
        done = true
      } else {
        for user in model.items(page, ["users"]) {
          let id = model.text(user, ["user_id"]) ?? ""
          if id not in seen {
            seen += [id]
            users += [user]
          }
        }
        let next = model.text(page, ["nextCursor"])
        if next == null {
          done = true
        } else if next == cursor {
          reason = "cursor_stalled"
          done = true
        } else {
          cursor = next
          browser.rest(tab, 2000)?
        }
      }
    }
  }
  Outcome(users:, reason:, reporter:)
}

## Collect both social lists and publish them under the dated social folder.
export proc download(root: Path, tab: browser.Tab, out_root: Path, screen_name: Str?, log: SqliteDb, reporter_in: progress.Reporter, plain: Bool) -> Result[Download, Error] {
  var reporter = reporter_in
  var handle = screen_name ?? ""
  if handle == "" {
    handle = browser.screen_name(tab, tab.viewer)?
  }
  var missing: List[Str] = []
  for operation in OPERATIONS {
    browser.visit(tab, place_for(operation, handle), [operation])?
    if !browser.has_capture(tab, operation)? { missing += [operation] }
  }
  if !missing.is_empty() {
    fail f"X did not emit {missing.join(" and ")}. Open each tab in Helium once, then retry."
  }
  let folder = layout.folder(out_root, handle, layout.Social, time.now())?
  let dir = out_root / folder
  var reasons: List[Str] = []
  var following = 0
  var followers = 0
  for operation in OPERATIONS {
    reporter = say(log, reporter, plain, f"Collecting {operation}…")?
    let result = collect_list(tab, root, operation, handle, log, reporter, plain)?
    reporter = result.reporter
    let kind = operation.lower()
    if kind == "following" { following = result.users.len() } else { followers = result.users.len() }
    reasons += [operation + ":" + result.reason]
    publish_run.social(root, dir, kind, tab.viewer, now_iso()?, result.users)?
  }
  Download(summary: Summary(folder:, following:, followers:, reason: reasons.join(", ")), reporter:)
}

