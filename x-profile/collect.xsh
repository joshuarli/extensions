##! Collect a profile's three feeds, newest first, until they end or meet saved posts.

use browser
use control
use model
use store

const FEEDS = [
  {operation: "UserOriginalsTimeline", place: ""},
  {operation: "UserRepliesTimeline", place: "/with_replies"},
  {operation: "UserRepostsTimeline", place: "/reposts"},
]
const EMPTY_PAGES = 3
type Job = {tab: browser.Tab, archive: store.Store, handle: Str, place: Str, operation: Str}
type Totals = {posts: Int, pages: Int}
type Scan = {totals: Totals, caught_up: Bool}

proc save(archive: store.Store, state: store.State) -> Result[store.State, Error] {
  let next: store.State = {...state, updated_at: control.now()?}
  store.save_state(archive, next)
  next
}

pure cursor_of(state: store.State, operation: Str) -> Str? { model.text(state, ["cursors", operation]) }

pure with_cursor(state: store.State, operation: Str, cursor: Str?) -> store.State {
  var cursors: Map[Any] = json.get(state, ["cursors"], null).require(Map[Any]) ?? {}
  if cursor == null { cursors = cursors.remove(operation) } else { cursors[operation] = cursor }
  {...state, cursors}
}

pure completed(state: store.State) -> List[Any] { model.items(state, ["completed_operations"]) }

# One pass over a feed. A finished feed stops at the first page that is already saved in full.
proc scan(job: Job, before: Totals) -> Result[Scan, Error] {
  let {tab: {run_, ..}, operation, ..} = job
  var state = store.state(job.archive)?
  var cursor = cursor_of(state, operation)
  var seen: Map[Bool] = {}
  var totals = Totals(posts: 0, pages: 0)
  var empty = 0
  var restarted = false
  while true {
    control.check(run_)
    var variables: Map[Any] = {userId: job.archive.user, count: 20}
    if cursor != null { variables["cursor"] = cursor }
    let answer = browser.graphql(job.tab, job.place, operation, variables)
    if let Err(control.RunError.Rejected {..}) = answer {
      if cursor != null and !restarted {
        restarted = true
        let line = f"{operation}: X rejected the saved cursor; restarting the scan from the newest page."
        control.note(run_, line)
        eprint $line
        let rest = [name for name in completed(state) if name != operation]
        state = save(job.archive, {...with_cursor(state, operation, null), completed_operations: rest})?
        cursor = null
        seen = {}
        empty = 0
        continue
      }
    }
    let reply = answer?
    let decoded = model.page(model.instructions(reply.body), job.archive.user, reply.at)
    if let Err(e) = decoded {
      return Err(control.RunError.Malformed(f"X changed its profile timeline response. Partial results were preserved. Details: {e.message}"))
    }
    let page = decoded?
    let caught_up = operation in completed(state) and ! page.own.is_empty() and store.known(job.archive, page.own)? == page.own.len()
    let repeated = page.next != null and page.next in seen
    fail "X returned a repeated cursor. Collection is partial." if repeated and ! page.own.is_empty()
    let next = if caught_up or repeated { null } else { page.next }
    state = {...with_cursor(state, operation, next), updated_at: control.now()?}
    if next == null and !caught_up {
      let ends: Map[Any] = json.get(state, ["ends"], null).require(Map[Any]) ?? {}
      let kind = if page.ended { "terminated" } else { "no_more_pages" }
      state = {...state, ends: {...ends, [operation]: {at: reply.at, kind}}}
    }
    let _ = store.save_page(job.archive, page.own, page.strangers, reply.at, state)?
    totals = Totals(posts: totals.posts + page.own.len(), pages: totals.pages + 1)
    empty = if page.own.is_empty() { empty + 1 } else { 0 }
    let pages = before.pages + totals.pages
    control.progress(run_, job.handle, before.posts + totals.posts, null, f"{pages} {if pages == 1 { "page" } else { "pages" }}")
    return Scan(totals:, caught_up:) when next == null
    fail "X returned three empty pages. Collection is partial." if empty >= EMPTY_PAGES
    seen[next] = true
    cursor = next
    browser.rest(job.tab, reply, 2500)
  }
}

# A resumed pass starts below posts that are newer than the interruption.
proc feed(job: Job, before: Totals) -> Result[Scan, Error] {
  let resumed = cursor_of(store.state(job.archive)?, job.operation) != null
  let first = scan(job, before)?
  let state = store.state(job.archive)?
  let done = [name for name in completed(state) if name != job.operation] + [job.operation]
  let _ = save(job.archive, {...state, completed_operations: done})?
  return first unless resumed
  let above = Totals(posts: before.posts + first.totals.posts, pages: before.pages + first.totals.pages)
  let second = scan(job, above)?
  Scan(Totals(posts: first.totals.posts + second.totals.posts, pages: first.totals.pages + second.totals.pages), first.caught_up and second.caught_up)
}

proc feeds(tab: browser.Tab, archive: store.Store, handle: Str) -> Result[Str, Error> {
  var totals = Totals(posts: 0, pages: 0)
  var fresh = false
  for {operation, place: suffix} in FEEDS {
    let place = handle + suffix
    if suffix != "" { browser.visit(tab, place) }
    browser.scroll(tab)?
    control.pause(tab.run_, 2000)
    browser.scroll(tab)?
    match feed(Job(tab:, archive:, handle:, place:, operation:), totals) {
      Ok(found) => {
        totals = Totals(posts: totals.posts + found.totals.posts, pages: totals.pages + found.totals.pages)
        if !found.caught_up { fresh = true }
      }
      Err(control.RunError.Stopped {message}) => return Err(control.RunError.Stopped(message))
      Err(e) => fail f"Scan of {operation} failed: {e.message}"
    }
  }
  if fresh { "complete" } else { "up_to_date" }
}

## Collect every feed. The tab must show the profile's first page.
export proc profile(tab: browser.Tab, archive: store.Store, handle: Str, facts: Map[Any]) -> Result[Unit, Error] {
  let started = control.now()?
  let old = store.state(archive)?
  let state: store.State = {...old, started_at: started, updated_at: started, posts: "partial", reason: "in_progress", operation: "UserOriginalsTimeline", profile: facts}
  store.save_state(archive, state)
  store.save_viewer(archive, tab.viewer)
  let outcome = feeds(tab, archive, handle)
  let reason = outcome ?? {
    .message
  }
  let _ = save(archive, {...store.state(archive)?, posts: if outcome is Ok(_) { "complete" } else { "partial" }, reason})?
  let _ = outcome?
  Ok(())
}
