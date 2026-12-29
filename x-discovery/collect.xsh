##! Home and profile collection over the native browser tab.

use browser
use client
use home
use interruption
use model
use profile
use store

## The outcome of one home collection run.
export type Summary = {runId: Str, accountId: Str, pages: Int, posts: Int, newPosts: Int, stopReason: Str, outDir: Str}
## The outcome of one enrich run.
export type EnrichSummary = {handles: Int, posts: Int, failures: List[Str]}

proc now_iso() -> Result[Str, Error] {
  time.format_ms(time.now(), "%Y-%m-%dT%H:%M:%S.000Z", utc: true)
}

proc uuid_v4() -> Result[Str, Error] {
  let data = random.secure_bytes(16)?
  let hex = data.hex()
  let variant = hex[12..13]
  let restored = match variant {
    "0" => "8"
    "1" => "9"
    "2" => "a"
    "3" => "b"
    "4" => "8"
    "5" => "9"
    "6" => "a"
    "7" => "b"
    "8" => "8"
    "9" => "9"
    "a" => "a"
    "b" => "b"
    "c" => "c"
    "d" => "d"
    "e" => "e"
    other => other
  }
  hex[..8] + "-" + hex[8..12] + "-4" + hex[13..16] + "-" + restored + hex[17..20] + "-" + hex[20..]
}

proc new_run(account_id: Str, feed: Str, budget_pages: Int) -> Result[store.Run, Error] {
  if rx"^\d+$".matches(account_id) == false { fail "Invalid X account id." }
  if budget_pages < 1 { fail "A run needs a positive page budget." }
  store.Run(runId: uuid_v4()?, accountId: account_id, feed:, startedAt: now_iso()?, endedAt: null, stopReason: null, budgetPages: budget_pages)
}

proc say(text: Str) {
  io.write_stderr(text + "\n")
  io.flush_stderr()
}

proc is_stopped(signals: SqliteDb) -> Result[Bool, Error] {
  match interruption.stopped(signals)? {
    null => false
    else => true
  }
}

proc operation_for(feed: Str) -> Str {
  if feed == "home-following" { "HomeLatestTimeline" } else { "HomeTimeline" }
}

proc visit_home(tab: browser.Tab, feed: Str, operation: Str) -> Result[Unit, Error] {
  browser.visit(tab, "home", ["HomeTimeline", "HomeLatestTimeline"])?
  if feed == "home-following" {
    let _ = browser.evaluate(tab, "() => { document.querySelector('a[href=\"/home/following\"]')?.click(); return true }")
  }
  if browser.capture_query_id(tab, operation)? == null {
    fail f"X did not emit {operation}. Open https://x.com/home in Helium once, then retry."
  }
  Ok(())
}

## Collect one home feed run into the store.
export proc collect_feed(tab: browser.Tab, root: Path, out_dir: Path, feed: Str, max_pages: Int, signals: SqliteDb) -> Result[Summary, Error] {
  let prior = store.latest(root, out_dir)?
  if let found = prior {
    if found.feed != feed { say(f"Note: the latest observation used {found.feed}; this run uses {feed}.") }
  }
  if let expected = prior?.accountId {
    if tab.viewer != expected {
      fail f"The signed-in X account changed. Expected {expected} but found {tab.viewer}. No data was saved."
    }
  }
  let operation = operation_for(feed)
  visit_home(tab, feed, operation)?
  let observation = new_run(tab.viewer, feed, max_pages)?
  if !store.acquire(root, out_dir, tab.viewer, observation.runId, now_iso()?)? {
    fail "Another discovery run is active for this account. Wait for it to finish."
  }
  var known_before: List[Str] = []
  var started = false
  var stop_reason = "failed"
  var pages = 0
  var error: Error? = null
  match collect_home_inner(tab, root, out_dir, feed, operation, max_pages, signals, observation) {
    Ok(found) => {
      known_before = found.known_before
      started = found.started
      stop_reason = found.reason
      pages = found.pages
      error = found.error
    }
    Err(e) => error = e
  }
  if started {
    match store.finish(root, out_dir, observation.runId, if is_stopped(signals)? { "stopped" } else { stop_reason }, now_iso()?) {
      Ok(_) => ()
      Err(e) => say("Could not finish the run record: " + e.message)
    }
  }
  match store.release(root, out_dir, tab.viewer, observation.runId) {
    Ok(_) => ()
    Err(e) => say("Could not release the job lease: " + e.message)
  }
  if let failure = error { return Err(failure) }
  let all = store.post_ids(root, out_dir)?
  var new_posts = 0
  for id in all {
    if id not in known_before { new_posts += 1 }
  }
  Summary(runId: observation.runId, accountId: tab.viewer, pages:, posts: all.len(), newPosts: new_posts, stopReason: stop_reason, outDir: out_dir.display())
}

type HomeOutcome = {known_before: List[Str], reason: Str, pages: Int, started: Bool, error: Error?}

proc collect_home_inner(tab: browser.Tab, root: Path, out_dir: Path, feed: Str, operation: Str, max_pages: Int, signals: SqliteDb, observation: store.Run) -> Result[HomeOutcome, Error] {
  let known_before = store.post_ids(root, out_dir)?
  store.begin(root, out_dir, observation)?
  match collect_home_loop(tab, root, out_dir, feed, operation, max_pages, signals, observation) {
    Ok(found) => HomeOutcome(known_before:, reason: found.reason, pages: found.pages, started: true, error: null)
    Err(e) => HomeOutcome(known_before:, reason: "failed", pages: 0, started: true, error: e)
  }
}

type LoopOutcome = {reason: Str, pages: Int}

proc collect_home_loop(tab: browser.Tab, root: Path, out_dir: Path, feed: Str, operation: Str, max_pages: Int, signals: SqliteDb, observation: store.Run) -> Result[LoopOutcome, Error] {
  var cursor = store.checkpoint(root, out_dir, observation.runId)?
  var pages = 0
  var posts_total = 0
  var refreshed = false
  var reason = "max_pages"
  var done = false
  while pages < max_pages and !done {
    if is_stopped(signals)? {
      reason = "stopped"
      done = true
      break
    }
    store.renew(root, out_dir, tab.viewer, observation.runId, now_iso()?)?;
    pages += 1
    var variables: Map[Any] = {count: 20, includePromotedContent: true, requestContext: "launch", withCommunity: true}
    if let current = cursor { variables["cursor"] = current }
    var reply: browser.Reply? = null
    match browser.graphql(tab, operation, variables) {
      Ok(found) => reply = found
      Err(e) => {
        var reobserve = false
        match e {
          browser.Failure.Query {..} => {
            if !refreshed and !is_stopped(signals)? { reobserve = true }
          }
          other => return Err(other)
        }
        if reobserve {
          refreshed = true
          say(f"X rejected the captured {operation} configuration; re-observing it once…")
          visit_home(tab, feed, operation)?
          match browser.graphql(tab, operation, variables) {
            Ok(found) => reply = found
            Err(second) => return Err(second)
          }
        } else {
          return Err(e)
        }
      }
    }
    if let found = reply {
      let parsed = home.parse(found.body, now_iso()?)
      let valid = json.get(parsed, ["valid"], null) == true
      if !valid {
        let detail = model.text(parsed, ["detail"]) ?? "unexpected shape"
        store.save_failure(root, out_dir, observation.runId, pages, found.body, detail)?
        say(f"Page {pages} saved for inspection: {detail}")
        reason = "unexpected_shape"
        done = true
        break
      }
      let posts = model.items(parsed, ["posts"])
      let next = model.text(parsed, ["nextCursor"])
      store.commit_page(root, out_dir, observation.runId, feed, pages, found.body, posts, next, json.get(parsed, ["accounting"], null))?
      posts_total += posts.len()
      let accounting = json.get(parsed, ["accounting"], null)
      let total = model.count(accounting, ["total"]) ?? 0
      let unsupported = model.count(accounting, ["unsupported"]) ?? 0
      var line = f"page {pages}: {posts.len()} posts (entries {total}, unsupported {unsupported})"
      if next == null { line += " (end of feed)" }
      say(line)
      if next == null {
        reason = "timeline_complete"
        done = true
      } else if next == cursor {
        reason = "cursor_stalled"
        done = true
      } else {
        cursor = next
        if pages < max_pages {
          if is_stopped(signals)? {
            reason = "stopped"
            done = true
          } else {
            browser.rest(tab, 2500)?
          }
        }
      }
    }
  }
  say(f"Committed {posts_total} observed posts in {pages} pages.")
  LoopOutcome(reason:, pages:)
}

const PROFILE_PREFERRED = ["UserTweets", "UserOriginalsTimeline", "UserTweetsAndReplies", "UserRepliesTimeline"]
const PROFILE_ALL = ["UserTweets", "UserTweetsAndReplies", "UserOriginalsTimeline", "UserRepliesTimeline", "UserRepostsTimeline"]

## Sample profile timelines for the given handles into the store.
export proc enrich(tab: browser.Tab, root: Path, out_dir: Path, handles: List[Str], max_pages: Int, signals: SqliteDb) -> Result[EnrichSummary, Error] {
  if handles.is_empty() { fail "enrich needs --handles=a,b." }
  var first = handles[0]
  if first.starts_with("@") { first = first[1..] }
  browser.visit(tab, first, ["UserByScreenName"] + PROFILE_ALL)?
  if browser.capture_query_id(tab, "UserByScreenName")? == null {
    fail "X did not emit UserByScreenName. Open a profile on X and retry."
  }
  var profile_operation: Str? = null
  for operation in PROFILE_PREFERRED {
    if profile_operation == null and browser.capture_query_id(tab, operation)? != null { profile_operation = operation }
  }
  if let found = profile_operation {
    var failures: List[Str] = []
    var posts = 0
    let _ = store.latest(root, out_dir)?
    for raw_handle in handles {
      if is_stopped(signals)? { break }
      var handle = raw_handle
      if handle.starts_with("@") { handle = handle[1..] }
      say("Sampling @" + handle + "…")
      match enrich_handle(tab, root, out_dir, handle, found, max_pages, signals) {
        Ok(count) => posts += count
        Err(e) => failures += [handle + ": " + e.message]
      }
    }
    return EnrichSummary(handles: handles.len() - failures.len(), posts:, failures:)
  }
  fail "No captured profile timeline operation can serve enrichment. Open a profile on X and retry."
}

proc enrich_handle(tab: browser.Tab, root: Path, out_dir: Path, handle: Str, operation: Str, max_pages: Int, signals: SqliteDb) -> Result[Int, Error] {
  let lookup = browser.graphql(tab, "UserByScreenName", {screen_name: handle})?
  let author_id = client.lookup_user_id(lookup.body) ?? ""
  if author_id == "" { fail "profile id not found" }
  let observation = new_run(tab.viewer, "profile", max_pages)?
  store.begin(root, out_dir, observation)?
  var posts = 0
  var reason = "budget_reached"
  var failure: Error? = null
  match enrich_loop(tab, root, out_dir, handle, operation, author_id, max_pages, signals, observation) {
    Ok(found) => {
      posts = found.posts
      reason = found.reason
    }
    Err(e) => {
      reason = "failed"
      failure = e
    }
  }
  match store.finish(root, out_dir, observation.runId, if is_stopped(signals)? { "stopped" } else { reason }, now_iso()?) {
    Ok(_) => ()
    Err(e) => say("Could not finish the profile run record: " + e.message)
  }
  if let found = failure { return Err(found) }
  posts
}

type EnrichOutcome = {posts: Int, reason: Str}

proc enrich_loop(tab: browser.Tab, root: Path, out_dir: Path, handle: Str, operation: Str, author_id: Str, max_pages: Int, signals: SqliteDb, observation: store.Run) -> Result[EnrichOutcome, Error] {
  var cursor: Str? = null
  var page = 0
  var posts = 0
  var reason = "budget_reached"
  var done = false
  while page < max_pages and !done {
    if is_stopped(signals)? {
      reason = "stopped"
      done = true
      break
    }
    var variables: Map[Any] = {userId: author_id, count: 20, includePromotedContent: false}
    if let current = cursor { variables["cursor"] = current }
    let reply = browser.graphql(tab, operation, variables)?
    let parsed = profile.parse(reply.body, now_iso()?, author_id, handle)
    if json.get(parsed, ["valid"], null) != true {
      fail model.text(parsed, ["detail"]) ?? "unexpected shape"
    }
    page += 1
    let items = model.items(parsed, ["posts"])
    let next = model.text(parsed, ["nextCursor"])
    store.commit_page(root, out_dir, observation.runId, "profile", page, reply.body, items, next, json.get(parsed, ["accounting"], null))?
    posts += items.len()
    if next == null or next == cursor {
      done = true
    } else {
      cursor = next
      if page < max_pages {
        if is_stopped(signals)? {
          reason = "stopped"
          done = true
        } else {
          browser.rest(tab, 1500)?
        }
      }
    }
  }
  EnrichOutcome(posts:, reason:)
}
