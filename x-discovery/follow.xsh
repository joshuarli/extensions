##! Follow tracked authors through the native browser tab.

use browser
use client
use interruption
use ledger

## The outcome of one follow run.
export type Summary = {alreadyFollowing: List[Str], followed: List[Str], skipped: List[Str], failures: List[Str], dryRun: Bool}

proc now_iso() -> Result[Str, Error] {
  time.format_ms(time.now(), "%Y-%m-%dT%H:%M:%S.000Z", utc: true)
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

proc bare(handle: Str) -> Str {
  if handle.starts_with("@") { handle[1..] } else { handle }
}

## Follow each handle unless the profile or ledger already shows it followed.
export proc follow_handles(tab: browser.Tab, ledger_path: Path, out_dir: Path, handles: List[Str], dry_run: Bool, signals: SqliteDb) -> Result[Summary, Error] {
  if handles.is_empty() { fail "follow needs --handles=a,b." }
  let tracked = ledger.followed(ledger_path)?
  browser.visit(tab, bare(handles[0]), ["UserByScreenName"])?
  if browser.capture_query_id(tab, "UserByScreenName")? == null {
    fail "X did not emit UserByScreenName. Open a profile on X and retry."
  }
  var already: List[Str] = []
  var followed: List[Str] = []
  var skipped: List[Str] = []
  var failures: List[Str] = []
  for raw_handle in handles {
    if is_stopped(signals)? { break }
    let name = bare(raw_handle)
    match follow_one(tab, ledger_path, name, tracked, dry_run, signals) {
      Ok(outcome) => {
        if outcome == "already" { already += [name] }
        if outcome == "followed" { followed += [name] }
        if outcome == "skipped" { skipped += [name] }
      }
      Err(e) => failures += [name + ": " + e.message]
    }
  }
  Summary(alreadyFollowing: already, followed:, skipped:, failures:, dryRun: dry_run)
}

proc follow_one(tab: browser.Tab, ledger_path: Path, name: Str, tracked: List[Str], dry_run: Bool, signals: SqliteDb) -> Result[Str, Error] {
  let lookup = browser.graphql(tab, "UserByScreenName", {screen_name: name})?
  let user_id = client.lookup_user_id(lookup.body) ?? ""
  if user_id == "" { fail "profile id not found" }
  let live = client.following_from_lookup(lookup.body)
  if live == true {
    if !dry_run { let _ = ledger.set_status(ledger_path, user_id, now_iso()?)? }
    return "already"
  }
  if live == null and user_id in tracked { return "already" }
  if dry_run { return "skipped" }
  if live == false and user_id in tracked { let _ = ledger.set_status(ledger_path, user_id, null)? }
  say("Following @" + name + "…")
  let result = client.follow_account(tab, user_id)?
  if result.verified == false { fail "X accepted the request but reported not following" }
  if result.verified == null {
    let verified = browser.graphql(tab, "UserByScreenName", {screen_name: name})?
    if client.following_from_lookup(verified.body) == false {
      fail "follow was not reflected in the profile state"
    }
  }
  let _ = ledger.set_status(ledger_path, user_id, now_iso()?)?
  "followed"
}
