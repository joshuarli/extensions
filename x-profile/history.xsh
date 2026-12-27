##! Search X month by month for posts that the profile's feeds left out.

use browser
use control
use model
use store

const VISITS = 4
const SCROLLS = 3
const WAIT_MS = 15000
# X allows about 200 searches an hour, but reading near that rate was followed by its bot check.
const GAP_MS = 60000

## Months to search, as year * 12 + month - 1. to is included.
export type Span = {from: Int, to: Int}
type Month = {since: Str, until_: Str, pages: Int, matches: Int, added: Int, ended: Bool}

pure month(text: Str) -> Int? {
  let found = rx"^([0-9]{4})-(0[1-9]|1[0-2])$".captures(text)
  return null if found.len() < 3
  (found[1].parse_int() ?? 0) * 12 + (found[2].parse_int() ?? 1) - 1
}

pure first_day(value: Int) -> Str { f"{value / 12}-{f"{value % 12 + 101}"[1..]}-01" }

## Read all, YYYY-MM or YYYY-MM..YYYY-MM. Null means the text is none of them.
export pure span(text: Str) -> Span? {
  return Span(from: 0, to: 9999 * 12) if text == "all"
  let ends = text.split("..")
  let from = month(ends[0])
  let to = month(ends[-1])
  return null if ends.len() > 2 or from == null or to == null or from > to
  Span(from:, to:)
}

# Scrolling makes the page ask for the next results with its own signed request.
proc read(tab: browser.Tab, archive: store.Store, handle: Str, since: Str, until_: Str) -> Result[Month, Error] {
  let query = f"from:{handle} since:{since} until:{until_}"
  control.pause(tab.run_, GAP_MS)
  browser.visit(tab, f"search?q={query.replace(" ", with: "%20").replace(":", with: "%3A")}&src=typed_query&f=live")
  var out = Month(since:, until_:, pages: 0, matches: 0, added: 0, ended: false)
  var quiet = 0
  while quiet < SCROLLS {
    control.check(tab.run_)
    let observed = browser.captured(tab, "SearchTimeline", WAIT_MS)?
    if observed == null {
      quiet += 1
      browser.scroll(tab)
      continue
    }
    continue if model.text(observed.variables, ["rawQuery"]) != query
    quiet = 0
    let reply = observed.reply?
    let page = model.page(model.instructions(reply.body), archive.user, reply.at)?
    out.pages += 1
    out.matches += page.own.len()
    out.added += store.save_page(archive, page.own, [], reply.at)?
    if page.ended or page.next == null {
      out.ended = true
      return out
    }
    browser.rest(tab, reply, GAP_MS)
    browser.scroll(tab)
  }
  out
}

proc period(tab: browser.Tab, archive: store.Store, handle: Str, since: Str, until_: Str) -> Result[Month, Error] {
  var best = Month(since:, until_:, pages: 0, matches: 0, added: 0, ended: false)
  for attempt in range(VISITS) {
    match read(tab, archive, handle, since, until_) {
      Ok(found) => {
        let added = best.added + found.added
        best = found
        best.added = added
        return best if found.ended
      }
      Err(e) => {
        var wait_ms = 15000 * (attempt + 1)
        match e {
          control.RunError.Quota {wait_ms: asked, ..} => wait_ms = if asked > 60000 { asked } else { 60000 }
          control.RunError.Rejected {..} | control.RunError.Network {..} | control.RunError.Silent {..} => ()
          else => return Err(e)
        }
        return Err(e) if attempt + 1 == VISITS
        control.say(tab.run_, "search", f"{e.message} Trying again in {wait_ms / 1000}s.")
        control.pause(tab.run_, wait_ms)
      }
    }
  }
  best
}

## Search each month of the account's life inside the span, newest first. Finished months are not repeated.
export proc search(tab: browser.Tab, archive: store.Store, handle: Str, asked: Span, created_ms: Int) -> Result[Unit, Error] {
  let today = time.format_ms(time.now(), "%Y-%m", utc: true)?
  let current = month(today) ?? 0
  let born = month(time.format_ms(created_ms, "%Y-%m", utc: true)?) ?? 0
  let from = if asked.from > born { asked.from } else { born }
  let to = if asked.to < current { asked.to } else { current }
  var open_ = 0
  for step in range(if to < from { 0 } else { to - from + 1 }) {
    let since = first_day(to - step)
    let until_ = first_day(to - step + 1)
    continue if to - step < current and store.searched(archive, since, until_)
    control.progress(tab.run_, "search", step, null, since[..7])
    let found = period(tab, archive, handle, since, until_)?
    store.save_window(archive, since, until_, if found.ended { "ended" } else { "open" }, found.pages, found.matches, found.added)
    if !found.ended { open_ += 1 }
    control.say(tab.run_, "search", f"{since[..7]}: {found.matches} posts found, {found.added} new{if found.ended { "" } else { "; X stopped before the end" }}.")
  }
  if open_ > 0 { control.say(tab.run_, "search", f"{open_} months are unfinished; the same command tries them again.") }
  Ok(())
}
