##! Persist one discovery operation per transaction. The SDK reads the same files.

use database
use records

enum Action: Str { Latest = "latest", Ids = "ids", Cursor = "cursor", Acquire = "acquire", Renew = "renew", Release = "release", Begin = "begin", Finish = "finish", Page = "page", Failure = "failure" }
type Lease = {accountId: Str, runId: Str, at: Str}
type Owner = {accountId: Str, runId: Str}
type Start = {runId: Str, accountId: Str, feed: Str, startedAt: Str, endedAt: Str?, stopReason: Str?, budgetPages: Int}
type End = {runId: Str, stopReason: Str, at: Str}
type Batch = {runId: Str, page: Int, cursor: Str?, posts: List[Str], accounting: Str, size: Int}
type Failed = {runId: Str, page: Int, detail: Str, size: Int}

const LEASE_MS = 600000

proc millis(db: SqliteDb, at: Str) -> Result[Int?, Error] {
  db.query("SELECT CAST(round((julianday(?) - 2440587.5) * 86400000) AS INTEGER)", [at])?.rows[0][0].require(Int?)?
}

proc claim(db: SqliteDb, lease: Lease) -> Result[Bool, Error] {
  guard let now = millis(db, lease.at)? else { fail "Invalid lease clock." }
  let rows = db.query("SELECT acquired_at FROM job_locks WHERE account_id=?", [lease.accountId])?.rows
  if !rows.is_empty() {
    let prior = millis(db, rows[0][0].require(Str)?)?
    if prior != null and now - prior < LEASE_MS { return false }
    let _ = db.execute("DELETE FROM job_locks WHERE account_id=?", [lease.accountId])?
  }
  db.execute("INSERT OR IGNORE INTO job_locks(account_id,run_id,acquired_at) VALUES(?,?,?)", [lease.accountId, lease.runId, lease.at])? == 1
}

# Validate ownership inside the same immediate transaction as every page or terminal write.
proc check_run(db: SqliteDb, id: Str) -> Result[Str, Error] {
  let rows = db.query("""
    SELECT feed,job_locks.run_id,acquired_at FROM runs
    LEFT JOIN job_locks USING(account_id) WHERE runs.run_id=?
  """, [id])?.rows
  if rows.is_empty() { fail "Unknown discovery run." }
  let row = rows[0]
  let feed = row[0].require(Str)?
  if feed in ["home-for-you", "home-following"] and row[1] != null {
    if row[1] != id { fail "The discovery lease for this account was taken over by another run; stopping this run." }
    let acquired = millis(db, row[2].require(Str)?)?
    if acquired == null or time.now() - acquired >= LEASE_MS {
      fail "The discovery lease expired before this write; stopping this run."
    }
  }
  feed
}

# Raw responses may exceed the JSON decoder limit. The host serializes them
# separately so compression preserves the original field order and number text.
proc response(size: Int) -> Result[Bytes, Error] {
  let data = io.stdin_bytes()?
  if size <= 0 or data.len() != size { fail "Incomplete discovery response." }
  compression.compress(data, .Zlib)
}

proc raw_page(db: SqliteDb, id: Str, number: Int, blob: Bytes) {
  let _ = db.execute("INSERT OR REPLACE INTO raw_pages(run_id,page,json) VALUES(?,?,?)", [id, number, blob])?
}

proc save_page(db: SqliteDb, batch: Batch, blob: Bytes) {
  let feed = check_run(db, batch.runId)?
  raw_page(db, batch.runId, batch.page, blob)
  let _ = db.execute("INSERT OR REPLACE INTO page_accounting(run_id,page,json) VALUES(?,?,?)", [batch.runId, batch.page, batch.accounting])?
  for index, text in batch.posts {
    let post = json.decode(text)?.require(records.Post)?
    if post.feed != feed { fail "Discovery post does not match the run feed." }
    let relation = if let rel = post.relationship { rel.kind } else { "original" }
    let urls = [link.url for link in post.urls]
    let fields: List[Any] = [post.author_id, post.author_handle, post.full_text, urls, relation]
    let digest = bytes.from_text(json.encode(fields)?).sha256().hex()[..16]
    let _ = db.execute("INSERT OR IGNORE INTO posts(tweet_id,hash,json,observed_at) VALUES(?,?,?,?)", [post.tweet_id, digest, text, post.observed_at])?
    let entry = post.entry_id ?? "tweet-" + post.tweet_id
    let _ = db.execute("INSERT OR IGNORE INTO observations(run_id,page,entry_id,position,tweet_id,author_id,author_handle,relationship,observed_at) VALUES(?,?,?,?,?,?,?,?,?)",
      [batch.runId, batch.page, entry, index, post.tweet_id, post.author_id, post.author_handle, relation, post.observed_at])?
  }
  let _ = db.execute("UPDATE checkpoints SET cursor=? WHERE run_id=?", [batch.cursor, batch.runId])?
}

proc dispatch(dir: Path, action: Action) -> Result[Unit, Error] {
  let path = dir / "discovery.db"
  if action == Latest { database.initialize(path) }
  if action == Ids {
    print (json.encode([post.tweet_id for post in records.posts(dir)?])?)
    return Ok(())
  }
  let db = sqlite.open(path, mode: .ReadWrite)?
  defer { db.close() }
  let _ = db.execute("PRAGMA synchronous = NORMAL")?
  if action == Latest {
    let rows = db.query("SELECT account_id,feed FROM runs ORDER BY started_at DESC LIMIT 1")?.rows
    if rows.is_empty() { print "null" } else { print (json.encode({accountId: rows[0][0].require(Str)?, feed: rows[0][1].require(Str)?})?) }
    return Ok(())
  }
  let input = json.decode(io.stdin_line()?)?
  if action == Cursor {
    let rows = db.query("SELECT cursor FROM checkpoints WHERE run_id=?", [input.require(Str)?])?.rows
    if rows.is_empty() { print "null" } else { print (json.encode(rows[0][0].require(Str?)?)?) }
    return Ok(())
  }
  let blob = if action == Page or action == Failure { response(json.get(input, ["size"])?.require(Int)?)? } else { b"" }
  db.begin(.Immediate)?
  var claimed = false
  match action {
    Acquire => { claimed = claim(db, input.require(Lease)?)? }
    Renew => {
      let lease = input.require(Lease)?
      let changed = db.execute("UPDATE job_locks SET acquired_at=? WHERE account_id=? AND run_id=?", [lease.at, lease.accountId, lease.runId])?
      if changed != 1 { fail "The discovery lease was lost; stopping this run." }
    }
    Release => {
      let owner = input.require(Owner)?
      let _ = db.execute("DELETE FROM job_locks WHERE account_id=? AND run_id=?", [owner.accountId, owner.runId])?
    }
    Begin => {
      let item = input.require(Start)?
      let _ = db.execute("INSERT INTO runs(run_id,account_id,feed,started_at,ended_at,stop_reason,budget_pages) VALUES(?,?,?,?,?,?,?)", [item.runId, item.accountId, item.feed, item.startedAt, item.endedAt, item.stopReason, item.budgetPages])?
      let _ = db.execute("INSERT OR IGNORE INTO checkpoints(run_id,cursor) VALUES(?,NULL)", [item.runId])?
    }
    Finish => {
      let item = input.require(End)?
      let _ = check_run(db, item.runId)?
      let _ = db.execute("UPDATE runs SET ended_at=?,stop_reason=? WHERE run_id=?", [item.at, item.stopReason, item.runId])?
    }
    Page => save_page(db, input.require(Batch)?, blob)
    Failure => {
      let item = input.require(Failed)?
      let _ = check_run(db, item.runId)?
      raw_page(db, item.runId, item.page, blob)
      let _ = db.execute("INSERT OR REPLACE INTO page_failures(run_id,page,detail,json) VALUES(?,?,?,?)", [item.runId, item.page, item.detail, blob])?
    }
    else => fail "Unexpected discovery operation."
  }
  db.commit()?
  if action == Acquire { print (json.encode(claimed)?) }
  Ok(())
}

if args.len() != 2 { eprint "Usage: collection.xsh DIRECTORY ACTION"; exit 2 }
if let Err(e) = dispatch(fp"{args[0]}", args[1].require(Action)?) { eprint (e.message); exit 1 }
